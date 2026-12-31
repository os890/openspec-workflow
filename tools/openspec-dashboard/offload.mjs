#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// OpenSpec offload: builds and tests of any project run on a build Mac in the LAN while it is reachable, here otherwise.
// The sources stay on this Mac (commits and pushes happen here); a build Mac gets a copy of the project's files, runs the
// command and sends back what the build changed (target/, reports, …). Nothing has to be set up per project.
//
//   node offload.mjs on | off             turn it on (a PreToolUse hook in ~/.claude/settings.json) or off
//   node offload.mjs bundle [dir]        openspec-build-mac/ (and its zip) in dir, for a new build Mac: the filled-in setup script and a README
//   node offload.mjs setup-script [file]  only the self-contained setup script (filled in: key, LAN, JDKs, images)
//   node offload.mjs add <host> [--user u] [--name n] [--yes]   trust a build Mac (shows its key fingerprint first)
//   node offload.mjs node-app [dir]      openspec-node/ in dir: the app that makes a Mac an optional build Mac while it runs
//   node offload.mjs pair <host> [--port 80] [--name n]   pair with a Mac on which that app runs
//   node offload.mjs setup <name>        set it up as a build Mac, through the app, after a yes there
//   node offload.mjs topic <name> '<title>' [--file f]… -- '<commands>'   set something else up there (one yes for all of it)
//   node offload.mjs topic-open <name> '<title>' '<what it does>' | topic-put <name> <topic> <file> |
//                    topic-run <name> <topic> -- '<commands>' | topic-close <name> <topic>   the same in steps
//   node offload.mjs has <name> '<tools>'   which of these tools are there
//   node offload.mjs remove <name>
//   node offload.mjs status | doctor | discover | key
//   node offload.mjs run -- '<command>'   what the hook turns a build command into (works by hand too)
//
// What is offloaded (the hook decides; see plan()): Maven/Gradle test, verify, package, check, build; podman/docker build
// (the image is copied back). Not: dev mode, install/deploy, anything with git, absolute paths outside the project, or a
// project whose build reads .git. When no build Mac answers (or all are busy), the command runs here: transparently, with
// one line saying so, and the dashboard shows it (amber icon).
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readSettings, withoutHook } from './agent-hook.mjs';

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
export const DIR = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'openspec-dashboard', 'offload');
const F = {
  config: path.join(DIR, 'config.json'), key: path.join(DIR, 'id_ed25519'), known: path.join(DIR, 'known_hosts'),
  health: path.join(DIR, 'health.json'), jobs: path.join(DIR, 'jobs.jsonl'), running: path.join(DIR, 'running'), sent: path.join(DIR, 'sent'), locks: path.join(DIR, 'locks'),
};
const SSH = process.env.OSD_OFFLOAD_SSH || 'ssh'; // tests replace ssh and ssh-keyscan
const KEYSCAN = process.env.OSD_OFFLOAD_KEYSCAN || 'ssh-keyscan';
const CLAUDE_SETTINGS = process.env.OSD_OFFLOAD_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
const ENV_PASS = ['MAVEN_OPTS', 'MAVEN_ARGS', 'GRADLE_OPTS', 'JAVA_OPTS', 'JAVA_TOOL_OPTIONS', 'CI', 'TZ', 'LANG', 'LC_ALL', 'TESTCONTAINERS_RYUK_DISABLED', 'QUARKUS_PROFILE'];
const BACK_EXCLUDE = ['node_modules', '.git', '.gradle', '.pnpm-store', '.cache'];
const HEALTH_TTL = 60e3;

const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(t, f); };
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const b64 = (s) => Buffer.from(String(s)).toString('base64');
const say = (s) => process.stderr.write(`⇢ offload: ${s}\n`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export const config = () => ({ on: false, hosts: [], busyWaitSec: 180, buildMemGB: 3, patterns: [], backExclude: [], ...readJson(F.config, {}) });
const saveConfig = (c) => writeJson(F.config, c);

// ------------------------------------------------------------------------------------------------ what is offloaded
const BUILD = [
  { kind: 'maven', tool: /(^|[\s;&|(])(\S*\/)?(mvnw|mvnd?)(?=\s|$)/, goal: /(^|\s)(test|verify|integration-test|package|(clean\s+)?(test|verify))(?=\s|$)/, not: /quarkus:dev|spring-boot:run|jetty:run|exec:(java|exec)|(^|\s)(install|deploy|release:\S*|versions:\S*|dependency:tree|help:\S*)(?=\s|$)|(^|\s)(-v|--version)(\s|$)/ },
  { kind: 'gradle', tool: /(^|[\s;&|(])(\S*\/)?(gradlew|gradle)(?=\s|$)/, goal: /(^|\s)(test|check|build|integrationTest)(?=\s|$)/, not: /bootRun|quarkusDev|(^|\s)(run|publish\S*)(?=\s|$)|--continuous|(^|\s)-t(\s|$)/ },
  { kind: 'image', tool: /(^|[\s;&|(])(podman|docker)\s+(image\s+)?build(?=\s)/, goal: /./, not: /$^/ },
];
// never offloaded: talks to this Mac, its services or git; or keeps running
const LOCAL_ONLY = /(^|[\s;&|(])(git|gh|open|pbcopy|pbpaste|osascript|kill|pkill|killall|launchctl|nohup|disown|sudo|brew|claude)(?=\s|$)|(^|[\s;&|(])(podman|docker)\s+(?!(image\s+)?build\b)|localhost|127\.0\.0\.1|(^|\s)&\s*$/;
const NEEDS_GIT = /git-commit-id|buildnumber-maven|gitProperties|jgit|com\.palantir\.git-version|axion-release/;

export function findRoot(dir) { // the folder with .git (a worktree has a .git file)
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (d === path.dirname(d)) return null;
  }
}
const unquote = (s) => s.replace(/^'(.*)'$/s, '$1').replace(/^"(.*)"$/s, '$1');

// Is this command offloaded? { ok, reason, prefix (a leading cd, stays in the shell), cmd (the rest), kind, root, cwd }
export function plan(command, cwd, cfg = config()) {
  let cmd = String(command ?? '').trim(), prefix = '', dir = cwd;
  if (!cmd || cmd.length > 4000) return { ok: false, reason: 'empty or long' };
  const cd = cmd.match(/^cd\s+('[^']*'|"[^"]*"|[^\s;&|]+)\s*&&\s*/);
  if (cd) { prefix = cd[0]; dir = path.resolve(cwd, unquote(cd[1]).replace(/^~(?=\/|$)/, os.homedir())); cmd = cmd.slice(cd[0].length); }
  const extra = (cfg.patterns ?? []).map((p) => { try { return { kind: 'custom', tool: new RegExp(p), goal: /./, not: /$^/ }; } catch { return null; } }).filter(Boolean);
  const hit = [...BUILD, ...extra].find((b) => b.tool.test(cmd) && b.goal.test(cmd.replace(b.tool, ' ')) && !b.not.test(cmd));
  if (!hit) return { ok: false, reason: 'no build command' };
  if (LOCAL_ONLY.test(cmd)) return { ok: false, reason: 'uses this Mac (git, a service, a process, …)' };
  const root = findRoot(dir);
  if (!root) return { ok: false, reason: 'not in a git project' };
  // the project's own absolute path becomes relative; any other absolute path or home/temp folder stays here
  const rel = path.relative(dir, root) || '.';
  cmd = cmd.split(root + '/').join(rel + '/').split(root).join(rel);
  if (/(^|[\s='"(<>:])(\/(?!dev\/(null|stdout|stderr)\b)|~)|\$(HOME|TMPDIR|\{HOME\}|\{TMPDIR\})/.test(cmd)) return { ok: false, reason: 'writes or reads outside the project' };
  for (const f of ['pom.xml', 'build.gradle', 'build.gradle.kts']) {
    try { if (NEEDS_GIT.test(fs.readFileSync(path.join(root, f), 'utf8'))) return { ok: false, reason: `the build reads .git (${f})` }; } catch { /* none */ }
  }
  return { ok: true, prefix, cmd, kind: hit.kind, root, cwd: dir };
}

// ------------------------------------------------------------------------------------------------ ssh to a build Mac
const sshArgs = (h, timeout = 5) => ['-T', '-i', F.key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', `UserKnownHostsFile=${F.known}`, '-o', 'StrictHostKeyChecking=yes',
  '-o', 'AddressFamily=inet', '-o', `ConnectTimeout=${timeout}`, '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3', '-o', 'LogLevel=ERROR', '-p', String(h.port ?? 22), `${h.user}@${h.address}`];
function ssh(h, words, { input, timeout = 15000 } = {}) { // → { code, out, err }
  return new Promise((resolve) => {
    const p = spawn(SSH, [...sshArgs(h), words.join(' ')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', done = false;
    const t = setTimeout(() => { if (!done) { err += 'timed out'; p.kill('SIGKILL'); } }, timeout);
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8'); // a chunk may end within a character
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { err += e.message; });
    p.on('close', (code) => { done = true; clearTimeout(t); resolve({ code: code ?? 255, out, err: err.trim() }); });
    p.stdin.on('error', () => {});
    p.stdin.end(input ?? '');
  });
}
const hostKey = (h) => h.name || h.address;
export async function ping(h, dir = '') {
  const t0 = Date.now();
  const r = await ssh(h, ['ping', dir].filter(Boolean), { timeout: 9000 });
  let info = null; try { info = JSON.parse(r.out.trim().split('\n').pop()); } catch { /* below */ }
  const res = r.code === 0 && info ? { ok: true, t: Date.now(), ms: Date.now() - t0, info } : { ok: false, t: Date.now(), err: r.err.split('\n').pop() || `exit ${r.code}`, unreachable: r.code === 255 };
  const all = readJson(F.health, {}); all[hostKey(h)] = { ...res, info: res.info ? { ...res.info, id: undefined } : all[hostKey(h)]?.info ?? null, lastOk: res.ok ? res.t : all[hostKey(h)]?.lastOk ?? null };
  try { writeJson(F.health, all); } catch { /* read-only state: still answered */ }
  return res;
}

// ------------------------------------------------------------------------------------------------ run
const javaMajor = () => {
  const rel = (home) => { try { return fs.readFileSync(path.join(home, 'release'), 'utf8').match(/^JAVA_VERSION="(\d+)/m)?.[1] ?? null; } catch { return null; } };
  if (process.env.JAVA_HOME) return rel(process.env.JAVA_HOME);
  for (const d of (process.env.PATH ?? '').split(':')) {
    try { const j = fs.realpathSync(path.join(d, 'java')); return rel(path.dirname(path.dirname(j))); } catch { /* next */ }
  }
  return null;
};
const dirName = (root) => `${path.basename(root).replace(/[^\w.-]/g, '_').slice(0, 60)}-${createHash('sha256').update(root).digest('hex').slice(0, 10)}`;
const projectFiles = (root) => {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { maxBuffer: 256 << 20 });
  if (r.status !== 0) throw new Error('git ls-files failed');
  return r.stdout.toString().split('\0').filter(Boolean).filter((p) => !/(^|\/)\.offload-ctl(\/|$)/.test(p));
};
function lockRoot(root) { // one offloaded build per project folder at a time
  fs.mkdirSync(F.locks, { recursive: true, mode: 0o700 });
  const f = path.join(F.locks, dirName(root));
  try { fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); return () => { try { fs.unlinkSync(f); } catch { /* gone */ } }; }
  catch { const pid = Number(fs.readFileSync(f, 'utf8')); if (!alive(pid)) { fs.unlinkSync(f); return lockRoot(root); } return null; }
}
const logJob = (j) => { try { fs.mkdirSync(DIR, { recursive: true, mode: 0o700 }); fs.appendFileSync(F.jobs, JSON.stringify(j) + '\n'); } catch { /* no log, no harm */ } };
const shortCmd = (s) => String(s).replace(/\s+/g, ' ').slice(0, 160);

function local(command, why, meta) { // the command as it was, in this shell's folder
  if (why) say(`${why} — running it here`);
  const job = { ...meta, mode: why ? 'failover' : 'local', reason: why ?? null, t0: Date.now(), pid: process.pid };
  const rf = path.join(F.running, `${process.pid}.json`);
  try { writeJson(rf, job); } catch { /* fine */ }
  return new Promise((resolve) => {
    const p = spawn(process.env.SHELL || '/bin/zsh', ['-c', command], { stdio: 'inherit' });
    const stop = (sig) => () => { p.kill(sig); };
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, stop(s));
    p.on('close', (code, sig) => {
      try { fs.unlinkSync(rf); } catch { /* gone */ }
      const c = code ?? (sig ? 128 + (os.constants.signals[sig] ?? 15) : 1);
      logJob({ ...job, t1: Date.now(), code: c });
      resolve(c);
    });
  });
}

// how many full gates (local CI) of this Mac run on a build Mac now
const gatesOn = (h) => runningJobs().filter((j) => j.kind === 'local-ci' && j.host === hostKey(h)).length;
// what is free on a build Mac for one more build, in GB: without what its Podman VM may still take
export const memFree = (i) => (i.memGB ?? 0) - (i.memUsedGB ?? 0) - Math.max(0, (i.vmMemMB ?? 0) / 1024 - (i.vmUsedGB ?? 0));
// builds run side by side, full gates too, as many as there are slots and memory for: one more beside those there needs
// cfg.buildMemGB of free memory and no memory warning of macOS
async function pickHost(cfg, dir, { stopped = () => false } = {}) { // → { host, info } | { why }
  const short = (i) => i.running > 0 && (i.pressure >= 2 || memFree(i) < cfg.buildMemGB);
  const until = Date.now() + (cfg.busyWaitSec ?? 180) * 1000;
  for (let first = true; ; first = false) {
    const isFree = (r) => r.ok && (r.info.running ?? 0) < (r.info.slots ?? 1) && !short(r.info);
    const res = await new Promise((resolve) => { // the first free build Mac that answers wins; an unreachable one is not waited for
      const out = []; let left = cfg.hosts.length;
      cfg.hosts.forEach(async (h, i) => {
        const c = readJson(F.health, {})[hostKey(h)];
        const r = c && !c.ok && c.unreachable && Date.now() - c.t < 20e3 ? c : await ping(h, dir); // just failed: no second timeout
        out[i] = { h, r };
        if (isFree(r)) resolve([{ h, r }]);
        if (--left === 0) resolve(out);
      });
    });
    const up = res.filter((x) => x.r.ok);
    const free = up.find((x) => isFree(x.r));
    if (free) return { host: free.h, info: free.r.info };
    if (!up.length) return { why: cfg.hosts.length === 1 ? `${hostKey(cfg.hosts[0])} is not reachable (${res[0].r.err})` : 'no build Mac is reachable' };
    if (stopped()) return { why: 'stopped' };
    // a full gate takes long: nothing waits for one
    if (up.every((x) => gatesOn(x.h) >= (x.r.info.slots ?? 1) || (gatesOn(x.h) && short(x.r.info)))) {
      return { why: up.map((x) => `${hostKey(x.h)}: a full gate is running there${gatesOn(x.h) < (x.r.info.slots ?? 1) ? ' and the memory is not enough for one more build' : ''}`).join(', ') };
    }
    if (Date.now() > until) return { why: `${up.map((x) => hostKey(x.h)).join(', ')} still busy after ${cfg.busyWaitSec} s` };
    if (first) say(`${up.map((x) => `${hostKey(x.h)} (${x.r.info.running} of ${x.r.info.slots} builds)`).join(', ')} busy — waiting for a free slot (at most ${cfg.busyWaitSec} s)`);
    await new Promise((r) => setTimeout(r, 10e3));
  }
}

function pipeInto(cmd, args, opts, feed) { // spawn with stdin fed from another child's stdout → exit code
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['pipe', opts.stdout ?? 'ignore', 'pipe'], cwd: opts.cwd });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { err += e.message; });
    feed(p.stdin);
    p.on('close', (code) => resolve({ code: code ?? 255, err: err.trim() }));
  });
}

// the files in this project's folder on a build Mac: path -> "size:seconds"; null when it does not tell
async function remoteTree(h, dir) {
  const r = await ssh(h, ['tree', dir], { timeout: 60000 });
  if (r.code !== 0) return null;
  return new Map(r.out.split('\n').map((l) => l.match(/^(\d+:-?\d+):\.\/(.+)$/)).filter(Boolean).map((m) => [m[2], m[1]]));
}
// which of these paths git does not ignore in this folder; none when git cannot tell
function notIgnored(root, paths) {
  if (!paths.length) return [];
  const r = spawnSync('git', ['-C', root, 'check-ignore', '--stdin', '-z'], { input: paths.join('\0'), maxBuffer: 1 << 28 });
  if (r.status !== 0 && r.status !== 1) return [];
  const ignored = new Set(r.stdout.toString().split('\0'));
  return paths.filter((p) => !ignored.has(p));
}
// Sends only what changed since the last upload to this Mac (the whole tree when it lost track). exact (local CI): the
// folder there becomes this one, as a checkout and `git clean` make it here: what a run there changed is sent again,
// what it left is deleted, and only what git ignores (target/, node_modules/) stays
async function upload(h, info, root, dir, { exact = false } = {}) {
  const files = projectFiles(root);
  const there = exact ? await remoteTree(h, dir) : null;
  const sentFile = path.join(F.sent, `${hostKey(h).replace(/[^\w.-]/g, '_')}-${dir}.json`);
  const sent = readJson(sentFile, null);
  const full = !sent || sent.id !== info.id || !info.id;
  const now = {}, changed = [];
  for (const p of files) {
    let st; try { st = fs.lstatSync(path.join(root, p)); } catch { continue; } // listed but deleted meanwhile
    if (!st.isFile() && !st.isSymbolicLink()) continue;
    now[p] = `${st.size}:${Math.floor(st.mtimeMs)}`;
    if (full || sent.files[p] !== now[p] || (there && there.get(p) !== `${st.size}:${Math.floor(st.mtimeMs / 1000)}`)) changed.push(p);
  }
  const drop = there ? notIgnored(root, [...there.keys()].filter((p) => !Object.hasOwn(now, p))) : [];
  const id = randomBytes(8).toString('hex');
  const ctl = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-offload-'));
  try {
    fs.mkdirSync(path.join(ctl, '.offload-ctl'));
    fs.writeFileSync(path.join(ctl, '.offload-ctl', 'list'), Object.keys(now).join('\0'));
    fs.writeFileSync(path.join(ctl, '.offload-ctl', 'id'), id);
    if (drop.length) fs.writeFileSync(path.join(ctl, '.offload-ctl', 'drop'), drop.map((p) => p + '\0').join(''));
    const list = path.join(ctl, 'tar-list'), ctlTar = path.join(ctl, 'ctl.tar');
    fs.writeFileSync(list, changed.map((p) => p + '\0').join(''));
    const c = spawnSync('/usr/bin/tar', ['-c', '-f', ctlTar, '-C', ctl, '.offload-ctl']);
    if (c.status !== 0) return { code: 1, err: `tar: ${String(c.stderr).trim()}` };
    // the changed files from the project folder, then the control files (file list, upload id) from their own archive
    const tar = spawn('/usr/bin/tar', ['-c', '-f', '-', '--null', '-T', list, `@${ctlTar}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let tarErr = ''; tar.stderr.on('data', (d) => { tarErr += d; });
    const r = await pipeInto(SSH, [...sshArgs(h), `put ${dir}`], {}, (stdin) => { stdin.on('error', () => {}); tar.stdout.pipe(stdin); });
    const tarCode = await new Promise((res) => (tar.exitCode !== null ? res(tar.exitCode) : tar.on('close', res)));
    if (r.code === 0 && tarCode !== 0) return { code: 1, err: `tar: ${tarErr.trim().split('\n').pop()}` };
    if (r.code === 0) writeJson(sentFile, { id, t: Date.now(), files: now });
    return { ...r, changed: changed.length, full };
  } finally { fs.rmSync(ctl, { recursive: true, force: true }); }
}

export async function run(command) {
  const cfg = config();
  const p = plan(command, process.cwd(), cfg);
  const meta = { cmd: shortCmd(command), root: p.root ?? findRoot(process.cwd()) ?? process.cwd(), kind: p.kind ?? null };
  if (!p.ok) return local(command, null, meta);
  if (!cfg.on || !cfg.hosts.length) return local(command, cfg.on ? 'no build Mac is set up' : null, meta);
  if (!fs.existsSync(F.key)) return local(command, 'no key (node offload.mjs key)', meta);
  const release = lockRoot(p.root);
  if (!release) return local(command, 'this project is already building on a build Mac', meta);
  const dir = dirName(p.root), job = randomBytes(6).toString('hex');
  const rf = path.join(F.running, `${process.pid}.json`);
  let host;
  try {
    const pick = await pickHost(cfg, dir);
    if (!pick.host) return await local(command, pick.why, meta);
    host = pick.host;
    const t0 = Date.now();
    const up = await upload(host, pick.info, p.root, dir);
    if (up.code !== 0) return await local(command, up.code === 255 ? `${hostKey(host)} went away during the upload` : up.code === 75 ? `${hostKey(host)} became busy` : `upload to ${hostKey(host)} failed (${up.err})`, meta);
    const jm = javaMajor();
    say(`running on ${hostKey(host)}${up.full ? ' (first upload of this project there)' : ''}${up.changed ? ` · ${up.changed} file${up.changed === 1 ? '' : 's'} sent` : ''}${jm ? ` · JDK ${jm}` : ''}`);
    const env = ENV_PASS.filter((k) => process.env[k] !== undefined && !/[\n\r]/.test(process.env[k])).map((k) => `${k}=${process.env[k]}`).join('\n');
    const rel = path.relative(p.root, p.cwd);
    const words = ['run', dir, b64(rel) || '-', jm ?? '-', b64(p.cmd), b64(env) || '-', job];
    writeJson(rf, { ...meta, mode: 'remote', host: hostKey(host), t0, pid: process.pid });
    let stopped = null; // stopped here (Esc, a timeout): the build Mac stops too, and nothing runs again here
    const code = await new Promise((resolve) => {
      const s = spawn(SSH, [...sshArgs(host), words.map((w) => (w === '' ? '-' : w)).join(' ')], { stdio: ['pipe', 'inherit', 'inherit'] });
      s.stdin.on('error', () => {}); // kept open: when it closes, the build Mac stops the build
      const stops = ['SIGTERM', 'SIGINT', 'SIGHUP'].map((sig) => [sig, () => { stopped = sig; s.kill('SIGTERM'); }]);
      for (const [sig, f] of stops) process.on(sig, f);
      s.on('close', (c) => { for (const [sig, f] of stops) process.off(sig, f); resolve(c ?? 255); });
    });
    try { fs.unlinkSync(rf); } catch { /* gone */ }
    if (stopped) {
      logJob({ ...meta, mode: 'remote', host: hostKey(host), t0, t1: Date.now(), code: 128 + (os.constants.signals[stopped] ?? 15), stopped: true });
      return 128 + (os.constants.signals[stopped] ?? 15);
    }
    if (code === 255) {
      logJob({ ...meta, mode: 'remote', host: hostKey(host), t0, t1: Date.now(), code, lost: true });
      return await local(command, `lost ${hostKey(host)} during the build`, meta);
    }
    // what the build changed comes back; files edited here meanwhile stay (--keep-newer-files)
    const back = await pipeInto('/usr/bin/tar', ['-x', '-p', '--keep-newer-files', '-f', '-'], { cwd: p.root }, (stdin) => {
      const g = spawn(SSH, [...sshArgs(host, 8), `get ${dir} ${job} ${b64([...BACK_EXCLUDE, ...(cfg.backExclude ?? [])].join(' '))}`], { stdio: ['ignore', 'pipe', 'ignore'] });
      stdin.on('error', () => {}); g.stdout.pipe(stdin);
    });
    if (back.code !== 0) say(`the results did not all come back from ${hostKey(host)} (${back.err.split('\n').pop() || 'connection'}): reports in target/ may be older`);
    if (code === 0 && p.kind === 'image') await copyImages(host, p.cmd);
    logJob({ ...meta, mode: 'remote', host: hostKey(host), t0, t1: Date.now(), code });
    return code;
  } finally { release(); try { fs.unlinkSync(rf); } catch { /* gone */ } }
}

// the tools a ping lists (offload-remote.sh); others are asked for by name ("has", version 4)
const PING_TOOLS = ['git', 'cargo', 'rustc', 'node', 'pnpm', 'npm', 'podman', 'docker', 'java', 'mvn', 'gradle', 'python3', 'make'];
export const missingTools = (info, requires) => (Array.isArray(info?.tools) ? requires.filter((t) => PING_TOOLS.includes(t) && !info.tools.includes(t)) : []);
async function lacks(h, info, requires) {
  const missing = missingTools(info, requires), others = requires.filter((t) => !PING_TOOLS.includes(t));
  if (!others.length || !(info.v >= 4)) return missing;
  const r = await ssh(h, ['has', b64(others.join(' '))], { timeout: 9000 });
  if (r.code !== 0) return missing;
  const there = r.out.split(/\s+/);
  return [...missing, ...others.filter((t) => !there.includes(t))];
}

// A command of the local CI (ci.mjs) on a build Mac: the folder (a worktree at the revision) goes there, the command runs
// with its output streamed to onData, and nothing comes back but the exit code. → { code, host } or, when no build Mac
// can take it, { fallback: why } (the caller runs it here). requires: tools the command needs; a build Mac that lacks
// one is not used (one too old to say is used). entry.stopped: stopped by the caller, nothing starts any more; with
// shutdown (the dashboard ends) a run there goes on. A build Mac of version 6 keeps the run under its id, whatever
// becomes of the connection (this Mac slept, another network, a restart): entry.onJob gets { host, job, t0 }, and with
// that as resume the result is fetched later, or { gone } when the build Mac does not know it. t1: when it ended there.
export async function runCommand({ root, command, onData = () => {}, entry = {}, requires = [], timeoutMin = 180, resume = null }) {
  const cfg = config();
  if (!cfg.hosts.length) return { fallback: 'no build Mac is set up' };
  if (!fs.existsSync(F.key)) return { fallback: 'no offload key (node offload.mjs key)' };
  const release = lockRoot(root);
  if (!release) return { fallback: 'this folder is already running on a build Mac' };
  const dir = dirName(root), job = resume?.job ?? randomBytes(6).toString('hex');
  const meta = { cmd: shortCmd(command), root, kind: 'local-ci' }, rf = path.join(F.running, `${process.pid}-${job}.json`);
  const ended = (name, t0, r) => { if (!entry.stopped?.shutdown) logJob({ ...meta, mode: 'remote', host: name, t0, t1: r.t1 ?? Date.now(), code: r.code ?? 255, ...(r.code == null ? { lost: true } : {}) }); return r; };
  try {
    if (resume) {
      const host = cfg.hosts.find((h) => hostKey(h) === resume.host);
      if (!host) return { gone: true };
      entry.onHost?.(resume.host);
      writeJson(rf, { ...meta, mode: 'remote', host: resume.host, t0: resume.t0, pid: process.pid });
      const r = await keptRun(host, job, null, { onData, entry });
      return r.gone ? r : ended(resume.host, resume.t0, r);
    }
    const pick = await pickHost({ ...cfg, busyWaitSec: Math.min(cfg.busyWaitSec ?? 180, 120) }, dir, { stopped: () => !!entry.stopped });
    if (entry.stopped) return { code: 130 };
    if (!pick.host) return { fallback: pick.why };
    const host = pick.host, name = hostKey(host);
    const missing = await lacks(host, pick.info, requires);
    if (missing.length) return { fallback: `${name} lacks ${missing.join(', ')} (set it up there over ssh)`, missing, host: name };
    if (entry.stopped) return { code: 130, host: name };
    entry.onHost?.(name);
    const t0 = Date.now();
    writeJson(rf, { ...meta, mode: 'remote', host: name, t0, pid: process.pid });
    const exact = pick.info?.v >= 5;
    const up = await upload(host, pick.info, root, dir, { exact });
    if (entry.stopped) return { code: 130, host: name };
    if (up.code !== 0) return { fallback: up.code === 255 ? `${name} went away during the upload` : up.code === 75 ? `${name} became busy` : `upload to ${name} failed (${up.err})` };
    onData(`# remote: ${name}${up.full ? ' (first upload of this project there)' : ''}${up.changed ? `, ${up.changed} file${up.changed === 1 ? '' : 's'} sent` : ''}\n`);
    if (!exact) onData(`# ${name} has an older setup: files that earlier runs changed or left there stay. Run the current setup bundle there.\n`);
    if (pick.info?.v >= 6) {
      await entry.onJob?.({ host: name, job, t0 }); // before it starts: a restart of the dashboard asks for it
      const r = await keptRun(host, job, ['run', dir, '-', '-', b64(command), '-', job, String(Math.ceil(timeoutMin * 60)), 'keep'], { onData, entry });
      return r.gone ? { fallback: r.busy ? `${name} became busy` : `${name} did not run it${r.err ? ` (${r.err})` : ''}` } : ended(name, t0, r);
    }
    // the build Mac's own limit is a little later: it only counts when this Mac is gone
    const words = ['run', dir, '-', '-', b64(command), '-', job, String(Math.ceil(timeoutMin * 60) + 60)];
    onData(`# ${name} has an older setup: without the connection (this Mac sleeps) the run ends there. Send it the current offload commands.\n`);
    let timedOut = false;
    const code = await new Promise((resolve) => {
      const s = spawn(SSH, [...sshArgs(host), words.join(' ')], { stdio: ['pipe', 'pipe', 'pipe'] });
      s.stdin.on('error', () => {}); // kept open: when it closes, the build Mac stops the command
      s.stdout.on('data', onData); s.stderr.on('data', onData);
      entry.stop = () => { try { s.kill('SIGTERM'); } catch { /* gone */ } };
      const timer = setTimeout(() => { timedOut = true; onData(`\n# local CI: timed out after ${Math.round(timeoutMin)} min\n`); entry.stop(); }, timeoutMin * 60e3);
      s.on('error', (e) => onData(`# ssh: ${e.message}\n`));
      s.on('close', (c) => { clearTimeout(timer); resolve(timedOut ? 124 : c ?? 255); });
    });
    logJob({ ...meta, mode: 'remote', host: name, t0, t1: Date.now(), code, ...(code === 255 ? { lost: true } : {}) });
    if (code === 255 && !entry.stopped) return { fallback: `lost ${name} during the run` };
    return { code, host: name };
  } finally { release(); try { fs.unlinkSync(rf); } catch { /* not there */ } }
}

// A run that the build Mac keeps under its id: start it (words) or go on with it, and read its output until it is over,
// over as many connections as it takes. → { code, host, t1 }, { gone } when it is not known there, { fallback } when the
// build Mac stays away. for LOST_MS. Only the time this Mac is awake counts: a try that seems to take longer than AWAKE_MS was a sleep
const LOST_MS = Number(process.env.OSD_OFFLOAD_LOST_MS) || 5 * 60e3, AWAKE_MS = 15e3, RETRY = Number(process.env.OSD_OFFLOAD_RETRY_MS) || 5000;
async function keptRun(h, job, words, { onData, entry }) {
  const name = hostKey(h);
  let at = 0, lost = 0, since = 0, told = false, child = null, wake = () => {}, lineEnd = true;
  entry.stop = () => { try { child?.kill('SIGTERM'); } catch { /* gone */ } wake(); if (!entry.stopped?.shutdown) stopThere(h, job); };
  const say_ = (text) => onData(`${lineEnd ? '' : '\n'}# remote: ${text}\n`);
  const stream = (w) => new Promise((resolve) => {
    let err = '';
    const s = child = spawn(SSH, [...sshArgs(h), w.join(' ')], { stdio: ['pipe', 'pipe', 'pipe'] });
    s.stdin.on('error', () => {});
    s.stdout.on('data', (d) => { at += d.length; lineEnd = d.at(-1) === 10; onData(d); });
    s.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    s.on('error', (e) => { err += e.message; });
    s.on('close', (code) => { child = null; resolve({ code: code ?? 255, err: err.trim().split('\n').at(-1) }); });
  });
  for (let last = null; ;) {
    if (words) last = await stream(words);
    if (entry.stopped) return { code: 130, host: name };
    since ||= Date.now();
    const r = await ssh(h, ['state', job], { timeout: 9000 }), [state, code, bytes, end] = r.out.trim().split(' ');
    if (entry.stopped) return { code: 130, host: name };
    if (r.code !== 0 || !/^(running|done|unknown)$/.test(state)) {
      words = null;
      if (lost >= LOST_MS) { stopThere(h, job); return { fallback: `lost ${name} during the run` }; } // runs here now
      if (!told) { told = true; say_(`no connection to ${name}; the tests go on there, the result is fetched later`); }
      await new Promise((ok) => { wake = ok; setTimeout(ok, RETRY); });
      lost += Math.min(Date.now() - since, AWAKE_MS); since = 0;
      if (entry.stopped) return { code: 130, host: name };
      continue;
    }
    if (state === 'unknown') return { gone: true, busy: last?.code === 75, err: last?.err };
    if (told) { told = false; say_(`connected to ${name} again`); }
    lost = 0; since = 0;
    if (state === 'done' && at >= Number(bytes)) {
      if (code === '124') say_('timed out there');
      return { code: Number(code), host: name, t1: Number(end) * 1000 || Date.now() };
    }
    words = ['follow', job, String(at)];
  }
}
async function stopThere(h, job) { // also when it is not reachable now: tried for an hour, then its own limit ends it
  for (let i = 0; i < 360; i++) {
    if ((await ssh(h, ['stop', job], { timeout: 9000 })).code === 0) return;
    await new Promise((r) => setTimeout(r, 2 * RETRY).unref());
  }
}

const asked = new Map(); // for the board, which asks often: a node is asked for the same tools once a minute
export async function lacksNow(h, health, requires) {
  if (!health?.ok || !requires?.length) return [];
  const k = `${hostKey(h)} ${requires.join(' ')}`, was = asked.get(k);
  if (was && Date.now() - was.t < HEALTH_TTL && was.tools === String(health.info?.tools)) return was.missing;
  const missing = await lacks(h, health.info, requires);
  asked.set(k, { t: Date.now(), tools: String(health.info?.tools), missing });
  return missing;
}

async function copyImages(h, cmd) { // podman build -t x: the image lands here too
  const tags = [...cmd.matchAll(/(?:^|\s)(?:-t|--tag)(?:\s+|=)('[^']+'|"[^"]+"|\S+)/g)].map((m) => unquote(m[1]));
  const engine = /(^|\s)docker\s/.test(cmd) ? 'docker' : 'podman';
  for (const t of tags) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(t)) continue;
    say(`copying the image ${t} from ${hostKey(h)}`);
    const r = await pipeInto(engine, ['load'], {}, (stdin) => {
      const g = spawn(SSH, [...sshArgs(h), `image ${t}`], { stdio: ['ignore', 'pipe', 'ignore'] });
      stdin.on('error', () => {}); g.stdout.pipe(stdin);
    });
    if (r.code !== 0) say(`the image ${t} is on ${hostKey(h)} but did not load here (${r.err.split('\n').pop()})`);
  }
}

// ------------------------------------------------------------------------------------------------ the hook
export function hookAnswer(input, cfg = config()) {
  if (input?.tool_name !== 'Bash' || !cfg.on || !cfg.hosts.length) return null;
  const ti = input.tool_input ?? {};
  const p = plan(ti.command, input.cwd || process.cwd(), cfg);
  if (!p.ok) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...ti, command: `${p.prefix}node ${q(SELF)} run -- ${q(p.cmd)}` } } };
}
async function runHook() {
  let s = ''; process.stdin.setEncoding('utf8'); for await (const c of process.stdin) s += c;
  let input; try { input = JSON.parse(s); } catch { return; }
  const a = hookAnswer(input);
  if (a) process.stdout.write(JSON.stringify(a));
}
const isOurHook = (h) => (h.hooks ?? []).some((x) => String(x.command ?? '').includes('offload.mjs'));
export function hookInstalled() { return (readJson(CLAUDE_SETTINGS, {})?.hooks?.PreToolUse ?? []).some(isOurHook); }
export function setOn(on) { // the hook lives in the user settings: every project, every session started from now on
  const s = readSettings(CLAUDE_SETTINGS);
  s.hooks ??= {};
  const kept = withoutHook(s.hooks.PreToolUse, 'offload.mjs');
  if (on) kept.push({ matcher: 'Bash', hooks: [{ type: 'command', command: `node ${JSON.stringify(SELF)} hook`, timeout: 10 }] });
  if (kept.length) s.hooks.PreToolUse = kept; else delete s.hooks.PreToolUse;
  if (!Object.keys(s.hooks).length) delete s.hooks;
  writeJson(CLAUDE_SETTINGS, s);
  const c = config(); c.on = !!on; saveConfig(c);
  return { on: c.on, hook: hookInstalled(), file: CLAUDE_SETTINGS };
}

// ------------------------------------------------------------------------------------------------ build Macs
export function ensureKey() {
  if (!fs.existsSync(F.key)) {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const r = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `openspec-offload@${localName()}`, '-f', F.key]);
    if (r.status !== 0) throw new Error(`ssh-keygen failed: ${r.stderr}`);
  }
  return fs.readFileSync(`${F.key}.pub`, 'utf8').trim();
}
const localName = () => spawnSync('scutil', ['--get', 'LocalHostName']).stdout?.toString().trim() || os.hostname().replace(/\.local$/, '');
export function lanCidr() {
  const ifc = spawnSync('route', ['-n', 'get', 'default']).stdout?.toString().match(/interface:\s*(\S+)/)?.[1];
  const a = (os.networkInterfaces()[ifc] ?? []).find((x) => x.family === 'IPv4' && !x.internal);
  if (!a) return null;
  const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
  return `${ip.map((o, i) => o & m[i]).join('.')}/${m.reduce((n, o) => n + o.toString(2).replace(/0/g, '').length, 0)}`;
}
export function setupScript(out = path.join(os.homedir(), 'Downloads', 'offload-setup.command')) {
  const pub = ensureKey().split(/\s+/).slice(0, 2).join(' ');
  const brew = spawnSync('brew', ['list', '--formula', '-1']).stdout?.toString() ?? '';
  const jdks = brew.split('\n').filter((f) => /^openjdk(@\d+)?$/.test(f)).join(' ') || 'openjdk';
  const imgs = (spawnSync('podman', ['images', '--format', '{{.Repository}}:{{.Tag}}']).stdout?.toString() ?? '').split('\n')
    .filter((x) => x && !x.includes('<none>') && !x.startsWith('localhost/') && /^[\w.\-/:@]+$/.test(x)).slice(0, 30).join(' ');
  const rootful = (spawnSync('podman', ['machine', 'inspect', '--format', '{{.Rootful}}']).stdout?.toString().trim().split('\n')[0]) === 'true' ? 'true' : '';
  const fill = { OSO_PUBKEY: pub, OSO_LAN: lanCidr() ?? '', OSO_JDKS: jdks, OSO_IMAGES: imgs, OSO_ROOTFUL: rootful, OSO_FROM: localName() };
  let s = fs.readFileSync(path.join(HERE, 'offload-remote.sh'), 'utf8');
  for (const [k, v] of Object.entries(fill)) s = s.replace(new RegExp(`^${k}=''$`, 'm'), `${k}=${q(v)}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, s, { mode: 0o755 });
  return { file: out, ...fill };
}

// a folder (and a zip of it) to take to a new build Mac: the filled-in setup script and a README with the steps
// (openspec-build-mac in the given folder, Downloads by default); nothing else there is touched
export function bundle(into = path.join(os.homedir(), 'Downloads')) {
  const name = 'openspec-build-mac', dir = path.basename(path.resolve(into)) === name ? path.resolve(into) : path.join(path.resolve(into), name);
  fs.mkdirSync(dir, { recursive: true });
  const r = setupScript(path.join(dir, 'offload-setup.command'));
  const fp = spawnSync('ssh-keygen', ['-l', '-f', `${F.key}.pub`]).stdout?.toString().split(/\s+/)[1] ?? '?';
  const images = r.OSO_IMAGES ? r.OSO_IMAGES.split(' ') : [];
  const readme = `# Set up a build Mac

This folder turns another Mac in your LAN into a **build Mac** for **${r.OSO_FROM}**: from then on, builds and tests
that sessions on ${r.OSO_FROM} start (\`./mvnw verify\`, \`./gradlew test\`, \`podman build\`, …) run on the build Mac
while it is reachable, and on ${r.OSO_FROM} when it is not. The sources stay on ${r.OSO_FROM}; the build Mac only gets a
copy to build.

Made on ${new Date().toISOString().slice(0, 10)} on ${r.OSO_FROM}. The same folder sets up any number of build Macs.

| File | What it is |
| --- | --- |
| \`offload-setup.command\` | The setup script (self-contained). Filled in: the public key of ${r.OSO_FROM}, the LAN ${r.OSO_LAN || '(detected there)'}, the JDKs (${r.OSO_JDKS}), ${images.length} container image${images.length === 1 ? '' : 's'} to pull once${r.OSO_ROOTFUL ? ', a rootful Podman VM' : ''}. |
| \`README.md\` | This file. |

The key in the script is only the **public** half (fingerprint \`${fp}\`); the private key never leaves ${r.OSO_FROM}.

## Nothing to install beforehand

The build Mac can be **fresh from a factory reset**. The script needs only what macOS itself has (bash, curl, ssh, tar)
and installs everything else: the Command Line Tools and Homebrew, the JDK, Podman and its VM. **No Node.js, no
OpenSpec, no Claude Code** on the build Mac: those stay on ${r.OSO_FROM}. (The \`node … offload.mjs\` commands in this
README are typed on ${r.OSO_FROM}, never on the build Mac.)

After a factory reset, in the Setup Assistant:

- join the **same network** as ${r.OSO_FROM} (Wi-Fi or Ethernet; not a guest network),
- create the **account the builds will run in** (the first account is an administrator, which is what the script
  needs); its short name is the "account" you enter on ${r.OSO_FROM} later,
- an Apple Account, Siri, Screen Time and so on are not needed; FileVault is fine (see "Later" below),
- then install the macOS updates the Mac offers, so the setup does not get interrupted by a restart.

## What the build Mac needs

- Apple silicon, macOS 13 or newer, 16 GB memory or more, 60 GB free disk or more
- the same network as ${r.OSO_FROM} (${r.OSO_LAN || 'the LAN'}), on power and the network while it should build
- an **administrator account** that the builds run in (Homebrew, Podman and the JDKs are installed for it)
- internet for the downloads (Homebrew, JDK, Podman, its VM image, the container images: a few GB)

## 1. Copy this folder to the build Mac

AirDrop, a USB stick or a shared folder; e.g. to \`~/Downloads/openspec-build-mac\` there.

## 2. Run the setup there

Log in with the account the builds should run in, open **Terminal** and run:

\`\`\`sh
bash ~/Downloads/openspec-build-mac/offload-setup.command
\`\`\`

(\`bash …\` works even if macOS refuses to open the file by a double-click because it came from another Mac.)

What it does, in this order, and where it asks you:

1. **Check before**: macOS, chip, memory, disk, administrator, LAN, the tools, the access rules. Nothing is changed yet.
2. **Administrator password** (asked once, by \`sudo\`).
3. **Homebrew**: if it is missing, it asks before it installs it with Homebrew's official installer.
4. **JDKs and Podman** via Homebrew; the **Podman VM** (half the memory, at most 12 GB; all CPUs but two; 100 GB
   disk); the container images (pulling can take a while; one that fails is pulled by the first build that needs it).
5. **SSH access**: it explains and asks once. Yes means: SSH into this Mac only with a key, only for this account, only
   from ${r.OSO_LAN || 'the LAN'}; the key of ${r.OSO_FROM} may run only the build commands (no shell, no forwarding).
   If you reach this Mac over SSH with a password yourself, that stops working.
   If Remote Login cannot be turned on from the script, it opens **System Settings › General › Sharing**: turn on
   **Remote Login** there and press Return in Terminal.
6. **Firewall**: SSH only from the LAN, no new connection from outside the LAN at all (packet filter, re-applied every
   5 minutes), the application firewall and stealth mode on; wake for network access.
7. **Bonjour**: the Mac announces itself as a build Mac, so ${r.OSO_FROM} finds it.
8. **Check after**, with a self-test. At the end: **✓ Ready** and a line **Compare the fingerprint … SHA256:…**.
   Write that fingerprint down (or take a photo of it).

On a fresh Mac the first run takes a while: the Command Line Tools (via Homebrew's installer, several minutes),
Homebrew, the JDK, Podman, the VM image (about 1 GB) and the container images. If macOS asks during the setup whether
\`gvproxy\` or \`podman\` may accept incoming network connections, **Deny** is fine: the builds reach their containers
on the Mac itself, which the firewall does not filter. If the Command Line Tools do not install through Homebrew, run
\`xcode-select --install\`, wait until it is done, and run the setup again.

If something is ✗, fix it and run the same command again: every step skips what is already done.

## 3. Add it on ${r.OSO_FROM}

In the OpenSpec dashboard on ${r.OSO_FROM}: **☰ › Builds on other Macs**, then

1. **Look for Macs in the LAN**: the build Mac shows up as "build Mac" (or type its name, e.g. \`m4.local\`, and **Add…**),
2. **Add**, compare the fingerprint with the one from step 2 (they must be the same), enter the account name if it
   differs, **Trust and add**,
3. tick **builds and tests of every project run on a build Mac**. Sessions started from now on use it (a running
   session: after its restart).

Or in Terminal on ${r.OSO_FROM}: \`node tools/openspec-dashboard/offload.mjs add <name>.local --user <account>\`, then
\`node tools/openspec-dashboard/offload.mjs on\`; \`… offload.mjs doctor\` shows whether it answers.

The icon with the arrow in the dashboard's header then shows where builds run: green = the build Mac is ready, blue = it
is building, **amber = a build runs on ${r.OSO_FROM} as the failover**, grey = no build Mac reachable.

## Later, on the build Mac

- \`bash ~/.openspec-offload/bin/offload-remote.sh check\`: the same check again, changes nothing.
- \`~/.openspec-offload/config\`: \`SLOTS=\` how many builds run at the same time (set from the memory: 1 with 16 GB, 2 with
  24 GB, …). A build that finds all slots busy waits up to 3 minutes, then runs on ${r.OSO_FROM}.
- \`~/.openspec-offload/work/\`: the copies of the projects and their build output (safe to delete; the next build sends
  everything again). \`~/.openspec-offload/log/serve.log\`: every command ${r.OSO_FROM} sent.
- Sleep: a build keeps the Mac awake while it runs. A sleeping Mac usually wakes for the connection (wake for network
  access); if not, builds run on ${r.OSO_FROM} until it is awake again. After a restart with FileVault on, someone has to
  log in once before it is reachable.
- Remove it again: \`bash ~/.openspec-offload/bin/offload-remote.sh uninstall\` removes the key, the SSH and firewall
  rules and the Bonjour entry (Homebrew, Podman, the JDKs and the build folders stay). On ${r.OSO_FROM}: **Remove** next
  to it in the dashboard.

## When it does not work

- **Not found in the LAN**: both Macs in the same network (a guest Wi-Fi or "client isolation" keeps them apart); type
  its name or IP address instead.
- **"not reachable"** in the dashboard: is the build Mac on and awake, Remote Login on (System Settings › General ›
  Sharing), its IP address still in ${r.OSO_LAN || 'the LAN'}? A Mac that moved to another network refuses SSH by design:
  run the setup again there.
- **"Permission denied (publickey)"**: the script was made with another key; make a new bundle on ${r.OSO_FROM}
  (dashboard: **Create the setup bundle…**) and run it again on the build Mac.
- **A build fails only there**: \`check\` on the build Mac (a missing JDK version shows up there); a build that reads
  \`.git\` or files outside the project always runs on ${r.OSO_FROM}.
`;
  fs.writeFileSync(path.join(dir, 'README.md'), readme);
  const zip = `${dir}.zip`;
  fs.rmSync(zip, { force: true });
  const z = spawnSync('ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', dir, zip]);
  return { dir, zip: z.status === 0 ? zip : null, file: r.file, lan: r.OSO_LAN, jdks: r.OSO_JDKS, images: images.length, fingerprint: fp, from: r.OSO_FROM };
}
// ------------------------------------------------------------------------------------------------ nodes: build Macs with the app
// openspec-node.pl runs there while its user wants it, on port 80. It pairs by key, passes SSH on to an sshd of its own, and
// lets this Mac set something up only after a yes at its terminal ("topic"). Not running: builds run here, as always.
const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function pairCode(mine, theirs) { // 100 bits of both keys, the same here and there when nobody sits in between
  const bits = [...createHash('sha256').update(`openspec-pair\0${mine}\0${theirs}`).digest()].map((b) => b.toString(2).padStart(8, '0')).join('');
  return Array.from({ length: 20 }, (_, i) => CODE[parseInt(bits.slice(i * 5, i * 5 + 5), 2)]).join('').match(/.{4}/g).join('-');
}
export function nodeApp(into = path.join(os.homedir(), 'Downloads')) { // what to take to the other Mac; holds no key and nothing of this Mac
  const dir = path.join(path.resolve(into), 'openspec-node');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(HERE, 'openspec-node.pl'), path.join(dir, 'openspec-node.pl'));
  fs.writeFileSync(path.join(dir, 'README.md'), `# OpenSpec node

Makes this Mac an optional build Mac while the app runs. In the (administrator) account that the builds should use:

\`\`\`sh
perl ~/Downloads/openspec-node/openspec-node.pl
\`\`\`

It needs nothing else installed and listens on port 80 (\`--port 8080\` for another one). Then choose **Pair** in the
dashboard on the other Mac, compare the code that both show, and answer here. Ctrl-C ends it.

\`perl openspec-node.pl paired\` lists the pairings, \`forget <id>\` takes one back. Logs: \`~/.openspec-offload/node/log/\`.
`);
  return { dir };
}

// → { code, user, host, done: Promise<{ ok, why }>, cancel() }; the answer comes from the user of the other Mac
export async function askPairing(address, port = 80) {
  for (let i = 0; ; i++) { // a request that was just withdrawn takes the node a moment to clear
    try { return await askOnce(address, port); } catch (e) { if (i >= 4 || !/^Another pairing request/.test(e.message)) throw e; }
    await new Promise((r) => setTimeout(r, 700));
  }
}
function askOnce(address, port) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(address)) throw new Error('Not a host name or IPv4 address.');
  const mine = ensureKey().split(/\s+/)[1];
  return new Promise((resolve, reject) => {
    let got = '', asked = null, finish, connected = false;
    const s = net.connect({ host: address, port, family: 4 });
    const fail = (why) => { clearTimeout(t); s.destroy(); if (asked) finish({ ok: false, why }); else reject(new Error(why)); };
    let t = setTimeout(() => fail(`${address} did not answer on port ${port}. Does openspec-node.pl run there?`), 10e3);
    s.setEncoding('utf8');
    s.on('connect', () => { connected = true; s.write(`OPENSPEC-PAIR 1 ${mine} ${b64(localName())}\n`); });
    s.on('data', (d) => {
      got += d;
      if (got.length > 4000) return fail('The answer was not understood.');
      for (let i; (i = got.indexOf('\n')) >= 0;) {
        const line = got.slice(0, i); got = got.slice(i + 1);
        const w = line.match(/^WAIT ([A-Za-z0-9+/]{60,80}={0,2}) ([a-z_][a-z0-9_.-]{0,60}) ([A-Za-z0-9._-]{1,80})$/i);
        if (w && !asked) {
          clearTimeout(t); t = setTimeout(() => fail('Nobody answered there.'), 310e3);
          asked = { address, port, key: w[1], user: w[2], host: w[3], code: pairCode(mine, w[1]), done: new Promise((r) => { finish = r; }), cancel: () => fail('cancelled') };
          resolve(asked);
        } else if (line === 'OK' && asked) { clearTimeout(t); s.destroy(); finish({ ok: true }); } else fail(line.startsWith('NO ') ? line.slice(3, 200) : 'The answer was not understood.');
      }
    });
    s.on('error', (e) => fail(connected ? e.message : `${address} is not reachable on port ${port} (${e.code ?? e.message}). Does openspec-node.pl run there?`));
    s.on('close', () => fail(asked ? 'The connection ended before there was an answer.' : 'The other side closed the connection.'));
  });
}
export async function addPaired(p, name) { // after both said yes and the codes were compared
  const h = { name: name || p.host, address: p.address, user: p.user, port: p.port, node: true };
  trust(p.address, p.port, [`x ssh-ed25519 ${p.key}`]);
  const c = config(); c.hosts = [...c.hosts.filter((x) => hostKey(x) !== hostKey(h)), h]; saveConfig(c);
  return { host: h, ping: await ping(h) };
}

const nodeNamed = (name) => { const h = config().hosts.find((x) => hostKey(x) === name && x.node); if (!h) throw new Error(`No paired Mac ${name}.`); return h; };
function nodeSsh(h, words, { input = null, onData = () => {}, limit } = {}) { // stdin stays open: its end tells the node that this side is gone
  return new Promise((resolve) => {
    const p = spawn(SSH, [...sshArgs(h), words.join(' ')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    const t = limit ? setTimeout(() => p.kill(), limit) : null;
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', onData); p.stderr.on('data', (d) => { err += d; });
    p.stdin.on('error', () => {});
    p.on('error', (e) => { err += e.message; });
    p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? 255, err: err.trim() }); });
    if (typeof input === 'string') p.stdin.write(input);
    else if (input) input.on('error', (e) => { err += e.message; p.kill(); }).pipe(p.stdin, { end: false });
  });
}
const nodeError = (h, r) => new Error(r.code === 255 ? `${hostKey(h)} is not reachable (${r.err.split('\n').pop() || 'connection lost'}). Does openspec-node.pl run there?` : `${hostKey(h)}: ${r.err.split('\n').pop() || `exit ${r.code}`}`);
export async function topicOpen(name, title, details) { // waits for the yes at the node
  const h = nodeNamed(name), id = randomBytes(8).toString('hex');
  if (!title?.trim() || !details?.trim()) throw new Error('A topic needs a title and what it does.');
  const r = await nodeSsh(h, ['topic-open', id, b64(title.trim()), b64(details)], { limit: 31 * 60e3 });
  if (r.code !== 0) throw nodeError(h, r);
  return id;
}
export async function topicPut(name, id, file, as = path.basename(file)) {
  const h = nodeNamed(name);
  const r = await nodeSsh(h, ['topic-put', id, b64(as), String(fs.statSync(file).size)], { input: fs.createReadStream(file) });
  if (r.code !== 0) throw nodeError(h, r);
}
export async function topicRun(name, id, script, onData) { // → its exit code; the files that were sent are in its folder
  const h = nodeNamed(name), text = script.endsWith('\n') ? script : `${script}\n`;
  const r = await nodeSsh(h, ['topic-run', id, String(Buffer.byteLength(text))], { input: text, onData });
  if (r.code === 255 || (r.err && (r.code === 2 || r.code === 3))) throw nodeError(h, r); // the node's own words; what the commands say comes on stdout
  return r.code;
}
export async function topicClose(name, id) { await nodeSsh(nodeNamed(name), ['topic-close', id], { limit: 15e3 }); }
export async function topic(name, { title, script, details = script, files = [], onData = () => {}, onState = () => {} }) {
  for (const f of files) if (!/^[A-Za-z0-9_][A-Za-z0-9._+-]{0,120}$/.test(path.basename(f)) || !fs.statSync(f).isFile()) throw new Error(`${f}: only plain files whose names have no spaces or special characters.`);
  onState('asked');
  const what = files.length ? `${details}\n\nFiles it sends: ${files.map((f) => `${path.basename(f)} (${fs.statSync(f).size} bytes)`).join(', ')}` : details;
  const id = await topicOpen(name, title, what);
  onState('running');
  try { for (const f of files) await topicPut(name, id, f); return await topicRun(name, id, script, onData); } finally { await topicClose(name, id); }
}
export async function setupNode(name, { onData, onState } = {}) {
  nodeNamed(name);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-node-'));
  try {
    const s = setupScript(path.join(dir, 'offload-setup.sh'));
    const images = s.OSO_IMAGES ? s.OSO_IMAGES.split(' ') : [];
    const code = await topic(name, { title: 'Set up as a build Mac', files: [s.file], script: 'bash ./offload-setup.sh setup-node', onData, onState, details: [
      'Installs what is missing and skips what is there:',
      '- Homebrew (its official installer; needs the administrator password)', `- with Homebrew: ${s.OSO_JDKS}, podman`,
      `- the Podman VM (half the memory, at most 12 GB; 100 GB disk at most)${s.OSO_ROOTFUL ? ', rootful' : ''}`,
      ...(images.length ? [`- ${images.length} container image(s): ${images.join(', ')}`] : []),
      '- the offload commands in ~/.openspec-offload', 'SSH, Remote Login and the firewall stay as they are.'].join('\n') });
    return { code, ping: await ping(nodeNamed(name)) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export async function probe(address, port = 22) { // the build Mac's host key, to compare with what its setup printed
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(address)) throw new Error('Not a host name or IPv4 address.');
  const r = spawnSync(KEYSCAN, ['-4', '-T', '5', '-t', 'ed25519', '-p', String(port), address], { timeout: 12000 });
  const lines = (r.stdout?.toString() ?? '').split('\n').filter((l) => l && !l.startsWith('#'));
  if (!lines.length) throw new Error(`${address} did not answer on port ${port} (is Remote Login on, and is this Mac in its LAN?)`);
  const fp = spawnSync('ssh-keygen', ['-l', '-f', '-'], { input: lines[0] + '\n' }).stdout?.toString().split(/\s+/)[1];
  return { address, port, fingerprint: fp, lines };
}
function trust(address, port, lines) { // the host key of a build Mac, instead of an earlier one
  const at = port === 22 ? address : `[${address}]:${port}`;
  const known = (fs.existsSync(F.known) ? fs.readFileSync(F.known, 'utf8') : '').split('\n').filter((l) => l && !l.startsWith(`${at} `));
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(F.known, [...known, ...lines.map((l) => l.replace(/^\S+/, at))].join('\n') + '\n', { mode: 0o600 });
}
export async function addHost({ address, user = os.userInfo().username, name, port = 22, fingerprint }) {
  const pr = await probe(address, port);
  if (fingerprint && fingerprint !== pr.fingerprint) throw new Error(`The key of ${address} changed (${pr.fingerprint}); not added.`);
  if (!/^[a-z_][a-z0-9_.-]*$/i.test(user)) throw new Error('Not a user name.');
  ensureKey();
  trust(address, port, pr.lines);
  const h = { name: name || address.replace(/\.local$/, ''), address, user, port };
  const c = config(); c.hosts = [...c.hosts.filter((x) => hostKey(x) !== hostKey(h)), h]; saveConfig(c);
  const r = await ping(h);
  return { host: h, fingerprint: pr.fingerprint, ping: r };
}
export function removeHost(name) {
  const c = config(); const h = c.hosts.find((x) => hostKey(x) === name);
  if (!h) throw new Error(`No build Mac ${name}.`);
  c.hosts = c.hosts.filter((x) => x !== h); saveConfig(c);
  const health = readJson(F.health, {}); delete health[name]; writeJson(F.health, health);
  return { removed: name };
}

// Bonjour: build Macs announce _openspec-offload._tcp; other Macs with Remote Login on show up as _ssh._tcp
export const browse = (type, ms) => new Promise((resolve) => {
  const p = spawn('dns-sd', ['-B', type, 'local.'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = ''; p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => { out += d; });
  p.on('error', () => resolve([]));
  setTimeout(() => { p.kill(); const seen = new Map();
    for (const l of out.split('\n')) { const m = l.match(/\s(Add|Rmv)\s+\d+\s+\d+\s+\S+\s+\S+\s+(.+)$/); if (m) { if (m[1] === 'Add') seen.set(m[2].trim(), true); else seen.delete(m[2].trim()); } }
    resolve([...seen.keys()]); }, ms);
});
export const resolveSvc = (name, type, ms = 1500) => new Promise((resolve) => {
  const p = spawn('dns-sd', ['-L', name, type, 'local.'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = ''; p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => { out += d; });
  p.on('error', () => resolve(null));
  setTimeout(() => { p.kill(); const m = out.match(/can be reached at (\S+?)\.?:(\d+)/); const txt = Object.fromEntries([...out.matchAll(/\b(user|v|rpMd|pair)=([^\s"]+)/g)].map((x) => [x[1], x[2]]));
    resolve(m ? { host: m[1].replace(/\.$/, ''), port: Number(m[2]), ...txt } : null); }, ms);
});
export async function discover() {
  const me = localName().toLowerCase();
  // every Apple device announces _companion-link._tcp (its model in rpMd): the Macs among them are listed even without Remote Login
  const [build, sshs, macs] = await Promise.all([browse('_openspec-offload._tcp', 2500), browse('_ssh._tcp', 2500), browse('_companion-link._tcp', 2500)]);
  const res = await Promise.all(build.map(async (n) => ({ name: n, kind: 'build', ...(await resolveSvc(n, '_openspec-offload._tcp')) })));
  const other = await Promise.all(sshs.filter((n) => !build.includes(n)).map(async (n) => ({ name: n, kind: 'ssh', ...(await resolveSvc(n, '_ssh._tcp')) })));
  const seen = new Set([...build, ...sshs].map((n) => n.toLowerCase()));
  const rest = (await Promise.all(macs.filter((n) => !seen.has(n.toLowerCase())).map(async (n) => ({ name: n, kind: 'mac', ...(await resolveSvc(n, '_companion-link._tcp')) }))))
    .filter((x) => !x.rpMd || /mac/i.test(x.rpMd));
  const named = new Set([...res, ...other].map((x) => x.host?.toLowerCase()));
  return [...res, ...other, ...rest.filter((x) => !named.has(x.host?.toLowerCase()))].filter((x) => x.host && x.host.toLowerCase().replace(/\.local$/, '') !== me);
}

// ------------------------------------------------------------------------------------------------ status (dashboard, CLI)
export function recentJobs(n = 20) {
  try { const lines = fs.readFileSync(F.jobs, 'utf8').trim().split('\n'); return lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse(); } catch { return []; }
}
export function runningJobs() {
  let names = []; try { names = fs.readdirSync(F.running).filter((n) => n.endsWith('.json')); } catch { return []; } // not one that is being written
  return names.map((n) => { const j = readJson(path.join(F.running, n)); if (j && alive(j.pid)) return j; try { fs.unlinkSync(path.join(F.running, n)); } catch { /* gone */ } return null; }).filter(Boolean);
}
let refreshing = null;
export async function view({ fresh = false, wait = false } = {}) {
  const cfg = config();
  const stale = cfg.hosts.filter((h) => fresh || !(Date.now() - (readJson(F.health, {})[hostKey(h)]?.t ?? 0) < HEALTH_TTL));
  if (stale.length && !refreshing) refreshing = Promise.all(stale.map((h) => ping(h))).finally(() => { refreshing = null; });
  if (wait && refreshing) await refreshing;
  const health = readJson(F.health, {});
  const hosts = cfg.hosts.map((h) => ({ ...h, health: health[hostKey(h)] ?? null }));
  const running = runningJobs(), recent = recentJobs(20);
  const last = recent.find((j) => j.mode !== 'local');
  const up = hosts.filter((h) => h.health?.ok);
  const state = !cfg.hosts.length ? 'none' : !cfg.on ? 'off'
    : running.some((j) => j.mode === 'failover') || (last?.mode === 'failover' && Date.now() - last.t1 < 30 * 60e3) ? 'failover'
    : !up.length && hosts.some((h) => h.health) ? 'offline' : running.some((j) => j.mode === 'remote') ? 'busy' : 'ok';
  return { state, on: cfg.on, hook: hookInstalled(), key: fs.existsSync(F.key), hosts, running, recent, lan: lanCidr(), checking: !!refreshing };
}

// ------------------------------------------------------------------------------------------------ CLI
async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
  switch (cmd) {
    case 'hook': return runHook().catch(() => {}); // a hook must never break a session
    case 'run': { const i = rest.indexOf('--'); process.exitCode = await run((i >= 0 ? rest.slice(i + 1) : rest).join(' ')); return; }
    case 'on': case 'off': { const r = setOn(cmd === 'on'); console.log(`Offloading is ${r.on ? 'on' : 'off'} (hook ${r.hook ? 'in' : 'not in'} ${r.file}). Sessions started from now on pick it up.`); return; }
    case 'key': console.log(ensureKey()); return;
    case 'bundle': { const r = bundle(rest[0]); console.log(`Wrote ${r.dir}/ (offload-setup.command, README.md)${r.zip ? ` and ${r.zip}` : ''}\nTake it to the build Mac and follow README.md (LAN ${r.lan || '?'} · JDKs ${r.jdks} · ${r.images} image(s) · key ${r.fingerprint})`); return; }
    case 'setup-script': { const r = setupScript(rest[0]); console.log(`Wrote ${r.file}\nCopy it to the build Mac and run there in Terminal:  bash ${path.basename(r.file)} setup\n(LAN ${r.OSO_LAN || '?'} · JDKs ${r.OSO_JDKS} · ${r.OSO_IMAGES ? r.OSO_IMAGES.split(' ').length : 0} image(s) to pull)`); return; }
    case 'add': {
      const address = rest.find((x) => !x.startsWith('--') && ![flag('user'), flag('name'), flag('port')].includes(x));
      if (!address) throw new Error('add <host> [--user u] [--name n] [--port p] [--yes]');
      const pr = await probe(address, Number(flag('port') ?? 22));
      console.log(`${address}: host key ${pr.fingerprint}`);
      if (!rest.includes('--yes')) {
        process.stdout.write('Is this the fingerprint the setup script printed on that Mac? [y/N] ');
        const a = await new Promise((r) => process.stdin.once('data', (d) => r(String(d).trim())));
        if (!/^[yj]/i.test(a)) { console.log('Not added.'); process.exit(1); }
      }
      const r = await addHost({ address, user: flag('user'), name: flag('name'), port: Number(flag('port') ?? 22), fingerprint: pr.fingerprint });
      console.log(r.ping.ok ? `Added ${r.host.name}: ${r.ping.info.cpus} CPUs, ${r.ping.info.memGB} GB, ${r.ping.info.slots} build(s) at a time, JDK ${r.ping.info.java.join(', ')}, Podman ${r.ping.info.podman} (${r.ping.ms} ms)` : `Added ${r.host.name}, but it does not answer yet: ${r.ping.err}`);
      if (!config().on) console.log('Turn offloading on with: node offload.mjs on');
      process.exit(0);
    }
    case 'has': { // which of these tools a build Mac has
      const h = config().hosts.find((x) => hostKey(x) === rest[0]), tools = rest.slice(1).join(' ').split(/[\s,]+/).filter(Boolean);
      if (!h || !tools.length) throw new Error("has <name> '<tools>'");
      const r = await ssh(h, ['has', b64(tools.join(' '))]);
      if (r.code !== 0) throw nodeError(h, r);
      const there = r.out.split(/\s+/).filter(Boolean);
      console.log(`there: ${there.join(' ') || '-'}\nmissing: ${tools.filter((t) => !there.includes(t)).join(' ') || '-'}`);
      return;
    }
    case 'node-app': console.log(`Wrote ${nodeApp(rest[0]).dir}/\nTake it to the other Mac and run there: perl openspec-node.pl`); return;
    case 'pair': {
      const address = rest.find((x, i) => !x.startsWith('--') && !String(rest[i - 1] ?? '').startsWith('--'));
      if (!address) throw new Error('pair <host> [--port 80] [--name n]');
      const p = await askPairing(address, Number(flag('port') ?? 80));
      console.log(`${p.host} (account ${p.user}) shows a code. It has to be this one:\n\n  ${p.code}\n\nWaiting for the answer there…`);
      const a = await p.done;
      if (!a.ok) throw new Error(a.why);
      process.stdout.write('Accepted there. Did that Mac show the same code? [y/N] ');
      if (!/^[yj]/i.test(await new Promise((r) => process.stdin.once('data', (d) => r(String(d).trim()))))) { console.log(`Not added. Take the pairing back there too: perl openspec-node.pl paired, then forget <id>`); process.exit(1); }
      const r = await addPaired(p, flag('name'));
      console.log(`Paired with ${r.host.name}. ${r.ping.ok ? 'It is ready.' : `Next: node offload.mjs setup ${r.host.name}`}`);
      process.exit(0);
    }
    case 'setup': case 'topic': case 'topic-open': case 'topic-put': case 'topic-run': case 'topic-close': {
      const i = rest.indexOf('--'), args = i >= 0 ? rest.slice(0, i) : rest, script = i >= 0 ? rest.slice(i + 1).join(' ') : '';
      const files = args.flatMap((x, n) => (args[n - 1] === '--file' ? [x] : [])), [name, a, b] = args.filter((x, n) => x !== '--file' && args[n - 1] !== '--file');
      const onData = (d) => process.stdout.write(d), onState = (s) => { if (s === 'asked') say(`waiting for the yes at ${name}…`); };
      if (/^topic/.test(cmd) && /run|^topic$/.test(cmd) && !script.trim()) throw new Error("no commands: … -- '<commands>'");
      if (cmd === 'setup') { const r = await setupNode(name, { onData, onState }); say(r.ping.ok ? `${name} is ready` : `${name}: ${r.ping.err}`); process.exitCode = r.code || (r.ping.ok ? 0 : 1); }
      else if (cmd === 'topic') process.exitCode = await topic(name, { title: a, script, files, onData, onState });
      else if (cmd === 'topic-open') { onState('asked'); console.log(await topicOpen(name, a, b)); }
      else if (cmd === 'topic-put') await topicPut(name, a, b);
      else if (cmd === 'topic-run') process.exitCode = await topicRun(name, a, script, onData);
      else await topicClose(name, a);
      return;
    }
    case 'remove': console.log(removeHost(rest[0]).removed, 'removed'); return;
    case 'discover': for (const d of await discover()) console.log(`${d.kind === 'build' ? 'build Mac' : 'SSH     '}  ${d.name}  ${d.host}${d.user ? `  user=${d.user}` : ''}`); return;
    case 'status': console.log(JSON.stringify(await view({ fresh: true, wait: true }), null, 2)); return;
    case 'doctor': {
      const v = await view({ fresh: true, wait: true }); const jm = javaMajor();
      console.log(`offloading ${v.on ? 'on' : 'off'} · hook ${v.hook ? 'installed' : 'not installed'} · key ${v.key ? 'there' : 'missing'} · LAN ${v.lan} · JDK here ${jm ?? '?'}`);
      for (const h of v.hosts) {
        const x = h.health;
        console.log(x?.ok ? `✓ ${hostKey(h)} (${h.user}@${h.address}) ${x.ms} ms · ${x.info.cpus} CPUs · ${x.info.memGB} GB · load ${x.info.load} · ${x.info.running}/${x.info.slots} builds · Podman ${x.info.podman} · JDK ${x.info.java.join(', ')}${jm && !x.info.java.includes(Number(jm)) ? `  ✗ no JDK ${jm} there` : ''}`
          : `✗ ${hostKey(h)} (${h.user}@${h.address}): ${x?.err ?? 'not checked'}`);
      }
      if (!v.hosts.length) console.log('No build Mac yet: node offload.mjs setup-script, then add <host>.');
      return;
    }
    default: console.log(fs.readFileSync(SELF, 'utf8').split('\n').slice(2, 26).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exitCode = cmd ? 1 : 0;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`offload: ${e.message}`); process.exit(1); });
}
