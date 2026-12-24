// dos-display.js — a DOS program's screen, keyboard and pace on webhost.js's control block.
//
// Shared by the page's worker (web/worker.js, platforms 'planar' and 'borland16') and by a process given a display
// (src/hle.js), as sdl12-display.js is for SDL 1.2. The program is its own driver: it writes the VGA's or the EGA's
// registers, hooks the keyboard interrupt and polls the retrace. So what is published is made here: a finished
// picture of one byte a pixel and its palette, whatever planes, start address or panning it came from.
//
// `views` is controlViews(control); keyboard, reader, pace and park are webhost.js's.
import { SLOT, audioRing } from './webhost.js';
import { egaRgb } from './ega.js';

/** A PC's monitor, whatever the mode's pixels. */
const MONITOR = (4 << 16) | 3;
/** A text screen as pixels, 80x25 cells of 8x16: the bytes attachEgaDisplay wants after the program's image. */
export const TEXT_FRAME = 640 * 400;

/**
 * UNCHAINED PLANAR VGA -- mode X (src/env/vgaplanar.js). Jump 'n Bump. `host` is go32's, which delivers the keyboard
 * interrupt to the program's own handler.
 */
export function attachPlanarDisplay(prog, { views, keyboard, reader, pace, host: dosHost = null, log = () => {} }) {
  const { ctrl } = views;
  /*
   * The de-interleaved frame. Allocated on the first flip rather than up front, because the
   * geometry is read from the registers the PROGRAM wrote -- width from the Offset register,
   * height from Vertical Display End and the character height -- and none of them are set until
   * it has chosen its mode.
   */
  const view = { addr: 0, w: 0, h: 0 };
  const heldBack = [];                 // releases deferred one frame; see the drain below
  const vga = prog.M.vga;
  if (!vga) {
    throw new Error("a planar display needs the vgaplanar environment — it is the device that makes " +
      'the 0xA0000 window four planes. Name it in the target\'s env list.');
  }
  const u8 = prog.M.u8;
  const composeFrame = () => {
    const g = vga.geometry();
    if (!g.width || !g.height) return;
    if (g.width !== view.w || g.height !== view.h) {
      if (view.addr) prog.M.rt.free(view.addr);
      view.addr = prog.M.rt.malloc(g.width * g.height);
      view.w = g.width; view.h = g.height;
      Atomics.store(ctrl, SLOT.WIDTH, g.width);
      Atomics.store(ctrl, SLOT.HEIGHT, g.height);
      Atomics.store(ctrl, SLOT.PIXELS, view.addr);
      Atomics.store(ctrl, SLOT.PIXFMT, 0);
      Atomics.store(ctrl, SLOT.ASPECT, MONITOR);
      Atomics.store(ctrl, SLOT.TEXTMODE, 0);
      log(`planar display ${g.width}x${g.height}, ${g.rowBytes} bytes a row per plane`);
    }
    const start = vga.start, rb = g.rowBytes, planes = vga.planes;
    for (let y = 0; y < view.h; y++) {
      const row = view.addr + y * view.w, src = start + y * rb;
      for (let x = 0; x < view.w; x++) {
        u8[row + x] = u8[planes + ((x & 3) << 16) + src + (x >> 2)];
      }
    }
  };

  /*
   * THE KEYBOARD IS AN INTERRUPT, so it must not depend on the program drawing.
   *
   * An EXTENDED key is sent as the two bytes the hardware sends, 0xE0 then the code, each its own
   * interrupt -- the guest's handler reads one byte per interrupt and carries `extended` in a
   * static between them. Without the prefix the arrows land in keyb[0x48] and the game reads
   * keyb[0xc8], so player one could never jump.
   *
   * A RELEASE THAT ARRIVES IN THE SAME DRAIN AS ITS PRESS IS HELD BACK. The drain runs between two
   * of the guest's own instructions, so delivering both leaves no moment at which the program can
   * look and find the key down -- a quick tap is simply lost. Measured on this page: tapping
   * Escape did nothing, holding it 400 ms quit the game as its menu says it should.
   */
  const drainKeys = () => {
    if (!dosHost || !prog.M.kbd) return;
    const send = (e) => {
      if (e.extended) { prog.M.kbd.push(0xe0); dosHost.deliver(0x09); }
      prog.M.kbd.push(e.down ? e.scan : (e.scan | 0x80));
      dosHost.deliver(0x09);
    };
    for (const e of heldBack) send(e);
    heldBack.length = 0;
    const pressedNow = new Set();
    for (let e = keyboard.nextEvent(); e; e = keyboard.nextEvent()) {
      if (!e.down && pressedNow.has(e.scan)) { heldBack.push(e); continue; }
      if (e.down) pressedNow.add(e.scan);
      send(e);
    }
  };

  vga.onFrame = () => {
    composeFrame();
    Atomics.add(ctrl, SLOT.FRAME, 1);
    drainKeys();
    reader.endFrame();
    pace();
  };

  /*
   * ...AND THE SAME TWO THINGS ON A BACK EDGE, because a screen that never flips pages otherwise
   * gets neither.
   *
   * Jump 'n Bump's scoreboard -- the screen Escape in play leads to -- draws once and then loops on
   * the palette and the retrace without ever writing the CRTC start address. With the page flip as
   * the only hook, the picture stopped updating AND the keyboard went dead together: the program
   * reached `while (key_pressed(1) == 1) dj_mix();` (main.c:656) waiting for Escape to be released,
   * and the release could never be delivered, because delivering it needed a page flip that would
   * only happen after the release. tools/find-loop.mjs named that loop; 100% of samples after the
   * freeze were in it. The real game, under DOSBox-X, unwinds and exits -- so this was ours.
   *
   * A back edge is the one thing every loop has, which is why the leash is caught here too
   * (src/runtime/runtime.js). Throttled by wall time rather than by a count: composing a frame is
   * real work and a spin loop reaches this far more often than a display changes.
   */
  const innerSp = prog.M.sp_;
  let lastPoll = 0;
  /*
   * THE INITIAL BUDGET, which matters as much as the hook. spBudget starts at 1<<30, so the FIRST
   * safepoint call is about a billion back edges away: measured on the hang this fixes, a 40 s run
   * reached this handler 0 times and the release was never delivered. The refill below keeps it
   * responsive; this is what makes the first one arrive at all.
   */
  prog.M.spBudget = 1 << 18;
  prog.M.sp_ = (id) => {
    innerSp.call(prog.M, id);
    // AFTER the default handler, which refills with 1<<30 when no leash is armed -- and none is
    // here. Refilling ourselves is what keeps the hook alive past its first call.
    prog.M.spBudget = 1 << 18;
    const t = performance.now();
    if (t - lastPoll < 16) return;              // ~60 Hz, the rate a display would change anyway
    lastPoll = t;
    drainKeys();
    composeFrame();
  };
}

/**
 * THE SPEED OF THE SIMULATED PC, chosen by the page (pcirq's `auto`): the virtual microseconds a loop iteration costs,
 * from the share of the time the worker sleeps. A host at rest simulates a faster PC, down to FASTEST, about a
 * Pentium's; one that falls behind simulates a slower one, so the game drops pictures instead of running late. The
 * band between the two thresholds is wide so that a step never calls for the opposite one. Headless runs keep the
 * target's own figure: their interrupts have to fall in the same places each time.
 */
export const GOVERNOR = { FASTEST: 0.25, SLOWEST: 16, IDLE: 0.10, BUSY: 0.70, STEP: 1.25, WINDOW_MS: 500 };
export function governor(clock) {
  const g = GOVERNOR;
  let from = null, slept = 0;
  return (now, sleptMs, late = false) => {
    if (from === null) from = now;
    slept += sleptMs;
    const span = now + sleptMs - from;
    if (!late && span < g.WINDOW_MS) return;
    const busy = late ? 1 : 1 - slept / span;
    if (busy > g.BUSY) clock.usPerEdge = Math.min(g.SLOWEST, clock.usPerEdge * g.STEP);
    else if (busy < g.IDLE) clock.usPerEdge = Math.max(Math.min(g.FASTEST, clock.usPerEdge), clock.usPerEdge / g.STEP);
    from = null; slept = 0;
  };
}

/**
 * A 16-BIT PROGRAM ON THE BARE MACHINE: the EGA's planes or mode 13h (src/env/ega.js), the keyboard as IRQ1, and
 * the virtual clock of src/env/pcirq.js held to the wall. Keen Dreams, Wolf3D. With `font` (the VGA ROM's 8x16
 * glyphs) a text screen is drawn as pixels too; without it the page is told TEXTMODE and draws 0xB8000 itself.
 */
export function attachEgaDisplay(prog, { views, keyboard, park, font = null }) {
  const { ctrl, pal } = views;
  const ega = prog.M.ega, clock = prog.M.vclock;
  if (!ega || !clock) throw new Error("an EGA display needs the ega and pcirq environments in the target's env list");

  /*
   * THE PICTURE is planes, not memory, so it is composed: palette indices into a buffer of this
   * host's own, the colours into the page's palette: the attribute palette's sixteen in mode 0Dh (Keen),
   * the DAC's 256 in mode 13h, chained or unchained (Wolf3D: src/env/ega.js vga256). Text mode is the
   * guest's own 0xB8000, which the page already draws.
   *
   * The buffer lives at 0xD0000, the upper-memory block where a PC keeps option ROMs: this machine
   * puts none there and a 16-bit program's far data ends at 0xA0000 (src/link/module.js), while its
   * whole space is the one megabyte. Not in the program's heap: under dos16m rt.malloc is DGROUP's
   * near heap, 64K for everything, and the first frame's 64,000 bytes took it ("out of memory in
   * malloc" on the first key).
   */
  const VIEW_AT = 0xd0000;
  if (prog.M.u8.length < VIEW_AT + 320 * 200) throw new Error("an EGA display: the guest image is too small for the display buffer");
  let view = 0, graphics = false, showedText = false;
  const lastPal = new Uint8Array(768);
  /*
   * A TEXT SCREEN, drawn once the program has put something on it: eighty columns, twenty-five rows of glyphs. Its
   * TEXT_FRAME bytes do not fit above VIEW_AT in the program's megabyte: the host allocates them after it.
   */
  const TEXT_AT = prog.M.mod.size, TEXT_W = 640, TEXT_H = 400;
  const showText = () => {
    const u8 = prog.M.u8, page = 0xb8000;
    if (u8.length < TEXT_AT + TEXT_W * TEXT_H) return;
    if (!showedText && !graphics) { let i = 0; while (i < 4000 && (u8[page + i] === 0 || u8[page + i] === 0x20)) i += 2; if (i >= 4000) return; }
    if (!showedText || graphics) {
      for (let i = 0; i < 16; i++) lastPal.set(egaRgb(i < 8 ? (i === 6 ? 0x14 : i) : i + 0x30), 3 * i);
      pal.set(lastPal); Atomics.add(ctrl, SLOT.PALGEN, 1);
      Atomics.store(ctrl, SLOT.WIDTH, TEXT_W); Atomics.store(ctrl, SLOT.HEIGHT, TEXT_H);
      Atomics.store(ctrl, SLOT.PIXELS, TEXT_AT); Atomics.store(ctrl, SLOT.PIXFMT, 0);
      Atomics.store(ctrl, SLOT.ASPECT, MONITOR); Atomics.store(ctrl, SLOT.TEXTMODE, 0);
      showedText = true;
    }
    for (let cell = 0; cell < 2000; cell++) {
      const glyph = 16 * u8[page + 2 * cell], colour = u8[page + 2 * cell + 1], fg = colour & 15, bg = (colour >> 4) & 7;
      let at = TEXT_AT + (cell / 80 | 0) * 16 * TEXT_W + (cell % 80) * 8;
      for (let y = 0; y < 16; y++, at += TEXT_W) for (let x = 0, bits = font[glyph + y]; x < 8; x++) u8[at + x] = (bits << x) & 0x80 ? fg : bg;
    }
    Atomics.add(ctrl, SLOT.FRAME, 1);
  };
  const compose = () => {
    if (ega.mode !== 0x0d && ega.mode !== 0x13) {
      if (font) showText();
      else if (graphics) Atomics.store(ctrl, SLOT.TEXTMODE, 1);
      graphics = false;
      return;
    }
    view = VIEW_AT;
    const f = ega.indexed(prog.M.u8.subarray(view, view + 320 * 200));
    if (!graphics) {
      showedText = false;
      Atomics.store(ctrl, SLOT.WIDTH, 320);
      Atomics.store(ctrl, SLOT.HEIGHT, 200);
      Atomics.store(ctrl, SLOT.PIXELS, view);
      Atomics.store(ctrl, SLOT.PIXFMT, 0);
      Atomics.store(ctrl, SLOT.ASPECT, MONITOR);
      Atomics.store(ctrl, SLOT.TEXTMODE, 0);
      graphics = true;
    }
    let changed = false;
    f.palette.forEach(([r, g, b], i) => {
      if (lastPal[3 * i] !== r || lastPal[3 * i + 1] !== g || lastPal[3 * i + 2] !== b) changed = true;
      lastPal[3 * i] = r; lastPal[3 * i + 1] = g; lastPal[3 * i + 2] = b;
    });
    if (changed) { pal.set(lastPal); Atomics.add(ctrl, SLOT.PALGEN, 1); }
    Atomics.add(ctrl, SLOT.FRAME, 1);
  };

  /*
   * THE KEYBOARD is a scancode through port 60h and IRQ1, scheduled at the CURRENT virtual time
   * (pcirq latches one per interrupt, in order). An extended key is the two bytes the hardware
   * sends. A release arriving in the same drain as its press is held back one drain, so a quick tap
   * leaves a moment at which the program can see the key down -- the planar host found that.
   */
  const heldBack = [];
  const drainKeys = () => {
    const now = clock.us / 1000;
    const send = (e) => {
      const codes = e.extended ? [0xe0] : [];
      codes.push(e.down ? e.scan : (e.scan | 0x80));
      prog.M.keyboard.at(now, ...codes);
    };
    for (const e of heldBack) send(e);
    heldBack.length = 0;
    const pressedNow = new Set();
    for (let e = keyboard.nextEvent(); e; e = keyboard.nextEvent()) {
      if (!e.down && pressedNow.has(e.scan)) { heldBack.push(e); continue; }
      if (e.down) pressedNow.add(e.scan);
      send(e);
    }
  };

  const innerSp = prog.M.sp_;
  /*
   * The picture is taken on a 60 Hz GRID, not 16 ms after the last one: this runs only when an interrupt is due, and
   * with a 140 Hz timer "at least 16 ms later" means every third stop, 47 pictures a second.
   */
  const SHOW_MS = 1000 / 60;
  let t0 = null, nextShow = 0;
  const govern = clock.auto ? governor(clock) : null;
  // The sound card's samples (src/env/soundcard.js) are of virtual time, which is held to the wall below.
  const card = prog.M.soundcard, sound = card && views.audio ? audioRing(views) : null, RATE = 44100;
  const play = () => {
    const mixed = card.pull(RATE), pcm = new Int16Array(mixed.length);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(mixed[i] * 32767);
    sound(pcm, pcm.length / 2, RATE);
  };
  prog.M.sp_ = (...a) => {
    innerSp(...a);
    if (Atomics.load(ctrl, SLOT.STOP)) throw new Error('__stopped');
    while (Atomics.load(ctrl, SLOT.PAUSE) && park(50)) t0 = null;
    const now = performance.now();
    const pct = Atomics.load(ctrl, SLOT.SPEED);
    const virt = clock.us / 1000 * (pct ? 100 / pct : 0);
    if (t0 === null) t0 = now - virt;
    const ahead = virt - (now - t0);
    if (pct && ahead > 1) { park(ahead); if (pct === 100) govern?.(now, performance.now() - now); }
    else if (ahead < -250) { t0 = now - virt; if (pct === 100) govern?.(now, 0, true); }      // a slow host: resync rather than race to catch up
    if (now >= nextShow) {
      nextShow = Math.max(nextShow + SHOW_MS, now - SHOW_MS);      // late by more than a picture: drop, do not catch up
      drainKeys(); compose();
      if (sound) play();
    }
  };
}

/**
 * A WATCOM / DOS4GW PROGRAM (src/env/watcom.js): mode 13h, so the page is told the address the program writes to,
 * 0xA0000, and there is nothing to compose. Heretic, Hexen, OpenDUNE.
 *
 * Their time is an interrupt, waited for inside a loop of their OWN C -- Heretic's TryRunTics spins on `ticcount`,
 * which only the handler writes, calling no service and reading no port -- and a safepoint is the only place this
 * runtime can reach into it. The rate comes from the CLOCK: Heretic's world advances one tic an interrupt, so tics a
 * second IS the speed of the game. (tools/raven.mjs counts safepoints instead: a headless run wants determinism.)
 * `ticHz` is that rate; without it, the one the program asked for: its timer service's, else the PIT's.
 *
 * `idle` names the functions whose own loops are that wait (the target says: watcom.idle). A safepoint in one parks
 * until the next tic: without it Heretic spins and a core is busy whatever the game does.
 */
export function attachWatcomDisplay(prog, { views, keyboard, park = null, host = prog.M.watcomHost, ticHz = null, budget = 20000, idle = [] }) {
  const { ctrl } = views, M = prog.M;
  if (!host) throw new Error("a Watcom display needs the watcom environment in the target's env list");
  Atomics.store(ctrl, SLOT.ASPECT, MONITOR);
  let nextTic = 0;
  const waits = new Set((M.mod.safepoints ?? []).flatMap((site, id) => (idle.includes(String(site).split('#')[0]) ? [id] : [])));
  if (idle.length && !waits.size) throw new Error(`watcom.idle names no loop of this program: ${idle.join(' ')}`);
  M.spBudget = budget;
  M.sp_ = (id) => {
    M.spBudget = budget;
    if (Atomics.load(ctrl, SLOT.STOP)) throw new Error('__stopped');
    while (park && Atomics.load(ctrl, SLOT.PAUSE) && park(50)) nextTic = 0;
    let now = performance.now() * 1000;
    if (park && waits.has(id)) while (now < nextTic && park((nextTic - now) / 1000)) now = performance.now() * 1000;
    if (now < nextTic) return;
    const usPerTic = 1e6 / (ticHz ?? host.timerHz());
    // Catch up at most a few tics: a page that was in a background tab must not then run the game at a
    // thousand tics a second to make up for it.
    if (nextTic === 0 || now - nextTic > 10 * usPerTic) nextTic = now;
    nextTic += usPerTic;
    host.deliverTimer();
    // The program waits for a key in that same loop: a scan code through the 8042, the release bit part of it.
    for (let e = keyboard.nextEvent(); e; e = keyboard.nextEvent()) {
      if (e.scan) host.deliverKeyboard(e.down ? e.scan : (e.scan | 0x80));
    }
    if (host.state.mode === 0x13) Atomics.add(ctrl, SLOT.FRAME, 1);
  };
}
