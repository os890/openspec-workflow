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
#             done, after two hours (y10 instead of y: ten hours), or when you type e. Several can be open at a time, each with a yes, a number and
#             an end of its own; with more than one the app goes to a full screen (t opens it at any time, l leaves it).
#   builds    without a topic only the offload commands work (offload-remote.sh serve): send files, build, fetch results.
#
# Everything is shown here and written to ~/.openspec-offload/node/log/.
use strict;
use warnings;
use Digest::SHA qw(sha256 sha256_hex);
use Encode ();
use Errno ();
use Fcntl qw(:DEFAULT);
use IO::Select;
use IO::Socket::INET;
use MIME::Base64 qw(encode_base64 decode_base64);
use POSIX qw(:sys_wait_h strftime mkfifo);
use Socket qw(MSG_PEEK);
use Time::HiRes ();

my $VERSION = 1;
my $HOME = $ENV{HOME} || (getpwuid $<)[7];
my $BASE = "$HOME/.openspec-offload";
my $DIR = "$BASE/node";
my $ME = (getpwuid $<)[0];
my $TOPIC_HOURS = 2; # without a number after the y
my $LONG_HOURS = 24; # more than that is asked again: 100 may be a typo of 10
my $MOST_CONNECTIONS = 32;
umask 077;
$| = 1;

# ---------------------------------------------------------------- small things
sub slurp { my ($f) = @_; open my $h, '<', $f or return undef; local $/; my $s = <$h>; close $h; return $s }
sub spit { my ($f, $s) = @_; open my $h, '>', "$f.$$.tmp" or die "$f: $!\n"; print $h $s; close $h or die "$f: $!\n"; rename "$f.$$.tmp", $f or die "$f: $!\n" }
sub names { my ($d) = @_; opendir my $h, $d or return (); my @n = sort grep { !/^\./ } readdir $h; closedir $h; return @n }
sub now { return Time::HiRes::time() }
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
  my ($text, $n) = @_; # $n: the topic it belongs to, which has a log of its own, too
  $LOG ||= slurp("$DIR/log-now") or return;
  my $at = strftime('%H:%M:%S', localtime);
  for ([$LOG, $n ? "#$n $text" : $text], $n ? ["$DIR/tlog/$n", $text] : ()) {
    open my $h, '>>', $_->[0] or next;
    syswrite $h, "$at $_->[1]\n";
    close $h;
  }
}

# ---------------------------------------------------------------- questions: any part asks, the app at the terminal answers
my $asked;
END { if ($asked && $asked->{pid} == $$) { my $code = $?; unlink "$DIR/asks/$asked->{id}.q", "$DIR/asks/$asked->{id}.a"; $? = $code } }
sub ask { # → the answer, or undef when the other side went away ($gone) or nobody answered in time
  my ($kind, $text, $gone, $seconds, $n) = @_; # $n: the topic it is about
  my $id = time . "-$$";
  my $fifo = "$DIR/asks/$id.a";
  mkfifo($fifo, 0600) or die "mkfifo: $!\n";
  $asked = { id => $id, pid => $$ };
  sysopen my $h, $fifo, O_RDWR | O_NONBLOCK or die "$fifo: $!\n";
  spit("$DIR/asks/$id.q", "$kind\n" . ($n // '-') . "\n$text");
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
sub hours { my ($s) = @_; return $s eq '' ? $TOPIC_HOURS : $s =~ /^\d{1,4}$/ && $s > 0 ? $s + 0 : undef } # after the y; undef: no number of hours
sub in_hours { return $_[0] == 1 ? '1 hour' : "$_[0] hours" }
sub in_days { my $h = $_[0] % 24; my $d = int($_[0] / 24); return in_hours($_[0]) . ' (' . ($d == 1 ? '1 day' : "$d days") . ($h ? ' and ' . in_hours($h) : '') . ')' }
sub answer {
  my ($id, $answer) = @_;
  if (sysopen my $h, "$DIR/asks/$id.a", O_WRONLY | O_NONBLOCK) { syswrite $h, "$answer\n"; close $h }
  unlink "$DIR/asks/$id.q";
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
sub topic { my ($title, $key, $until, $n, $hours) = split /\n/, slurp("$DIR/topic/$_[0]") // return undef; return { title => $title, key => $key, until => $until, n => $n, hours => $hours } }
sub open_topics { return sort { $a->{n} <=> $b->{n} } map { my $t = topic($_); $t ? { %$t, id => $_ } : () } names("$DIR/topic") }
sub topic_until { my $t = topic($_[0]); return $t ? $t->{until} : time }
sub end_topic { my $t = topic($_[0]) or return; note("topic \"$t->{title}\": ended here", $t->{n}); unlink "$DIR/topic/$_[0]" } # its gate stops what runs
sub running { return grep { my $p = slurp("$DIR/run/$_"); $p && kill 0, $p } names("$DIR/run") } # <topic>.<process of its gate>
sub number { # the next free one, with its log
  for (my $n = 1; ; $n++) { if (sysopen my $h, "$DIR/tlog/$n", O_WRONLY | O_CREAT | O_EXCL, 0600) { return $n } die "$DIR/tlog: $!\n" if !$!{EEXIST} }
}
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
    my $n = number();
    spit("$DIR/title/$n", $title);
    note("$name asks for the topic \"$title\"", $n);
    my $others = join ', ', map { "#$_->{n} $_->{title}" } open_topics();
    my $shown = join "\n", map { '  ' . clean($_) } split /\r?\n/, $details;
    my $answer = ask('hours', "$name wants to set something up on this Mac: $title\n\n$shown\n\nWith a yes it can run commands here as $ME for this topic, for " . in_hours($TOPIC_HOURS) . "; y1 or y10 makes it 1 or 10 hours, any number will do. Each one shows here;\nif one needs the administrator password, you are asked for it here. Type e to end the topic early.\n" . ($others ? "Open at the same time: $others\n" : '') . "Allow #$n?", $gone, 1800, $n);
    my ($hours) = ($answer // '') =~ /^y(\d+)$/;
    if (!$hours) { note("topic \"$title\": " . (defined $answer ? 'refused' : 'withdrawn or not answered'), $n); print STDERR defined $answer ? "refused there\n" : "nobody answered there\n"; exit 3 }
    spit("$DIR/topic/$id", "$title\n$key\n" . (time + $hours * 3600) . "\n$n\n$hours");
    note("topic \"$title\": allowed for " . in_hours($hours), $n);
    print "accepted\n";
    exit 0;
  }

  my $t = topic($id);
  if (!$t || $t->{key} ne $key) { print STDERR "this topic is not open there (any more)\n"; exit 3 }
  if ($verb eq 'topic-close') { unlink "$DIR/topic/$id"; note("topic \"$t->{title}\": done", $t->{n}); exit 0 }
  if (time > $t->{until}) { unlink "$DIR/topic/$id"; note("topic \"$t->{title}\": its " . in_hours($t->{hours}) . ' are over', $t->{n}); print STDERR "the time of this topic is over (" . in_hours($t->{hours}) . ")\n"; exit 3 }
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
    note("$name sent $file ($bytes bytes, SHA-256 " . $sum->hexdigest . ')', $t->{n});
    exit 0;
  }
  $refuse->("not allowed: $verb") if $verb ne 'topic-run' || ($w[2] // '') !~ /^\d{1,7}$/;
  my $script = '';
  $take->($w[2], sub { $script .= $_[0] });
  my $run = "$id.$$"; # a topic may run several at a time
  note("$name runs for \"$t->{title}\":", $t->{n});
  note('  $ ' . clean($_), $t->{n}) for split /\r?\n/, $script;
  spit("$DIR/files/$run.sh", $script);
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
    exec '/bin/bash', "$DIR/files/$run.sh" or POSIX::_exit(127);
  }
  close $to;
  spit("$DIR/run/$run", $pid);
  my ($part, $why, $code, $stop) = ('', '', undef, 0);
  my $sel = IO::Select->new($out);
  my $pass = sub { # what the command says, to the other Mac as it is and here line by line
    my $n = sysread $out, my $x, 65536 or do { $sel->remove($out); return 0 };
    syswrite STDOUT, $x;
    $part .= $x;
    while ($part =~ s/^([^\r\n]*)(?:\r\n|\n|\r)//) { my $line = $1; note('  | ' . clean($line, 500), $t->{n}) if $line =~ /\S/ }
    return $n;
  };
  while (1) {
    if ($sel->count) { $pass->() if $sel->can_read(0.3) } else { select undef, undef, undef, 0.3 }
    if (waitpid($pid, WNOHANG) == $pid) { $code = $? & 127 ? 128 + ($? & 127) : $? >> 8; last }
    if (!$why) { $why = $gone->() ? 'the other Mac went away' : -f "$DIR/topic/$id" ? '' : 'the topic was ended here'; if ($why) { kill 'TERM', -$pid; $stop = time } }
    elsif (time - $stop > 5) { kill 'KILL', -$pid }
  }
  while ($sel->count && $sel->can_read(0.1)) { last if !$pass->() } # not until its end: a service it started may hold it open
  note('  | ' . clean($part, 500), $t->{n}) if $part =~ /\S/;
  unlink "$DIR/run/$run", "$DIR/files/$run.sh";
  note($why ? "stopped: $why" : ($code ? "ended with exit code $code" : 'done') . ' after ' . (time - $t0) . ' s', $t->{n});
  if ($why) { print STDERR "stopped: $why\n"; exit 3 }
  exit($code == 255 ? 254 : $code); # 255 means "connection lost" to the other Mac
}

sub askpass { # sudo's question, answered at the app's terminal; the password goes to sudo only
  my $t = topic(($ENV{OSN_TOPIC} // '') =~ /^([a-z0-9]{8,40})$/ ? $1 : 'none') or exit 1;
  note("a command of \"$t->{title}\" asks for the administrator password", $t->{n});
  my $parent = getppid;
  my $answer = ask('password', "A command of \"$t->{title}\" needs administrator rights.\nPassword of $ME (empty: no):", sub { getppid != $parent }, 600, $t->{n});
  exit 1 if !defined $answer || $answer eq '';
  print "$answer\n";
  exit 0;
}

# ---------------------------------------------------------------- the full screen: opens when more than one thing was asked for
# A list of what is open, and below it the question or the log of the chosen one. The choice moves only by hand, and keys
# count for nothing for a moment after the question under them changed: nobody says yes to something they have not seen.
my %ui = (on => 0, pid => $$, left => {});
END { if ($ui{on} && $ui{pid} == $$) { my $code = $?; ui_leave(); $? = $code } }

sub cells { my ($s) = @_; return length $s if $s !~ /[^\x20-\x7e]/; my $n = 0; for (split //, $s) { $n += /\p{M}/ ? 0 : /[\p{Ea=W}\p{Ea=F}]/ ? 2 : 1 } return $n }
sub wrap { # → rows of at most $w columns; later ones are indented
  my ($s, $w, $indent) = @_;
  my ($row, $n, @rows) = ('', 0);
  $indent = 0 if $indent > $w / 2;
  for my $c ($s =~ /[^ ]+| +/g) {
    my $m = cells($c);
    if ($n + $m <= $w) { $row .= $c; $n += $m; next }
    if ($m <= $w - $indent) { push @rows, $row; $row = ' ' x $indent; $n = $indent; next if $c =~ /^ /; $row .= $c; $n += $m; next }
    for my $x (split //, $c) { my $k = cells($x); if ($n + $k > $w) { push @rows, $row; $row = ' ' x $indent; $n = $indent } $row .= $x; $n += $k }
  }
  return (@rows, $row);
}
sub fit { # exactly $w columns
  my ($s, $w) = @_;
  return '' if $w < 1;
  my $n = cells($s);
  if ($n > $w) { my ($r, $k) = ('', 0); for (split //, $s) { my $m = cells($_); last if $k + $m > $w - 1; $r .= $_; $k += $m } ($s, $n) = ("$r\x{2026}", $k + 1) }
  return $s . ' ' x ($w - $n);
}
sub shown { return Encode::decode('UTF-8', clean($_[0])) }
sub last_line { my ($f) = @_; open my $h, '<', $f or return ''; my $size = -s $h; seek $h, $size > 2000 ? $size - 2000 : 0, 0; local $/; my @l = split /\n/, <$h> // ''; return $l[-1] // '' }

sub items { # everything first, then what is open or asks, then the last ones that ended
  my (%is, @pairing);
  for (names("$DIR/asks")) {
    my ($id) = /^(.+)\.q$/ or next;
    my ($kind, $n, $text) = split /\n/, slurp("$DIR/asks/$_") // next, 3;
    my $q = { id => $id, kind => $kind, text => $text };
    if ($n eq '-') { push @pairing, { key => "pair-$id", title => 'Pairing request', state => 'ask', q => $q } } else { $is{$n}{q} ||= $q }
  }
  for my $id (names("$DIR/topic")) { my $t = topic($id) or next; $is{$t->{n}}{id} = $id }
  my @run = running();
  my @all = sort { $a <=> $b } grep { /^\d+$/ } names("$DIR/tlog");
  my (@open, @ended);
  for my $n (@all) {
    my $i = { key => "#$n", n => $n, log => "$DIR/tlog/$n", title => slurp("$DIR/title/$n") // '?', %{ $is{$n} || {} } };
    $i->{state} = $i->{q} ? 'ask' : !$i->{id} ? 'ended' : (grep { index($_, "$i->{id}.") == 0 } @run) ? 'running' : 'open';
    if ($i->{state} eq 'ended') { unshift @ended, $i } else { push @open, $i }
  }
  my $nth = 0;
  return ({ key => 'all', title => 'Everything: builds, pairings, all topics', state => '', log => $LOG }, @pairing, @open, grep { $nth++ < 5 || $_->{key} eq ($ui{sel} // '') } @ended);
}
sub active { return grep { $_->{state} ne '' && $_->{state} ne 'ended' } @_ }

sub ui_enter {
  my ($sel, $by_hand) = @_;
  my $raw = POSIX::Termios->new; $raw->getattr(0);
  $ui{term} = POSIX::Termios->new; $ui{term}->getattr(0);
  $raw->setlflag($raw->getlflag & ~(POSIX::ECHO() | POSIX::ICANON()));
  $raw->setcc(POSIX::VMIN(), 1); $raw->setcc(POSIX::VTIME(), 0);
  $raw->setattr(0, POSIX::TCSANOW());
  POSIX::tcflush(0, POSIX::TCIFLUSH());
  $SIG{TSTP} = 'IGNORE'; $SIG{WINCH} = sub {};
  %ui = (on => 1, pid => $$, term => $ui{term}, left => {}, sel => $sel, by_hand => $by_hand, rows => [], read => {}, questions => 0, busy => now(), key => now(), deaf => now() + 1);
  print "\e[?1049h\e[?25l\e[?7l\e[2J";
}
sub ui_leave {
  return if !$ui{on};
  $ui{on} = 0; $ui{secret} = undef; $ui{cache} = undef;
  print "\e[?7h\e[?25h\e[?1049l";
  $ui{term}->setattr(0, POSIX::TCSANOW());
  $SIG{TSTP} = 'DEFAULT';
}
sub log_rows { # of the chosen log, read on from where it was
  my ($f, $w) = @_;
  my $c = $ui{cache};
  open my $h, '<', $f or return [];
  if (!$c || $c->{f} ne $f || $c->{w} != $w) {
    my $size = -s $h;
    $c = $ui{cache} = { f => $f, w => $w, at => $size > 400_000 ? $size - 400_000 : 0, rows => [] };
    if ($c->{at}) { seek $h, $c->{at}, 0; $c->{at} += length(<$h> // '') }
    $ui{top} = undef;
  }
  seek $h, $c->{at}, 0;
  my $new = do { local $/; <$h> } // '';
  $new =~ s/[^\n]*\z//;
  $c->{at} += length $new;
  push @{ $c->{rows} }, map { wrap(shown($_), $w, 9) } split /\n/, $new;
  if ((my $over = @{ $c->{rows} } - 20_000) > 2000) { splice @{ $c->{rows} }, 0, $over; if (defined $ui{top}) { $ui{top} -= $over; $ui{top} = 0 if $ui{top} < 0 } }
  return $c->{rows};
}
sub ui_draw {
  my ($head, @items) = @_;
  my ($size, $H, $W) = ("\0" x 8);
  ($H, $W) = unpack 'S2', $size if ioctl STDOUT, 0x40087468, $size; # TIOCGWINSZ
  $H = 24 if !$H; $W = 80 if !$W;
  if ("$H $W" ne ($ui{size} // '')) { $ui{size} = "$H $W"; $ui{rows} = []; print "\e[2J" }

  my ($at) = grep { $items[$_]{key} eq ($ui{sel} // '') } 0 .. $#items;
  if (!defined $at) { $at = 0; $ui{sel} = 'all' }
  my $i = $items[$at];
  my $q = $i->{q};
  if (($q ? $q->{id} : '') ne ($ui{q} // '')) { $ui{deaf} = now() + 1 if defined $ui{q} && $ui{sel} eq ($ui{q_of} // ''); $ui{secret} = $ui{hours} = $ui{long} = undef; $ui{top} = undef; $ui{q} = $q ? $q->{id} : '' }
  $ui{q_of} = $ui{sel};
  my $waiting = grep { $_->{q} } @items;
  print "\a" if $waiting > $ui{questions};
  $ui{questions} = $waiting;
  $ui{items} = \@items;

  my $most = int($H / 3); $most = 3 if $most < 3;
  my $L = @items < $most ? @items : $most;
  my $from = $at < $L ? 0 : $at - $L + 1;
  my $B = $H - $L - 4; $B = 1 if $B < 1;
  my $open = grep { $_->{id} } @items;
  my @rows = ("\e[7m" . fit(" $open open" . ($waiting ? ", $waiting waiting for you" : '') . "   $head", $W) . "\e[0m");
  my $T = int($W * 0.4);
  my %state = (open => 'open', running => 'running', ended => 'ended', '' => '');
  for my $k ($from .. $from + $L - 1) {
    my $x = $items[$k];
    my $state = $x->{q} ? ($x->{q}{kind} eq 'password' ? 'needs a password' : 'waits for a yes') : $state{ $x->{state} };
    my $text = ($k == $at ? '> ' : '  ') . ($x->{n}
      ? fit($x->{key}, 5) . fit($state, 18) . fit(shown($x->{title}), $T) . '  ' . ($x->{q} ? '' : shown(last_line($x->{log}) =~ s/^[\d:]{8} +(?:\| )?//r))
      : $x->{q} ? (' ' x 5) . fit($state, 18) . $x->{title} : $x->{title});
    push @rows, ($x->{q} ? "\e[1;33m" : $x->{state} eq 'ended' ? "\e[2m" : '') . ($k == $at ? "\e[1m" : '') . fit($text, $W) . "\e[0m";
  }
  my $name = "\x{2500}\x{2500} " . ($i->{n} ? "$i->{key} " : '') . shown($i->{title}) . ' ';
  my $line = $W - cells($name);
  push @rows, "\e[2m" . fit($name . "\x{2500}" x ($line > 0 ? $line : 0), $W) . "\e[0m";

  my $body = $q ? [map { wrap(shown($_), $W, 4) } split /\n/, $q->{text}] : log_rows($i->{log}, $W);
  my $last = @$body > $B ? @$body - $B : 0;
  my $top = $ui{top} // ($q ? 0 : $last); # a question from its start, a log at its end
  $top = $last if $top > $last;
  $ui{top} = $q || $top < $last ? $top : undef;
  $ui{page} = $B; $ui{at} = $top;
  $ui{read}{ $q->{id} } = 1 if $q && $top == $last;
  push @rows, map { fit($body->[$top + $_] // '', $W) } 0 .. $B - 1;

  my $more = $last - $top;
  my $do = $ui{sure} && $ui{sure}{key} eq $ui{sel} && $ui{sure}{until} > now() ? "Press e again to end $i->{key}; a command that runs is stopped"
    : defined $ui{secret} ? 'Password: ' . "\x{2022}" x length($ui{secret}) . '   Enter sends it, Esc stops typing'
    : $ui{long} ? 'Really for ' . in_days($ui{long}) . '?   y: yes   n: back'
    : defined $ui{hours} ? (hours($ui{hours}) ? 'Yes, for ' . in_hours(hours($ui{hours})) . '   Enter: allow it' : 'Yes, for how many hours?') . '   digits: other hours   Esc: back'
    : $q && $q->{kind} eq 'password' ? 'Enter: type the password   n: no'
    : $q ? ($ui{read}{ $q->{id} } ? 'y: yes' . ($q->{kind} eq 'hours' ? ' (then the hours)' : '') . '   n: no' : "$more more line" . ($more == 1 ? '' : 's') . ': PgDn reads on, then y: yes   n: no')
    : ($more ? "$more newer line" . ($more == 1 ? '' : 's') . ' below, End goes there   ' : '') . ($i->{id} ? 'open until ' . strftime('%H:%M', localtime topic_until($i->{id})) . '   e: end this topic' : '');
  push @rows, ($q ? "\e[1;33m" : "\e[1m") . fit(" $do", $W) . "\e[0m";
  push @rows, "\e[7m" . fit(" \x{2191}\x{2193} choose  Tab next question  PgUp/PgDn scroll  l plain log  Ctrl-C ends app", $W) . "\e[0m";
  $#rows = $H - 1 if @rows > $H;
  my $out = '';
  for (0 .. $#rows) { next if ($ui{rows}[$_] // '') eq $rows[$_]; $out .= "\e[" . ($_ + 1) . ';1H' . Encode::encode('UTF-8', $rows[$_]) }
  $ui{rows} = \@rows;
  print $out if $out ne '';
}
sub ui_keys {
  my ($in) = @_;
  $ui{key} = now();
  if ($ui{deaf} > now()) { $ui{deaf} = now() + 1; return }
  my @items = @{ $ui{items} || [] } or return;
  my $alone = length $in == 1; # pasted text answers nothing
  while ($in =~ s/^(\e[\[O][0-9;]*[A-Za-z~]|.)//s) {
    my $k = $1;
    my ($at) = grep { $items[$_]{key} eq $ui{sel} } 0 .. $#items; $at //= 0;
    my $i = $items[$at];
    my $q = $i->{q};
    my $go = sub { $ui{sel} = $items[$_[0]]{key}; $ui{top} = undef; $ui{sure} = undef };
    if (defined $ui{secret}) {
      if ($k eq "\n" || $k eq "\r") { answer($q->{id}, $ui{secret}) if $q; $ui{secret} = undef; $ui{deaf} = now() + 1; return }
      elsif ($k eq "\e") { $ui{secret} = undef; $ui{deaf} = now() + 1; return }
      elsif ($k eq "\x7f" || $k eq "\b") { chop $ui{secret} }
      elsif ($k eq "\x15") { $ui{secret} = '' }
      elsif ($k !~ /^[\e\x00-\x1f]/) { $ui{secret} .= $k }
      next;
    }
    if ($ui{long}) { # not with Enter: it was just pressed
      if ($k eq 'y' && $alone) { answer($q->{id}, "y$ui{long}") if $q; $ui{long} = $ui{hours} = undef; $ui{deaf} = now() + 1; return }
      elsif ($k eq 'n' || $k eq "\e") { $ui{long} = undef; $ui{hours} = '' }
      next;
    }
    if (defined $ui{hours}) {
      if ($k eq "\n" || $k eq "\r") { my $h = hours($ui{hours}) or next; if ($h > $LONG_HOURS) { $ui{long} = $h; return } answer($q->{id}, "y$h") if $q; $ui{hours} = undef; $ui{deaf} = now() + 1; return }
      elsif ($k eq "\e" || $k eq 'n') { $ui{hours} = undef; $ui{deaf} = now() + 1; return }
      elsif ($k eq "\x7f" || $k eq "\b") { chop $ui{hours} }
      elsif ($k =~ /^\d$/ && length $ui{hours} < 4) { $ui{hours} .= $k }
      next;
    }
    if ($k =~ /^\e.A$/ || $k eq 'k') { $go->($at - 1) if $at }
    elsif ($k =~ /^\e.B$/ || $k eq 'j') { $go->($at + 1) if $at < $#items }
    elsif ($k eq "\t") { my ($next) = grep { $items[$_]{q} } $at + 1 .. $#items, 0 .. $at; $go->($next) if defined $next }
    elsif ($k eq "\e[5~") { $ui{top} = $ui{at} > $ui{page} ? $ui{at} - $ui{page} + 1 : 0 }
    elsif ($k eq "\e[6~" || $k eq ' ') { $ui{top} = $ui{at} + ($ui{page} > 1 ? $ui{page} - 1 : 1) }
    elsif ($k =~ /^\e.H$/ || $k eq "\e[1~") { $ui{top} = 0 }
    elsif ($k =~ /^\e.F$/ || $k eq "\e[4~") { $ui{top} = 1e9 }
    elsif (!$alone) { next }
    elsif ($k eq 'l') { $ui{left} = { map { $_->{key} => 1 } active(@items) }; my $left = $ui{left}; ui_leave(); $ui{left} = $left; return }
    elsif ($q && $k eq 'n') { answer($q->{id}, $q->{kind} eq 'password' ? '' : 'n') }
    elsif ($q && $q->{kind} eq 'password') { $ui{secret} = '' if $k eq "\n" || $k eq "\r" }
    elsif ($q && $k eq 'y') { if (!$ui{read}{ $q->{id} }) { next } if ($q->{kind} eq 'hours') { $ui{hours} = '' } else { answer($q->{id}, 'y') } }
    elsif ($i->{id} && $k eq 'e') {
      if ($ui{sure} && $ui{sure}{key} eq $i->{key} && $ui{sure}{until} > now()) { $ui{sure} = undef; end_topic($i->{id}) } else { $ui{sure} = { key => $i->{key}, until => now() + 5 } }
    }
    return if $alone;
  }
}

# ---------------------------------------------------------------- the app
sub serve {
  my ($port) = @_;
  die "Run it as the user the builds should run as, not as root.\n" if $< == 0;
  mkdir $_ for $BASE, $DIR;
  chmod 0700, $BASE, $DIR;
  mkdir "$DIR/$_" for qw(asks bin conn files log run title tlog topic);
  my $listen = IO::Socket::INET->new(LocalAddr => '0.0.0.0', LocalPort => $port, Listen => 16, ReuseAddr => 1)
    or die "Port $port is not free ($!). Which program has it: lsof -nP -iTCP:$port -sTCP:LISTEN\nAnother one: perl openspec-node.pl --port 8080\n";
  if (my $other = slurp("$DIR/pid")) { die "It runs already (process $other).\n" if $other =~ /^\d+$/ && $other != $$ && `ps -p $other -o command=` =~ /openspec-node/ }
  spit("$DIR/pid", $$);
  for my $d (qw(asks conn run title tlog topic)) { for (names("$DIR/$d")) { unlink "$DIR/$d/$_"; rmdir "$DIR/$d/$_" } } # left by a crash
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
  print "OpenSpec node on $host, account $ME, port $port. Ctrl-C ends it; type e to end an open topic, t for the full screen.\n";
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
  my $prompt = sub { print $current->{long} ? 'Really for ' . in_days($current->{long}) . '? [y/N] ' : $current->{kind} eq 'password' ? 'Password: ' : $current->{kind} eq 'hours' ? '[y/y<hours>/N] ' : '[y/N] '; $prompted = 1 };
  my $show = sub { # what was added to the log
    open my $h, '<', $LOG or return; seek $h, $seen, 0; local $/; my $new = <$h>; close $h;
    return if !defined $new || $new !~ /\n/;
    $new =~ s/[^\n]*\z//; $seen += length $new;
    print "\n" if $prompted; $prompted = 0;
    print $new;
  };
  my $tty = -t STDIN && -t STDOUT && ($ENV{TERM} // 'dumb') ne 'dumb';
  my $head = Encode::decode('UTF-8', "OpenSpec node on $host, account $ME, port $port");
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
        if (!$pid) { setpgrp 0, 0; $SIG{$_} = 'DEFAULT' for qw(INT TERM HUP TSTP); close $listen; connection($c, $ip); POSIX::_exit(0) }
        $child{$pid} = { what => 'connection', ip => $ip };
        close $c;
      } else {
        my $n = sysread STDIN, my $x, 4096;
        if (!$n) { next if !defined $n && $!{EINTR}; $watch->remove(\*STDIN); ui_leave(); $tty = 0; next }
        if ($ui{on}) { ui_keys($x) } else { $typed .= $x }
      }
    }
    while ($typed =~ s/^([^\n]*)\n//) {
      my $line = $1;
      if ($current) {
        my $hours;
        if (my $long = delete $current->{long}) {
          if ($line !~ /^\s*(?:y|yes|j|ja)\s*$/i) { print "Not allowed yet.\n"; $prompted = 0; next }
          $hours = $long;
        } elsif ($current->{kind} eq 'hours' && $line =~ /^\s*[yj]/i) {
          $hours = $line =~ /^\s*(?:y|yes|j|ja)\s*(\d*)\s*h?\s*$/i ? hours($1) : undef;
          if (!$hours) { print "y, or y and the hours, e.g. y1 or y10; anything else: no.\n"; $prompted = 0; next }
          if ($hours > $LONG_HOURS) { $current->{long} = $hours; $prompted = 0; next }
        }
        my $answer = $hours ? "y$hours" : $current->{kind} eq 'password' ? $line : $line =~ /^\s*[yj]/i ? 'y' : 'n';
        $echo->(1), print "\n" if $current->{kind} eq 'password';
        answer($current->{id}, $answer); $current = undef; $prompted = 0; $typed = '';
      } elsif ($line =~ /^\s*e(?:\s*#?(\d+)|\s+(all))?\s*$/i) {
        my ($n, $all) = ($1, $2);
        my @t = grep { !$n || $_->{n} == $n } open_topics();
        if (!@t) { print $n ? "No topic #$n is open.\n" : "No topic is open.\n" }
        elsif (@t > 1 && !$all) { print 'Several are open: ', join(', ', map { "#$_->{n} $_->{title}" } @t), ". Type e and the number, or e all.\n" }
        else { end_topic($_->{id}) for @t }
      } elsif ($tty && $line =~ /^\s*t\s*$/i) { $show->(); ui_enter('all', 1); last }
      elsif ($line =~ /\S/) { print 'Ctrl-C ends the app, e ends an open topic', $tty ? ', t opens the full screen' : '', ".\n" }
    }
    while ((my $pid = waitpid -1, WNOHANG) > 0) {
      my $was = delete $child{$pid} or next;
      next if $was->{what} ne 'connection';
      my ($ssh, $in) = ("$DIR/conn/$pid.ssh", "$DIR/conn/$pid.in");
      $tell_once->($was->{ip}, 'SSH without the key of a paired Mac') if -f $ssh && !-f $in;
      unlink $ssh, $in;
    }
    for my $t (open_topics()) { if (time > $t->{until} && !grep { index($_, "$t->{id}.") == 0 } running()) { note("topic \"$t->{title}\": its " . in_hours($t->{hours}) . ' are over', $t->{n}); unlink "$DIR/topic/$t->{id}" } }
    if ($tty) {
      my @items = items();
      my @active = active(@items);
      if (!$ui{on} && @active > 1 && (!$current || $current->{kind} ne 'password') && grep { !$ui{left}{ $_->{key} } } @active) {
        $show->();
        my ($ask) = ((grep { $current && $_->{q} && $_->{q}{id} eq $current->{id} } @active), (grep { $_->{q} } @active), @active);
        ui_enter($ask->{key}, 0);
      }
      if ($ui{on}) {
        $current = undef; $prompted = 0; $typed = '';
        $ui{busy} = now() if @active;
        if (!$ui{by_hand} && now() - $ui{busy} > 5 && now() - $ui{key} > 20) { ui_leave() } else { ui_draw($head, @items); next }
      }
    }
    if ($current && !-f "$DIR/asks/$current->{id}.q") { $echo->(1) if $current->{kind} eq 'password'; print "\n(no answer needed any more)\n"; $current = undef; $prompted = 0 }
    $show->();
    if (!$current and my ($q) = grep { /\.q$/ } names("$DIR/asks")) {
      my ($kind, undef, $text) = split /\n/, slurp("$DIR/asks/$q") // next, 3;
      POSIX::tcflush(0, POSIX::TCIFLUSH()) if -t STDIN; # typed before the question showed: no answer to it
      $typed = '';
      $current = { id => $q =~ s/\.q$//r, kind => $kind };
      $echo->(0) if $kind eq 'password';
      print "\a\n----------------------------------------------------------------\n$text\n";
    }
    $prompt->() if $current && !$prompted;
  }
  ui_leave();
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
else { print grep { s/^# ?// } (split /^/m, slurp($0))[2 .. 24]; exit 1 }
