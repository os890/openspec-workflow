// The load of this computer for the small indicators in the header: CPU, memory and network, the last 2 minutes.
// Sampled every 2 s, only while a page asks for it (and for a while after, so a reload finds its history).
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';

export const STEP = 2000, SPAN = 120e3;
const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 1500 }, (e, out) => resolve(e ? '' : String(out))));
const file = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// macOS, as Activity Monitor counts "Memory used": apps, wired and compressed; not the file cache → bytes, or null
export function macMemory(vmStat) {
  const page = Number(vmStat.match(/page size of (\d+)/)?.[1]), n = (k) => Number(vmStat.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] ?? NaN);
  const used = (n('Anonymous pages') - n('Pages purgeable') + n('Pages wired down') + n('Pages occupied by compressor')) * page;
  return Number.isFinite(used) ? used : null;
}
export function linuxMemory(meminfo) {
  const n = (k) => Number(meminfo.match(new RegExp(`^${k}:\\s+(\\d+) kB`, 'm'))?.[1] ?? NaN) * 1024, used = n('MemTotal') - n('MemAvailable');
  return Number.isFinite(used) ? used : null;
}
// the bytes of the real network interfaces so far: no loopback, and no VPN or VM ones, whose traffic passes through these too
export function macNetwork(netstat) { // one "<Link#n>" row each; without an address the columns move, so from the end
  let rx = 0, tx = 0, any = false;
  for (const l of netstat.split('\n')) {
    if (!/^en\d+\*?\s/.test(l) || !l.includes('<Link#')) continue;
    const c = l.trim().split(/\s+/); rx += Number(c.at(-5)) || 0; tx += Number(c.at(-2)) || 0; any = true;
  }
  return any ? { rx, tx } : null;
}
export function linuxNetwork(dev) {
  let rx = 0, tx = 0, any = false;
  for (const l of dev.split('\n')) {
    const m = l.match(/^\s*((?:en|eth|wl|ww)[^:]*):\s*(.*)$/); if (!m) continue;
    const c = m[2].trim().split(/\s+/); rx += Number(c[0]) || 0; tx += Number(c[8]) || 0; any = true;
  }
  return any ? { rx, tx } : null;
}
const cpuTimes = () => os.cpus().reduce((a, { times: t }) => { const all = t.user + t.nice + t.sys + t.idle + t.irq; return { busy: a.busy + all - t.idle, all: a.all + all }; }, { busy: 0, all: 0 });
async function read() {
  const mac = process.platform === 'darwin', linux = process.platform === 'linux';
  const [vm, net] = mac ? await Promise.all([run('vm_stat', []), run('netstat', ['-ibn'])]) : [];
  return { t: Date.now(), cpu: cpuTimes(), mem: (mac ? macMemory(vm) : linux ? linuxMemory(file('/proc/meminfo')) : null) ?? os.totalmem() - os.freemem(),
    net: mac ? macNetwork(net) : linux ? linuxNetwork(file('/proc/net/dev')) : null };
}
// two readings → one sample: cpu in %, memory in bytes, network in bytes per second (null when it is not known)
export function sampleOf(a, b) {
  const all = b.cpu.all - a.cpu.all, s = (b.t - a.t) / 1000, rate = (k) => (a.net && b.net && s > 0 && b.net[k] >= a.net[k] ? Math.round((b.net[k] - a.net[k]) / s) : null);
  return { t: b.t, cpu: all > 0 ? Math.round(Math.min(1, Math.max(0, (b.cpu.busy - a.cpu.busy) / all)) * 100) : null, mem: b.mem, rx: rate('rx'), tx: rate('tx') };
}
export function create({ step = STEP, span = SPAN, idle = 180e3 } = {}) {
  let samples = [], last = null, timer = null, asked = 0, busy = false;
  const tick = async () => {
    if (busy) return;
    if (Date.now() - asked > idle) { clearInterval(timer); timer = last = null; return; }
    busy = true;
    try { const now = await read(); if (last) samples.push(sampleOf(last, now)); last = now; samples = samples.filter((x) => x.t > now.t - span); }
    finally { busy = false; }
  };
  return {
    view() {
      asked = Date.now();
      if (!timer) { timer = setInterval(tick, step); timer.unref(); tick(); }
      return { now: asked, span, memTotal: os.totalmem(), cores: os.cpus().length, samples: samples.filter((x) => x.t > asked - span) };
    },
    stop() { clearInterval(timer); timer = null; },
  };
}
