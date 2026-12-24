// soundcard.js — a Sound Blaster 16, an OPL3, an MPU-401 with General MIDI and the PC speaker, on the
// virtual PC of src/env/pcirq.js.
//
// The devices are MIRAGE's, vendored verbatim (tools/vendor-mirage.mjs), where they are held to
// Nuked-OPL3, DOSBox-X and QEMU. They ask a machine for its ports, memory, clock and interrupts; this file
// is that machine.
//
// TIME. A cycle of the machine they see is one virtual nanosecond: pitBase is chosen so that their
// 18.2065 * pitBase cycles a second is 1e9. They take it for their headless clock, in the page too.
// Drivers detect a card in counted loops of port reads, which take time on an ISA bus and none here: each
// access to one of these ports is charged a microsecond.
//
// INTERRUPTS are latched by the 8259 and delivered at a safepoint, never inside the port write that
// raised them.
import { installDMA } from '../vendor/mirage/dma.js';
import { installSB } from '../vendor/mirage/sb.js';
import { installOPL } from '../vendor/mirage/opl.js';
import { installMidi, installMPU401 } from '../vendor/mirage/midi.js';
import { installAudio } from '../vendor/mirage/audio.js';

const BUS_US = 1;

export function installSoundCard(M) {
  const pc = M.pc, ports = M.machine;
  if (!pc) throw new Error("the sound card needs the pcirq environment, installed before it, in the target's env list");
  const machine = {
    mem: { get u8() { return M.mod.u8; }, mask: -1 },
    cpu: { get cycles() { return pc.now(); } },
    pitBase: 1e9 / 18.2065,
    ppi: pc.ppi,
    raiseIRQ: pc.raise,
    armDevice: (at) => pc.deadline(at, () => machine.sbPoll()),
    onPortRead: (port, fn) => ports.onPortRead(port, (p, size) => { pc.charge(BUS_US); return fn(p, size); }),
    onPortWrite: (port, fn) => ports.onPortWrite(port, (p, size, v) => { pc.charge(BUS_US); fn(p, size, v); }),
  };
  // The DMA controller before the card that hooks its reads.
  installDMA(machine);
  installSB(machine);
  installOPL(machine);
  installMidi(machine);
  installMPU401(machine);
  installAudio(machine);
  pc.onSpeaker = () => machine.onSpeaker();
  /** The stereo samples, as floats, of the virtual time since the last call. Call it at least every 250 ms. */
  const pull = (rate) => { machine.sbPoll(); return machine.audio.pull(rate); };
  return (M.soundcard = { machine, pull });
}
