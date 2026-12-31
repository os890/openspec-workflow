#!/usr/bin/perl
# SPDX-License-Identifier: Apache-2.0
#
# OpenSpec node: the proxy-app of an optional build Mac. Started by hand; while it runs, a paired Mac in the LAN can
# reach this one through port 80. Needs only what macOS has (perl, sshd, ssh-keygen); no administrator rights.
#
#   perl openspec-node.pl [--port 80]     start it (Ctrl-C ends it, and everything that came through it)
#   perl openspec-node.pl paired          the Macs that are paired
#   perl openspec-node.pl forget <id>     take a pairing back
#
# What it does:
#   pairing   another Mac asks; you compare the code both show and accept here. Its key is kept in ~/.openspec-offload/node.
#   tunnel    a connection of a paired Mac goes to macOS's own sshd, started for this one connection as you, with a host
#             key and rules of its own (that key only, no terminal, no forwarding). Remote Login stays as it is.
#   topics    to set something up, the other Mac asks for a "topic" (one or several apps, libraries, …). Only after your
#             yes may it run commands for it; each one and its output shows here. A topic ends when the other Mac is
#             done, after two hours, or when you type e.
#   builds    without a topic only the offload commands work (offload-remote.sh serve): send files, build, fetch results.
#
# Everything is shown here and written to ~/.openspec-offload/node/log/.
use strict;
use warnings;
use Digest::SHA qw(sha256 sha256_hex);
use Encode ();
use Fcntl qw(:DEFAULT);
use IO::Select;
use IO::Socket::INET;
use MIME::Base64 qw(encode_base64 decode_base64);
use POSIX qw(:sys_wait_h strftime mkfifo);
use Socket qw(MSG_PEEK);

my $VERSION = 1;
my $HOME = $ENV{HOME} || (getpwuid $<)[7];
my $BASE = "$HOME/.openspec-offload";
my $DIR = "$BASE/node";
my $ME = (getpwuid $<)[0];
my $TOPIC_SECONDS = 2 * 3600;
my $MOST_CONNECTIONS = 32;
umask 077;
$| = 1;

# ---------------------------------------------------------------- small things
sub slurp { my ($f) = @_; open my $h, '<', $f or return undef; local $/; my $s = <$h>; close $h; return $s }
sub spit { my ($f, $s) = @_; open my $h, '>', "$f.$$.tmp" or die "$f: $!\n"; print $h $s; close $h or die "$f: $!\n"; rename "$f.$$.tmp", $f or die "$f: $!\n" }
sub names { my ($d) = @_; opendir my $h, $d or return (); my @n = sort grep { !/^\./ } readdir $h; closedir $h; return @n }
sub b64 { return encode_base64($_[0], '') }
sub quoted { my ($s) = @_; $s =~ s/'/'\\''/g; return "'$s'" }
sub clean { # text of the other side for a terminal: no control characters, nothing that hides or turns text around
  my ($s, $most) = @_;
  $s = Encode::decode('UTF-8', $s // '', Encode::FB_DEFAULT);
  $s =~ s/\t/  /g;
  $s =~ s/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/\x{b7}/g;
  $s = substr($s, 0, $most) . "\x{2026}" if $most && length $s > $most;
  return Encode::encode('UTF-8', $s);
}
sub host_name { my $n = `/usr/sbin/scutil --get LocalHostName 2>/dev/null` || (POSIX::uname())[1]; chomp $n; $n =~ s/\.local$//; return $n }
sub is_near { return $_[0] =~ /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/ }

# the log: one file for each start; the app shows what is added to it, whoever adds it
my $LOG;
sub note {
  my ($text) = @_;
  $LOG ||= slurp("$DIR/log-now") or return;
  open my $h, '>>', $LOG or return;
  syswrite $h, strftime('%H:%M:%S', localtime) . " $text\n";
  close $h;
}

# ---------------------------------------------------------------- questions: any part asks, the app at the terminal answers
my $asked;
END { if ($asked && $asked->{pid} == $$) { my $code = $?; unlink "$DIR/asks/$asked->{id}.q", "$DIR/asks/$asked->{id}.a"; $? = $code } }
sub ask { # → the answer, or undef when the other side went away ($gone) or nobody answered in time
  my ($kind, $text, $gone, $seconds) = @_;
  my $id = time . "-$$";
  my $fifo = "$DIR/asks/$id.a";
  mkfifo($fifo, 0600) or die "mkfifo: $!\n";
  $asked = { id => $id, pid => $$ };
  sysopen my $h, $fifo, O_RDWR | O_NONBLOCK or die "$fifo: $!\n";
  spit("$DIR/asks/$id.q", "$kind\n$text");
  my $sel = IO::Select->new($h);
  my ($got, $answer, $until) = ('', undef, time + $seconds);
  while (time < $until) {
    if ($sel->can_read(0.5)) { sysread $h, $got, 4096, length $got; if ($got =~ /^(.*)\n/) { $answer = $1; last } }
    last if $gone->();
  }
  close $h;
  unlink "$DIR/asks/$id.q", $fifo;
  undef $asked;
  return $answer;
}

# ---------------------------------------------------------------- the paired Macs: one line each, in sshd's own format
sub keys_file { return "$DIR/authorized_keys" }
sub paired { # → { id, blob, name }
  return map { /gate ([0-9a-f]{16})",restrict ssh-ed25519 (\S+) (\S+)/ ? { id => $1, blob => $2, name => decode_base64($3) } : () } split /\n/, slurp(keys_file()) // '';
}
sub save_paired {
  my $gate = "/usr/bin/perl " . quoted("$DIR/bin/openspec-node.pl") . ' gate';
  spit(keys_file(), join '', map { qq(command="$gate $_->{id}",restrict ssh-ed25519 $_->{blob} ) . b64($_->{name}) . "\n" } @_);
}
sub code_of { # the same on both sides only when nobody sits between them: 100 bits of both keys
  my $n = unpack 'B100', sha256("openspec-pair\0$_[0]\0$_[1]");
  my @c = map { substr 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', oct "0b$_", 1 } $n =~ /(.{5})/g;
  return join '-', map { join '', @c[$_ * 4 .. $_ * 4 + 3] } 0 .. 4;
}

sub pair { # OPENSPEC-PAIR 1 <key> <name>  →  WAIT <host key> <user> <host>, then OK or NO <why>
  my ($c, $ip, $line) = @_;
  my $say = sub { syswrite $c, "$_[0]\n" };
  my ($blob, $name) = $line =~ m{^OPENSPEC-PAIR 1 ([A-Za-z0-9+/]{60,80}={0,2}) ([A-Za-z0-9+/]{1,200}={0,2})\r?$};
  if (!$blob || decode_base64($blob) !~ /^\0\0\0\x0bssh-ed25519\0\0\0\x20.{32}$/s) { note("pairing from $ip: not understood"); return $say->('NO This request was not understood; are both sides of the same version?') }
  $name = clean(decode_base64($name), 60);
  my (undef, $host_blob) = split / /, slurp("$DIR/host_key.pub");
  my $id = substr sha256_hex($blob), 0, 16;
  my $code = code_of($blob, $host_blob);
  my $wait = 'WAIT ' . join ' ', $host_blob, $ME, host_name();
  if (grep { $_->{id} eq $id } paired()) { note("$name ($ip) is paired already, code $code"); $say->($wait); return $say->('OK') }
  my $lock = "$DIR/asks/pairing.lock"; # one request at a time, so that nobody can fill the screen
  if (!mkdir $lock) { note("pairing from $ip ($name): turned away, another request is waiting"); return $say->('NO Another pairing request is waiting there.') }
  my $refused = slurp("$DIR/asks/refused-$ip.txt");
  if ($refused && time - $refused < 60) { rmdir $lock; note("pairing from $ip ($name): turned away, refused less than a minute ago"); return $say->('NO It was refused there; try again in a minute.') }
  note("pairing request from $name ($ip), code $code");
  $say->($wait);
  my $sel = IO::Select->new($c);
  my $gone = sub { return 0 if !$sel->can_read(0); my $n = sysread $c, my $x, 64; return !$n };
  my $answer = ask('yes', "$name ($ip) wants to pair with this Mac.\n\nIts screen has to show the same code:   $code\n\nOnce paired it can send builds here while this app runs, and ask to set things up.\nThe same code there, and accept it?", $gone, 300);
  rmdir $lock;
  if (!defined $answer) { note("pairing with $name: withdrawn or not answered"); return $say->('NO Nobody answered there.') }
  if ($answer ne 'y') { spit("$DIR/asks/refused-$ip.txt", time); note("pairing with $name: refused"); return $say->('NO It was refused there.') }
  save_paired((grep { $_->{id} ne $id } paired()), { id => $id, blob => $blob, name => $name });
  note("paired with $name ($ip), id $id");
  $say->('OK');
}

# ---------------------------------------------------------------- gate: what a paired Mac's connection may do (run by sshd)
sub topic { my ($title, $key, $until) = split /\n/, slurp("$DIR/topic/$_[0]") // return undef; return { title => $title, key => $key, until => $until } }
sub words_of_run { my @w = @_; return map { $_ eq '-' ? '' : decode_base64($_) } @w[2, 4] } # run <dir> <cwd> <java> <cmd> …

sub gate {
  my ($key) = @_;
  my ($who) = grep { $_->{id} eq ($key // '') } paired();
  die "not paired\n" if !$who;
  my $name = $who->{name};
  if (($ENV{OSN_CONN} // '') =~ /^(\d+)$/) { spit("$DIR/conn/$1.in", '') }
  my $command = $ENV{SSH_ORIGINAL_COMMAND} // '';
  my $refuse = sub { note("$name: refused: " . clean($_[0], 200)); print STDERR "openspec-node: $_[0]\n"; exit 2 };
  $refuse->('not allowed') if $command !~ m{^[A-Za-z0-9._:/=+@ -]+$};
  my @w = split / +/, $command;
  $ENV{PATH} = "$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
  $SIG{PIPE} = 'IGNORE';

  if ($w[0] !~ /^topic-/) {
    my $serve = "$BASE/bin/offload-remote.sh";
    if (!-f $serve) { print STDERR "paired, but not set up yet\n"; exit 3 }
    return exec '/bin/bash', $serve, 'serve' if $w[0] =~ /^(?:ping|has|tree|version|state)$/; # asked all the time, says nothing new
    my $text = $w[0] eq 'run' ? 'build in ' . clean($w[1], 80) . ': ' . clean((words_of_run(@w))[1], 1000)
      : $w[0] eq 'put' ? 'sends files of ' . clean($w[1], 80) : $w[0] eq 'get' ? 'fetches the results of ' . clean($w[1], 80) : clean($command, 200);
    note("$name: $text");
    my $t0 = time;
    my $pid = fork // die "fork: $!\n";
    if (!$pid) { exec '/bin/bash', $serve, 'serve' or exit 127 }
    waitpid $pid, 0;
    my $code = $? & 127 ? 128 + ($? & 127) : $? >> 8;
    note("$name: $w[0] " . ($code ? "ended with exit code $code" : 'done') . ' after ' . (time - $t0) . ' s') if $code || $w[0] eq 'run';
    exit $code;
  }

  my ($verb, $id) = @w;
  $refuse->('bad topic') if ($id // '') !~ /^[a-z0-9]{8,40}$/;
  my $in = IO::Select->new(\*STDIN);
  my $gone = sub { return 0 if !$in->can_read(0); return !sysread STDIN, my $x, 4096 };

  if ($verb eq 'topic-open') {
    my ($title, $details) = (clean(decode_base64($w[2] // ''), 120), decode_base64($w[3] // ''));
    $refuse->('a topic needs a title and says what it does') if $title !~ /\S/ || $details !~ /\S/;
    $refuse->('the description of the topic is too long') if length $details > 60_000;
    $refuse->('another topic is being worked on') if glob_running();
    note("$name asks for the topic \"$title\"");
    my $shown = join "\n", map { '  ' . clean($_) } split /\r?\n/, $details;
    my $answer = ask('yes', "$name wants to set something up on this Mac: $title\n\n$shown\n\nWith a yes it can run commands here as $ME for this topic, for at most two hours. Each one shows here;\nif one needs the administrator password, you are asked for it here. Type e to end the topic early.\nAllow it?", $gone, 1800);
    if (($answer // '') ne 'y') { note("topic \"$title\": " . (defined $answer ? 'refused' : 'withdrawn or not answered')); print STDERR defined $answer ? "refused there\n" : "nobody answered there\n"; exit 3 }
    unlink map { "$DIR/topic/$_" } names("$DIR/topic");
    spit("$DIR/topic/$id", "$title\n$key\n" . (time + $TOPIC_SECONDS));
    note("topic \"$title\": allowed");
    print "accepted\n";
    exit 0;
  }

  my $t = topic($id);
  if (!$t || $t->{key} ne $key) { print STDERR "this topic is not open there (any more)\n"; exit 3 }
  if ($verb eq 'topic-close') { unlink "$DIR/topic/$id"; note("topic \"$t->{title}\": done"); exit 0 }
  if (time > $t->{until}) { unlink "$DIR/topic/$id"; note("topic \"$t->{title}\": its two hours are over"); print STDERR "the two hours of this topic are over\n"; exit 3 }
  my $files = "$DIR/files/$id";
  mkdir $files;
  my $take = sub { # so many bytes of stdin; what is left open tells whether the other side is still there
    my ($bytes, $each) = @_;
    while ($bytes > 0) { my $n = sysread STDIN, my $part, $bytes > 65536 ? 65536 : $bytes; $refuse->('the connection broke off') if !$n; $each->($part); $bytes -= $n }
  };

  if ($verb eq 'topic-put') {
    my ($file, $bytes) = (decode_base64($w[2] // ''), $w[3] // '');
    $refuse->('bad file name') if $file !~ /^[A-Za-z0-9_][A-Za-z0-9._+-]{0,120}$/ || $bytes !~ /^\d{1,12}$/;
    my $sum = Digest::SHA->new(256);
    open my $h, '>', "$files/$file" or $refuse->("$file: $!");
    $take->($bytes, sub { print $h $_[0] or $refuse->("$file: $!"); $sum->add($_[0]) });
    close $h or $refuse->("$file: $!");
    note("$name sent $file ($bytes bytes, SHA-256 " . $sum->hexdigest . ')');
    exit 0;
  }
  $refuse->("not allowed: $verb") if $verb ne 'topic-run' || ($w[2] // '') !~ /^\d{1,7}$/;
  my $script = '';
  $take->($w[2], sub { $script .= $_[0] });
  note("$name runs for \"$t->{title}\":");
  note('  $ ' . clean($_)) for split /\r?\n/, $script;
  spit("$DIR/files/$id.sh", $script);
  pipe my $out, my $to or die "pipe: $!\n";
  my $t0 = time;
  my $pid = fork // die "fork: $!\n";
  if (!$pid) {
    setpgrp 0, 0;
    $SIG{PIPE} = 'DEFAULT';
    open STDIN, '<', '/dev/null'; open STDOUT, '>&', $to; open STDERR, '>&', $to; close $out;
    chdir $files;
    $ENV{SUDO_ASKPASS} = "$DIR/bin/askpass"; # sudo without a terminal asks through the app
    $ENV{OSN_TOPIC} = $id;
    delete $ENV{SSH_ORIGINAL_COMMAND};
    exec '/bin/bash', "$DIR/files/$id.sh" or POSIX::_exit(127);
  }
  close $to;
  spit("$DIR/run/$id", $pid);
  my ($part, $why, $code, $stop) = ('', '', undef, 0);
  my $sel = IO::Select->new($out);
  my $pass = sub { # what the command says, to the other Mac as it is and here line by line
    my $n = sysread $out, my $x, 65536 or do { $sel->remove($out); return 0 };
    syswrite STDOUT, $x;
    $part .= $x;
    while ($part =~ s/^([^\r\n]*)(?:\r\n|\n|\r)//) { my $line = $1; note('  | ' . clean($line, 500)) if $line =~ /\S/ }
    return $n;
  };
  while (1) {
    if ($sel->count) { $pass->() if $sel->can_read(0.3) } else { select undef, undef, undef, 0.3 }
    if (waitpid($pid, WNOHANG) == $pid) { $code = $? & 127 ? 128 + ($? & 127) : $? >> 8; last }
    if (!$why) { $why = $gone->() ? 'the other Mac went away' : -f "$DIR/topic/$id" ? '' : 'the topic was ended here'; if ($why) { kill 'TERM', -$pid; $stop = time } }
    elsif (time - $stop > 5) { kill 'KILL', -$pid }
  }
  while ($sel->count && $sel->can_read(0.1)) { last if !$pass->() } # not until its end: a service it started may hold it open
  note('  | ' . clean($part, 500)) if $part =~ /\S/;
  unlink "$DIR/run/$id", "$DIR/files/$id.sh";
  note($why ? "stopped: $why" : ($code ? "ended with exit code $code" : 'done') . ' after ' . (time - $t0) . ' s');
  if ($why) { print STDERR "stopped: $why\n"; exit 3 }
  exit($code == 255 ? 254 : $code); # 255 means "connection lost" to the other Mac
}
sub glob_running { return grep { my $p = slurp("$DIR/run/$_"); $p && kill 0, $p } names("$DIR/run") }

sub askpass { # sudo's question, answered at the app's terminal; the password goes to sudo only
  my $t = topic(($ENV{OSN_TOPIC} // '') =~ /^([a-z0-9]{8,40})$/ ? $1 : 'none') or exit 1;
  note("a command of \"$t->{title}\" asks for the administrator password");
  my $parent = getppid;
  my $answer = ask('password', "A command of \"$t->{title}\" needs administrator rights.\nPassword of $ME (empty: no):", sub { getppid != $parent }, 600);
  exit 1 if !defined $answer || $answer eq '';
  print "$answer\n";
  exit 0;
}

# ---------------------------------------------------------------- the app
sub serve {
  my ($port) = @_;
  die "Run it as the user the builds should run as, not as root.\n" if $< == 0;
  mkdir $_ for $BASE, $DIR;
  chmod 0700, $BASE, $DIR;
  mkdir "$DIR/$_" for qw(asks bin conn files log run topic);
  my $listen = IO::Socket::INET->new(LocalAddr => '0.0.0.0', LocalPort => $port, Listen => 16, ReuseAddr => 1)
    or die "Port $port is not free ($!). Which program has it: lsof -nP -iTCP:$port -sTCP:LISTEN\nAnother one: perl openspec-node.pl --port 8080\n";
  if (my $other = slurp("$DIR/pid")) { die "It runs already (process $other).\n" if $other =~ /^\d+$/ && $other != $$ && `ps -p $other -o command=` =~ /openspec-node/ }
  spit("$DIR/pid", $$);
  for my $d (qw(asks conn run topic)) { for (names("$DIR/$d")) { unlink "$DIR/$d/$_"; rmdir "$DIR/$d/$_" } } # left by a crash
  system '/bin/rm', '-rf', "$DIR/files"; mkdir "$DIR/files";
  for (names("$DIR/log")) { unlink "$DIR/log/$_" if -M "$DIR/log/$_" > 30 }
  $LOG = "$DIR/log/" . strftime('%Y-%m-%d_%H%M%S', localtime) . ".log";
  spit($LOG, ''); spit("$DIR/log-now", $LOG);
  my $self = slurp($0) // die "$0: $!\n"; # a copy: the download may go, the pairings name this path
  spit("$DIR/bin/openspec-node.pl", $self);
  spit("$DIR/bin/askpass", "#!/bin/sh\nexec /usr/bin/perl " . quoted("$DIR/bin/openspec-node.pl") . " askpass\n");
  chmod 0700, "$DIR/bin/askpass";
  if (!-f "$DIR/host_key") { system('/usr/bin/ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'openspec-node', '-f', "$DIR/host_key") == 0 or die "ssh-keygen failed\n" }
  save_paired(paired());
  spit("$DIR/sshd.conf", <<"EOF");
# written by openspec-node.pl at each start
HostKey "$DIR/host_key"
AuthorizedKeysFile "$DIR/authorized_keys"
StrictModes no
PidFile none
UsePAM no
UseDNS no
AllowUsers $ME
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
DisableForwarding yes
PermitTTY no
PermitTunnel no
PermitUserEnvironment no
PermitUserRC no
MaxAuthTries 3
LoginGraceTime 20
ClientAliveInterval 15
ClientAliveCountMax 4
LogLevel VERBOSE
EOF
  my $check = `/usr/sbin/sshd -t -f "$DIR/sshd.conf" 2>&1`;
  die "sshd does not accept its rules:\n$check" if $?;
  unlink "$DIR/sshd.log";

  my %child; # pid → what it is
  my $start = sub { my ($what, @cmd) = @_; my $pid = fork; if (defined $pid && !$pid) { setpgrp 0, 0; close $listen; open STDIN, '<', '/dev/null'; open STDOUT, '>', '/dev/null'; open STDERR, '>', '/dev/null'; exec @cmd or POSIX::_exit(127) } $child{$pid} = { what => $what } if $pid };
  my $host = host_name();
  $start->('awake', '/usr/bin/caffeinate', '-i', '-s', '-w', $$); # asleep it would not answer
  $start->('bonjour', '/usr/bin/dns-sd', '-R', $host, '_openspec-offload._tcp', 'local', $port, "v=$VERSION", "user=$ME", 'pair=1') if !$ENV{OSN_QUIET};

  my @ip = `/sbin/ifconfig` =~ /\binet (\d+\.\d+\.\d+\.\d+)/g;
  my ($print) = grep { /ED25519/ } `/usr/bin/ssh-keygen -l -f "$DIR/host_key.pub"`;
  $print = (split ' ', $print // '')[1] // '?';
  print "OpenSpec node on $host, account $ME, port $port. Ctrl-C ends it; type e to end an open topic.\n";
  print 'Addresses: ', join(', ', grep { is_near($_) && !/^127\./ } @ip) || 'none in a private network', "\n";
  print "Key: $print\nLog: $LOG\n\n";
  my @p = paired();
  note(@p ? 'paired with ' . join ', ', map { "$_->{name} (id $_->{id})" } @p : 'not paired yet: on the other Mac choose Pair for this address');
  note('waiting for connections');

  my ($end, $current, $typed, $seen, $prompted, %told) = (0, undef, '', 0, 0);
  $SIG{INT} = $SIG{TERM} = $SIG{HUP} = sub { $end = 1 };
  $SIG{PIPE} = 'IGNORE';
  my $tell_once = sub { my ($ip, $text) = @_; return if time - ($told{"$ip $text"} // 0) < 60; %told = () if keys %told > 500; $told{"$ip $text"} = time; note("$ip: $text") };
  my $echo = sub { my ($on) = @_; return if !-t STDIN; my $t = POSIX::Termios->new; $t->getattr(0); my $l = $t->getlflag; $t->setlflag($on ? $l | POSIX::ECHO() : $l & ~POSIX::ECHO()); $t->setattr(0, POSIX::TCSANOW()) };
  my $prompt = sub { print $current->{kind} eq 'password' ? 'Password: ' : '[y/N] '; $prompted = 1 };
  my $show = sub { # what was added to the log
    open my $h, '<', $LOG or return; seek $h, $seen, 0; local $/; my $new = <$h>; close $h;
    return if !defined $new || $new !~ /\n/;
    $new =~ s/[^\n]*\z//; $seen += length $new;
    print "\n" if $prompted; $prompted = 0;
    print $new;
  };
  my $watch = IO::Select->new($listen, \*STDIN);
  while (!$end) {
    my @ready = $watch->can_read(0.4);
    for my $r (@ready) {
      if ($r == $listen) {
        my $c = $listen->accept or next;
        my $ip = $c->peerhost // '?';
        if (!is_near($ip)) { $tell_once->($ip, 'turned away: not in a private network'); close $c; next }
        if ((grep { $_->{what} eq 'connection' } values %child) >= $MOST_CONNECTIONS) { $tell_once->($ip, 'turned away: too many connections'); close $c; next }
        my $pid = fork;
        if (!defined $pid) { close $c; next }
        if (!$pid) { setpgrp 0, 0; $SIG{$_} = 'DEFAULT' for qw(INT TERM HUP); close $listen; connection($c, $ip); POSIX::_exit(0) }
        $child{$pid} = { what => 'connection', ip => $ip };
        close $c;
      } else {
        my $n = sysread STDIN, my $x, 4096;
        if (!$n) { $watch->remove(\*STDIN); next }
        $typed .= $x;
      }
    }
    while ($typed =~ s/^([^\n]*)\n//) {
      my $line = $1;
      if ($current) {
        my $answer = $current->{kind} eq 'password' ? $line : $line =~ /^\s*[yj]/i ? 'y' : 'n';
        $echo->(1), print "\n" if $current->{kind} eq 'password';
        if (sysopen my $h, "$DIR/asks/$current->{id}.a", O_WRONLY | O_NONBLOCK) { syswrite $h, "$answer\n"; close $h }
        unlink "$DIR/asks/$current->{id}.q"; $current = undef; $prompted = 0; $typed = '';
      } elsif ($line =~ /^\s*e\s*$/i) {
        my @t = names("$DIR/topic");
        if (@t) { for (@t) { note('topic "' . topic($_)->{title} . '": ended here'); unlink "$DIR/topic/$_" } } else { print "No topic is open.\n" }
      } elsif ($line =~ /\S/) { print "Ctrl-C ends the app, e ends an open topic.\n" }
    }
    while ((my $pid = waitpid -1, WNOHANG) > 0) {
      my $was = delete $child{$pid} or next;
      next if $was->{what} ne 'connection';
      my ($ssh, $in) = ("$DIR/conn/$pid.ssh", "$DIR/conn/$pid.in");
      $tell_once->($was->{ip}, 'SSH without the key of a paired Mac') if -f $ssh && !-f $in;
      unlink $ssh, $in;
    }
    if ($current && !-f "$DIR/asks/$current->{id}.q") { $echo->(1) if $current->{kind} eq 'password'; print "\n(no answer needed any more)\n"; $current = undef; $prompted = 0 }
    $show->();
    if (!$current and my ($q) = grep { /\.q$/ } names("$DIR/asks")) {
      my ($kind, $text) = split /\n/, slurp("$DIR/asks/$q") // next, 2;
      POSIX::tcflush(0, POSIX::TCIFLUSH()) if -t STDIN; # typed before the question showed: no answer to it
      $typed = '';
      $current = { id => $q =~ s/\.q$//r, kind => $kind };
      $echo->(0) if $kind eq 'password';
      print "\a\n----------------------------------------------------------------\n$text\n";
    }
    $prompt->() if $current && !$prompted;
  }
  $echo->(1) if $current && $current->{kind} eq 'password';
  unlink map { "$DIR/topic/$_" } names("$DIR/topic");
  for (names("$DIR/run")) { my $p = slurp("$DIR/run/$_"); kill 'TERM', -$p if $p && $p =~ /^\d+$/ }
  select undef, undef, undef, 1 if names("$DIR/run"); # its gate says that it was stopped
  kill 'TERM', -$_ for keys %child;
  note('ended');
  $show->();
  unlink "$DIR/pid";
}

sub connection { # what comes first tells what it is; anything else gets no answer
  my ($c, $ip) = @_;
  my ($first, $until) = ('', time + 10);
  my $sel = IO::Select->new($c);
  while (length $first < 5 && time < $until) {
    next if !$sel->can_read(1);
    recv $c, $first, 5, MSG_PEEK;
    return if !length $first;
    select undef, undef, undef, 0.05 if length $first < 5;
  }
  if ($first eq 'SSH-2') {
    if (!paired()) { note("$ip: SSH, but no Mac is paired yet"); return }
    spit("$DIR/conn/$$.ssh", '');
    open STDIN, '<&', $c; open STDOUT, '>&', $c; open STDERR, '>>', "$DIR/sshd.log";
    exec '/usr/sbin/sshd', '-i', '-e', '-f', "$DIR/sshd.conf", '-o', "SetEnv=OSN_CONN=$$ HOME=$HOME" or note("sshd did not start: $!");
    return;
  }
  if ($first eq 'OPENS') {
    my $line = '';
    while ($line !~ /\n/ && length $line < 2000 && time < $until) { next if !$sel->can_read(1); sysread $c, $line, 2000, length $line or return }
    $line =~ s/\n.*//s;
    return pair($c, $ip, $line);
  }
  note("$ip: neither a pairing request nor SSH, closed");
}

my ($what, @rest) = @ARGV;
$what //= '';
if ($what eq 'gate') { gate(@rest) }
elsif ($what eq 'askpass') { askpass() }
elsif ($what eq 'paired') { print "$_->{id}  $_->{name}\n" for paired() }
elsif ($what eq 'forget') {
  my @all = paired(); my @left = grep { $_->{id} ne ($rest[0] // '') } @all;
  die "No such id; see: perl openspec-node.pl paired\n" if @left == @all;
  save_paired(@left); print "Forgotten. A connection that is open now ends with the app.\n";
}
elsif ($what eq '') { serve(80) }
elsif ($what eq '--port' && ($rest[0] // '') =~ /^(\d{2,5})$/ && $1 < 65536) { serve($1) }
else { print grep { s/^# ?// } (split /^/m, slurp($0))[2 .. 22]; exit 1 }
