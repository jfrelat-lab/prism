// sound-log.mjs — what a DOS program tells its sound hardware, taken from its port writes: the OPL2's registers, the
// speaker's counter and gate, and the bytes it gives the Sound Blaster to play. The same recorder listens to
// PRISM's program and to the shipped binary run by MIRAGE (gate-borland-sound.mjs), so the two logs compare.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** `now()` in seconds; `u8()` the machine's memory. Give `write` every port write. */
export function soundLog(now, u8) {
  const opl = [], speaker = [], samples = [];
  let reg = 0, lo = -1, count = 0, gate = 0, flip = false, page = 0, cmd = -1, args = [], rate = 1, ends = -1;
  const addr = [0, 0];
  const spk = () => { const v = gate === 3 ? count : 0; if (v !== (speaker.at(-1)?.[1] ?? 0)) speaker.push([now(), v]); };
  const write = (port, v) => {
    v &= 0xff;
    switch (port) {
      case 0x388: reg = v; break;
      case 0x389: opl.push([now(), reg, v]); break;
      case 0x42: if (lo < 0) lo = v; else { count = (v << 8) | lo; lo = -1; spk(); } break;
      case 0x43: if (v >> 6 === 2) lo = -1; break;
      case 0x61: gate = v & 3; spk(); break;
      case 0x0c: flip = false; break;
      case 0x02: addr[flip ? 1 : 0] = v; flip = !flip; break;
      case 0x03: flip = !flip; break;
      case 0x83: page = v; break;
      case 0x22c:
        if (cmd < 0) { if (v === 0x14 || v === 0x40) { cmd = v; args = []; } break; }
        args.push(v);
        if (cmd === 0x40) { cmd = -1; rate = 1e6 / (256 - v); }
        else if (args.length === 2) {
          const at = (page << 16) | (addr[1] << 8) | addr[0], n = ((args[1] << 8) | args[0]) + 1;
          // A sample comes in pieces, cut where a page of memory ends; the next piece follows as the last one runs out.
          if (!(now() >= ends - 0.002 && now() < ends + 0.02)) samples.push([]);
          ends = now() + n / rate;
          for (const b of u8().subarray(at, at + n)) samples.at(-1).push(b);
          cmd = -1;
        }
        break;
      default:
    }
  };
  return { opl, speaker, samples, write };
}

/** The shipped binary under MIRAGE: its log after `seconds` of its machine's time. `keys`: [ms, scancode]. */
export async function exeSoundLog({ mirage, dir, files, exe, args = '', keys = [], seconds, adlib = true }) {
  const from = (f) => import(pathToFileURL(join(mirage, f)));
  const { makeMachine } = await from('tools/harness.mjs'), { VFS } = await from('src/vfs.js'), { installAudio, clock } = await from('src/audio.js');
  const vfs = new VFS();
  for (const f of files) vfs.addFile(`\\${f.toUpperCase()}`, new Uint8Array(readFileSync(join(dir, f))));
  vfs.chdir('\\');
  const { mc, dos } = makeMachine({ vfs }), audio = installAudio(mc);
  const log = soundLog(() => clock(mc), () => mc.mem.u8);
  for (const port of [0x388, 0x389, 0x42, 0x43, 0x61, 0x0c, 0x02, 0x03, 0x83, 0x22c]) {
    const old = mc.portWrite[port];
    mc.portWrite[port] = (p, s, v) => { log.write(port, v); return old?.(p, s, v); };
  }
  // The programs wait 80 us for the chip's timer in 100 reads of its status, a microsecond each on an ISA bus.
  const status = mc.portRead[0x388];
  mc.portRead[0x388] = (p, s) => { mc.cpu.cycles += 2; return adlib ? status(p, s) : 0xff; };
  dos.load(vfs.readFile(`\\${exe}`), args, `C:\\${exe}`);
  const script = [...keys];
  while (clock(mc) < seconds) {
    while (script.length && clock(mc) * 1000 >= script[0][0]) {
      const [, scan] = script.shift();
      mc.pushScancodes([scan]);
      // A launcher's menu reads the BIOS's buffer, which this machine keeps apart: its digits and Enter.
      if (scan < 0x80) mc.keyQueue.push({ scan, ascii: scan === 28 ? 13 : scan >= 2 && scan <= 10 ? 47 + scan : 0 });
    }
    mc.pumpKeyboard(); mc.runSlice(2000); audio.pull(44100);
  }
  return log;
}
