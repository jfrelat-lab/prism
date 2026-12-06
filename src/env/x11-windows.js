// x11-windows.js — the window tree and the input half of the X server src/env/x11.js stands in for.
//
// A real server keeps every window in a tree under the root, each with a place relative to its
// parent, a stacking order among its siblings, and the events each client selected on it. Input is
// delivered by walking that tree, and so are the structure events and the Exposes a change makes.
// This file is that part of the server, transcribed from the X11 protocol specification and from the
// sample server's dix (events.c: DeliverDeviceEvents, the implicit grab, DoEnterLeaveEvents and its
// EnterNotifies/LeaveNotifies; window.c: MapWindow, UnmapWindow, ConfigureWindow, ReparentWindow,
// DeleteWindow) and mi (the exposed region, sent as the y-x banded rectangles of a region), and held
// to a real server by tools/gate-x11-events.mjs (tests/x11/xevents.c on Xvfb with real Xlib).
//
// The client is the only one, so "the event masks of all clients" is one mask per window, and a grab
// is always this client's. What is left out: PointerMotionHintMask (motion is never a hint),
// KeymapNotify, VisibilityNotify, GravityNotify, CirculateNotify, the Grab/Ungrab FocusIn/FocusOut
// pairs, and window borders, which are counted in every geometry but never drawn.
//
// Events leave as 96-byte XEvents in Xlib's i386 layout (XLIB_I386 in x11.js), through `send`.

export const ROOT = 0x7200_0001;

// The event masks (X.h).
export const MASK = {
  KeyPress: 1 << 0, KeyRelease: 1 << 1, ButtonPress: 1 << 2, ButtonRelease: 1 << 3, EnterWindow: 1 << 4, LeaveWindow: 1 << 5,
  PointerMotion: 1 << 6, PointerMotionHint: 1 << 7, Button1Motion: 1 << 8, ButtonMotion: 1 << 13, KeymapState: 1 << 14,
  Exposure: 1 << 15, VisibilityChange: 1 << 16, StructureNotify: 1 << 17, ResizeRedirect: 1 << 18, SubstructureNotify: 1 << 19,
  SubstructureRedirect: 1 << 20, FocusChange: 1 << 21, PropertyChange: 1 << 22, ColormapChange: 1 << 23, OwnerGrabButton: 1 << 24,
};
/*
 * Xlib's _Xevent_to_mask (XlibInt.c): the masks an event of each type answers to, which XWindowEvent,
 * XMaskEvent and their XCheck forms match against. 0: an event no mask selects.
 */
const M = MASK;
export const EVENT_TO_MASK = [0, 0, M.KeyPress, M.KeyRelease, M.ButtonPress, M.ButtonRelease,
  M.PointerMotion | M.PointerMotionHint | (0x1f << 8) | M.ButtonMotion, M.EnterWindow, M.LeaveWindow, M.FocusChange, M.FocusChange,
  M.KeymapState, M.Exposure, M.Exposure, M.Exposure, M.VisibilityChange, M.SubstructureNotify,
  M.StructureNotify | M.SubstructureNotify, M.StructureNotify | M.SubstructureNotify, M.StructureNotify | M.SubstructureNotify,
  M.SubstructureRedirect, M.StructureNotify | M.SubstructureNotify, M.StructureNotify | M.SubstructureNotify, M.SubstructureRedirect,
  M.StructureNotify | M.SubstructureNotify, M.ResizeRedirect, M.StructureNotify | M.SubstructureNotify, M.SubstructureRedirect,
  M.PropertyChange, 0, 0, 0, M.ColormapChange, 0, 0];
/*
 * XWindowEvent's test (XWindowEvent.c): the type's mask, and a MotionNotify only when the mask asks
 * for all motion or for the motion of a button the event says is down.
 */
export function eventMatchesMask(type, state, mask) {
  if (type >= EVENT_TO_MASK.length || !(EVENT_TO_MASK[type] & mask)) return false;
  return type !== 6 || !!(mask & (M.PointerMotion | M.PointerMotionHint | M.ButtonMotion)) || !!(mask & (0x1f << 8) & state);
}

// Event types, crossing modes and details (X.h).
const T = { KeyPress: 2, KeyRelease: 3, ButtonPress: 4, ButtonRelease: 5, MotionNotify: 6, EnterNotify: 7, LeaveNotify: 8,
  FocusIn: 9, Expose: 12, CreateNotify: 16, DestroyNotify: 17, UnmapNotify: 18, MapNotify: 19, ReparentNotify: 21, ConfigureNotify: 22 };
export const NOTIFY = { Normal: 0, Grab: 1, Ungrab: 2, Ancestor: 0, Virtual: 1, Inferior: 2, Nonlinear: 3, NonlinearVirtual: 4 };
const POINTER_ROOT = 1;

/*
 * REGIONS, as lists of [x1, y1, x2, y2] boxes, put in the form the sample server's regions keep:
 * y-x banded, each band's boxes left to right, vertically adjacent bands with the same spans merged.
 * An Expose is sent for each box of that form, so its rectangles and their order are the server's.
 */
function normalize(boxes) {
  const ys = [...new Set(boxes.flatMap((b) => [b[1], b[3]]))].sort((a, b) => a - b), bands = [];
  for (let i = 0; i + 1 < ys.length; i++) {
    const y1 = ys[i], y2 = ys[i + 1], spans = [];
    for (const b of boxes) if (b[1] <= y1 && b[3] >= y2) spans.push([b[0], b[2]]);
    if (!spans.length) continue;
    spans.sort((a, b) => a[0] - b[0]);
    const merged = [spans[0].slice()];
    for (const s of spans.slice(1)) { const last = merged[merged.length - 1]; if (s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else merged.push(s.slice()); }
    const prev = bands[bands.length - 1];
    if (prev && prev.y2 === y1 && prev.spans.length === merged.length && prev.spans.every((s, k) => s[0] === merged[k][0] && s[1] === merged[k][1])) prev.y2 = y2;
    else bands.push({ y1, y2, spans: merged });
  }
  return bands.flatMap((b) => b.spans.map(([x1, x2]) => [x1, b.y1, x2, b.y2]));
}
function subtractBox(boxes, s) {
  const out = [];
  for (const b of boxes) {
    if (s[0] >= b[2] || s[2] <= b[0] || s[1] >= b[3] || s[3] <= b[1]) { out.push(b); continue; }
    if (b[1] < s[1]) out.push([b[0], b[1], b[2], s[1]]);
    if (s[3] < b[3]) out.push([b[0], s[3], b[2], b[3]]);
    const y1 = Math.max(b[1], s[1]), y2 = Math.min(b[3], s[3]);
    if (b[0] < s[0]) out.push([b[0], y1, s[0], y2]);
    if (s[2] < b[2]) out.push([s[2], y1, b[2], y2]);
  }
  return out;
}
const clipBox = (boxes, c) => boxes.map((b) => [Math.max(b[0], c[0]), Math.max(b[1], c[1]), Math.min(b[2], c[2]), Math.min(b[3], c[3])])
  .filter((b) => b[0] < b[2] && b[1] < b[3]);
const subtract = (a, bs) => normalize(bs.reduce(subtractBox, a));

/**
 * The server. `send(raw, { host })` queues a 96-byte event (host: it came from the page's input);
 * `display()` is the Display's address an event names; `now()` the server time in milliseconds;
 * `paint(id, boxes, whole)` fills an exposed part of a window with its background, in the window's
 * own coordinates, before its Expose is sent; `screen` the root's size.
 */
// `mutation` breaks one rule on purpose, for a gate's red control: 'propagation' ignores do_not_propagate, 'bands' reverses an Expose series.
export function createWindows({ screen = [640, 480], send, display = () => 0, now = () => 0, paint = () => {}, mutation = null } = {}) {
  const wins = new Map();
  const root = { id: ROOT, parent: null, kids: [], x: 0, y: 0, w: screen[0], h: screen[1], bw: 0, mapped: true, cls: 1,
                 mask: 0, dnp: 0, override: false, bgNone: true };
  wins.set(ROOT, root);
  let nextId = 0x7210_0001, anySelected = false;
  const pointer = { x: screen[0] >> 1, y: screen[1] >> 1 };
  let sprite = root, buttons = 0, grab = null, kgrab = null, focus = POINTER_ROOT;
  // the modifiers held, and what the keyboard reports them as (x11.js's keyboard state)
  let mods = () => 0;

  const get = (id) => wins.get(id >>> 0) ?? null;
  const viewable = (w) => { for (; w; w = w.parent) if (!w.mapped) return false; return true; };
  const origin = (w) => { let x = 0, y = 0; for (; w && w.parent; w = w.parent) { x += w.x + w.bw; y += w.y + w.bw; } return { x, y }; };
  const isInferior = (a, b) => { for (let p = b.parent; p; p = p.parent) if (p === a) return true; return false; };
  const ancestorOrSelf = (a, b) => a === b || isInferior(a, b);
  const borderBox = (w) => { const o = origin(w); return [o.x - w.bw, o.y - w.bw, o.x + w.w + w.bw, o.y + w.h + w.bw]; };
  const contains = (w, x, y) => { const b = borderBox(w); return x >= b[0] && y >= b[1] && x < b[2] && y < b[3]; };
  const state = () => (mods() | (buttons << 8)) >>> 0;

  /** The deepest viewable window the pointer is in. */
  function pointerWindow() {
    let w = root;
    for (;;) {
      let next = null;
      for (let i = w.kids.length - 1; i >= 0; i--) { const k = w.kids[i]; if (k.mapped && contains(k, pointer.x, pointer.y)) { next = k; break; } }
      if (!next) return w;
      w = next;
    }
  }
  // The child of `w` on the way down to `inner` (or None when inner is w itself or not below it).
  const childToward = (w, inner) => { for (let c = inner; c && c.parent; c = c.parent) if (c.parent === w) return c.id; return 0; };

  // ---- event writing
  function event(type, fields, sent = false) {
    const raw = new Uint8Array(96), v = new DataView(raw.buffer);
    v.setInt32(0, type, true); v.setInt32(8, sent ? 1 : 0, true); v.setUint32(12, display() >>> 0, true);
    for (const [off, val] of fields) v.setInt32(off, val | 0, true);
    return raw;
  }
  /*
   * A client that has selected nothing anywhere is sent what PRISM sent before masks were honoured --
   * its input and its Exposes, on the window they happen in -- rather than the nothing a real server
   * would send it: such a program cannot work on a real server either, and it works here as it did.
   */
  const LEGACY = M.KeyPress | M.KeyRelease | M.ButtonPress | M.ButtonRelease | M.PointerMotion | M.Exposure;
  const maskOf = (w) => (anySelected ? w.mask : LEGACY);
  const selected = (w, bit) => (maskOf(w) & bit) !== 0;

  // ---- structure events: to the window (StructureNotify), then to its parent (SubstructureNotify)
  function structure(w, type, rest, sent = false) {
    if (selected(w, M.StructureNotify)) send(event(type, [[16, w.id], [20, w.id], ...rest], sent), {});
    if (w.parent && (w.parent.mask & M.SubstructureNotify)) send(event(type, [[16, w.parent.id], [20, w.id], ...rest], sent), {});
  }

  // ---- exposures: what each window shows, before and after a change; what became visible is exposed
  function visible(w) {
    if (!viewable(w) || w.cls === 2) return [];
    const o = origin(w);
    let r = [[o.x, o.y, o.x + w.w, o.y + w.h]];
    for (let a = w.parent; a; a = a.parent) { const ao = origin(a); r = clipBox(r, [ao.x, ao.y, ao.x + a.w, ao.y + a.h]); }
    const cover = [];
    for (let c = w; c.parent; c = c.parent) {
      const sibs = c.parent.kids;
      for (let i = sibs.indexOf(c) + 1; i < sibs.length; i++) if (sibs[i].mapped && sibs[i].cls !== 2) cover.push(borderBox(sibs[i]));
    }
    for (const k of w.kids) if (k.mapped && k.cls !== 2) cover.push(borderBox(k));
    r = subtract(r, cover);
    return r.map((b) => [b[0] - o.x, b[1] - o.y, b[2] - o.x, b[3] - o.y]);   // the window's own coordinates
  }
  // Every window, parents before children and children from the top of the stack down (miHandleValidateExposures' walk).
  function walk(w, f) { f(w); for (let i = w.kids.length - 1; i >= 0; i--) walk(w.kids[i], f); }
  function snapshot() { const s = new Map(); walk(root, (w) => s.set(w, visible(w))); return s; }
  function expose(before, lost = new Set()) {
    walk(root, (w) => {
      const now = visible(w);
      if (!now.length) return;
      const was = lost.has(w) ? [] : before.get(w) ?? [];
      const boxes = was.length ? subtract(now, was) : normalize(now);
      if (mutation === 'bands') boxes.reverse();
      if (!boxes.length) return;
      if (!w.bgNone) paint(w.id, boxes, !was.length);
      if (!selected(w, M.Exposure)) return;
      boxes.forEach((b, i) => send(event(T.Expose, [[16, w.id], [20, b[0]], [24, b[1]], [28, b[2] - b[0]], [32, b[3] - b[1]], [36, boxes.length - 1 - i]]), {}));
    });
  }

  // ---- crossing events (DoEnterLeaveEvents)
  function crossingMask(w, bit) {
    if (grab) return ((w === grab.win ? grab.mask : 0) | (grab.owner ? maskOf(w) : 0)) & bit;
    return maskOf(w) & bit;
  }
  function crossing(type, mode, detail, w, child) {
    if (!crossingMask(w, type === T.EnterNotify ? M.EnterWindow : M.LeaveWindow)) return;
    const o = origin(w), f = focus === POINTER_ROOT || (focus && (w.id === focus || (get(focus) && isInferior(get(focus), w))));
    send(event(type, [[16, w.id], [20, ROOT], [24, child], [28, now()], [32, pointer.x - o.x], [36, pointer.y - o.y],
      [40, pointer.x], [44, pointer.y], [48, mode], [52, detail], [56, 1], [60, f ? 1 : 0], [64, state()]]), {});
  }
  function enters(ancestor, w, mode, detail) {           // windows strictly between, top-down
    const p = w.parent;
    if (!p || p === ancestor) return;
    enters(ancestor, p, mode, detail);
    crossing(T.EnterNotify, mode, detail, p, w.id);
  }
  function leaves(w, ancestor, mode, detail) {            // windows strictly between, bottom-up
    for (let c = w, p = w.parent; p && p !== ancestor; c = p, p = p.parent) crossing(T.LeaveNotify, mode, detail, p, c.id);
  }
  function enterLeave(from, to, mode) {
    if (from === to) return;
    if (isInferior(from, to)) {
      crossing(T.LeaveNotify, mode, NOTIFY.Inferior, from, 0);
      enters(from, to, mode, NOTIFY.Virtual);
      crossing(T.EnterNotify, mode, NOTIFY.Ancestor, to, 0);
    } else if (isInferior(to, from)) {
      crossing(T.LeaveNotify, mode, NOTIFY.Ancestor, from, 0);
      leaves(from, to, mode, NOTIFY.Virtual);
      crossing(T.EnterNotify, mode, NOTIFY.Inferior, to, 0);
    } else {
      let common = from.parent;
      while (common && !isInferior(common, to)) common = common.parent;
      crossing(T.LeaveNotify, mode, NOTIFY.Nonlinear, from, 0);
      leaves(from, common, mode, NOTIFY.NonlinearVirtual);
      enters(common, to, mode, NOTIFY.NonlinearVirtual);
      crossing(T.EnterNotify, mode, NOTIFY.Nonlinear, to, 0);
    }
  }
  // The tree changed under the pointer (WindowsRestructured): the window it is in now, entered.
  function restructured() {
    const w = pointerWindow();
    if (w !== sprite) { const from = sprite; sprite = w; enterLeave(from, w, NOTIFY.Normal); }
  }

  // ---- device events
  function deviceFields(w, source, type, detail) {
    const o = origin(w);
    return [[16, w.id], [20, ROOT], [24, childToward(w, source)], [28, now()], [32, pointer.x - o.x], [36, pointer.y - o.y],
      [40, pointer.x], [44, pointer.y], [48, state()], [52, detail], [56, 1]];
  }
  /*
   * DeliverDeviceEvents: from the source up to (and including) `stop`, the first window that selected
   * the event gets it; one whose do_not_propagate_mask holds it ends the walk. Unselected by anything
   * at all (LEGACY above), the source window is sent it -- the shown window when the pointer is on no
   * window of the client's. Before it has any window, what the host's hand does goes to the root (a
   * client of this file's that only reads keys never makes one), and what this server makes up
   * itself, as a warp's motion, to nobody.
   */
  function propagate(source, type, filter, detail, stop, extra) {
    if (!anySelected) {
      let w = source === root ? frame() : source;
      if (!w || w === root) { if (!extra?.host) return null; w = root; }
      send(event(type, deviceFields(w, source, type, detail)), extra);
      return w;
    }
    for (let w = source; w; w = w.parent) {
      if (w.mask & filter) { send(event(type, deviceFields(w, source, type, detail)), extra); return w; }
      if ((mutation !== 'propagation' && w.dnp & filter) || w === stop) return null;
    }
    return null;
  }
  const motionFilter = () => M.PointerMotion | (buttons ? M.ButtonMotion | (buttons << 8) : 0);
  function pointerEvent(type, filter, detail, extra = {}) {
    if (grab) {
      // DeliverGrabbedEvent: as usual when the grab is owner_events, else (or when nothing took it) to the grab window
      if (grab.owner && propagate(sprite, type, filter, detail, null, extra)) return grab.win;
      if (grab.mask & filter) { send(event(type, deviceFields(grab.win, sprite, type, detail)), extra); return grab.win; }
      return null;
    }
    return propagate(sprite, type, filter, detail, null, extra);
  }
  // `frame`: the window a host shows, which a client that selected nothing is sent its input on.
  let frame = () => null;

  const api = {
    root, wins, pointer, get, viewable, origin, isInferior, visible,
    get sprite() { return sprite; },
    get buttons() { return buttons; },
    get grab() { return grab; },
    get focus() { return focus; },
    set focus(f) { focus = f >>> 0; },
    get anySelected() { return anySelected; },
    setMods(f) { mods = f; },
    setFrame(f) { frame = f; },
    state,
    resize(w, h) { root.w = w; root.h = h; },

    create(parentId, x, y, w, h, bw, { cls = 1, mask = 0, dnp = 0, override = false, bgNone = true, id = 0 } = {}) {
      const parent = get(parentId) ?? root;
      const win = { id: id || nextId++, parent, kids: [], x: x | 0, y: y | 0, w: Math.max(1, w >>> 0), h: Math.max(1, h >>> 0),
                    bw: bw >>> 0, mapped: false, cls, mask: 0, dnp: dnp >>> 0, override: !!override, bgNone };
      wins.set(win.id, win);
      parent.kids.push(win);
      if (mask) api.select(win.id, mask);
      if (parent.mask & M.SubstructureNotify)
        send(event(T.CreateNotify, [[16, parent.id], [20, win.id], [24, win.x], [28, win.y], [32, win.w], [36, win.h], [40, win.bw], [44, win.override ? 1 : 0]]), {});
      return win.id;
    },
    select(id, mask) { const w = get(id); if (!w) return; w.mask = mask >>> 0; if (w.mask) anySelected = true; },
    setAttributes(id, { dnp, override, bgNone } = {}) {
      const w = get(id);
      if (!w) return;
      if (dnp !== undefined) w.dnp = dnp >>> 0;
      if (override !== undefined) w.override = !!override;
      if (bgNone !== undefined) w.bgNone = bgNone;
    },

    /** MapWindow: MapNotify, the exposures, then the pointer's crossing. `beforeExpose` runs between (a window manager's work). */
    map(id, beforeExpose = null) {
      const w = get(id);
      if (!w || w.mapped || w === root) return false;
      const before = snapshot();
      w.mapped = true;
      structure(w, T.MapNotify, [[24, w.override ? 1 : 0]]);
      beforeExpose?.(w);
      if (!viewable(w.parent)) return true;
      expose(before);
      restructured();
      return true;
    },
    // MapSubwindows: each unmapped child, from the top of the stack down, then one round of exposures.
    mapSubwindows(id) {
      const w = get(id);
      if (!w) return;
      const before = snapshot();
      let any = false;
      for (let i = w.kids.length - 1; i >= 0; i--) {
        const k = w.kids[i];
        if (k.mapped) continue;
        k.mapped = any = true;
        structure(k, T.MapNotify, [[24, k.override ? 1 : 0]]);
      }
      if (any && viewable(w)) { expose(before); restructured(); }
    },
    unmap(id, fromConfigure = false) {
      const w = get(id);
      if (!w || !w.mapped || w === root) return false;
      const before = snapshot();
      w.mapped = false;
      structure(w, T.UnmapNotify, [[24, fromConfigure ? 1 : 0]]);
      if (viewable(w.parent)) { expose(before); restructured(); }
      return true;
    },
    unmapSubwindows(id) {
      const w = get(id);
      if (!w) return;
      const before = snapshot();
      let any = false;
      for (const k of w.kids.slice()) if (k.mapped) { k.mapped = false; any = true; structure(k, T.UnmapNotify, [[24, 0]]); }
      if (any && viewable(w)) { expose(before); restructured(); }
    },
    /*
     * ConfigureWindow: place, size, border and stacking (stackMode Above 0, Below 1; with no sibling, the
     * top or the bottom). ConfigureNotify names the sibling just below the window (None at the bottom).
     * A window whose size changed has lost its contents (bit gravity Forget): it is exposed whole.
     */
    configure(id, { x, y, w: width, h: height, bw, sibling, stackMode } = {}) {
      const w = get(id);
      if (!w || w === root) return;
      const before = snapshot(), lost = new Set(), was = [w.x, w.y, w.w, w.h, w.bw, w.parent.kids.indexOf(w)];
      const resized = (width !== undefined && (width >>> 0) !== w.w) || (height !== undefined && (height >>> 0) !== w.h);
      if (x !== undefined) w.x = x | 0;
      if (y !== undefined) w.y = y | 0;
      if (width !== undefined) w.w = Math.max(1, width >>> 0);
      if (height !== undefined) w.h = Math.max(1, height >>> 0);
      if (bw !== undefined) w.bw = bw >>> 0;
      if (stackMode !== undefined) {
        const sibs = w.parent.kids, s = sibling ? get(sibling) : null;
        sibs.splice(sibs.indexOf(w), 1);
        if (s && s.parent === w.parent) sibs.splice(sibs.indexOf(s) + (stackMode === 0 ? 1 : 0), 0, w);
        else if (stackMode === 1) sibs.unshift(w); else sibs.push(w);
      }
      // ConfigureWindow does nothing, and says nothing, when nothing changed (dix's ActuallyDoSomething).
      if ([w.x, w.y, w.w, w.h, w.bw, w.parent.kids.indexOf(w)].every((v, i) => v === was[i])) return false;
      if (resized) lost.add(w);
      const sibs = w.parent.kids, below = sibs[sibs.indexOf(w) - 1];
      structure(w, T.ConfigureNotify, [[24, w.x], [28, w.y], [32, w.w], [36, w.h], [40, w.bw], [44, below ? below.id : 0], [48, w.override ? 1 : 0]]);
      if (viewable(w)) { expose(before, lost); restructured(); }
      return resized;
    },
    /* A window manager's synthetic ConfigureNotify (ICCCM 4.1.5): the place in ROOT coordinates, send_event set. */
    configureNotifySent(id) {
      const w = get(id);
      if (!w || !selected(w, M.StructureNotify)) return;
      send(event(T.ConfigureNotify, [[16, w.id], [20, w.id], [24, origin(w).x - w.bw], [28, origin(w).y - w.bw], [32, w.w], [36, w.h],
        [40, w.bw], [44, 0], [48, w.override ? 1 : 0]], true), {});
    },
    // ReparentWindow: unmapped first if it was mapped, the new parent's top, ReparentNotify, mapped again.
    reparent(id, parentId, x, y) {
      const w = get(id), p = get(parentId);
      if (!w || !p || w === root || p === w || isInferior(w, p)) return;
      const wasMapped = w.mapped;
      if (wasMapped) api.unmap(id);
      const old = w.parent;
      old.kids.splice(old.kids.indexOf(w), 1);
      w.parent = p; p.kids.push(w); w.x = x | 0; w.y = y | 0;
      const rest = [[24, p.id], [28, w.x], [32, w.y], [36, w.override ? 1 : 0]];
      if (selected(w, M.StructureNotify)) send(event(T.ReparentNotify, [[16, w.id], [20, w.id], ...rest]), {});
      if (old.mask & M.SubstructureNotify) send(event(T.ReparentNotify, [[16, old.id], [20, w.id], ...rest]), {});
      if (p.mask & M.SubstructureNotify) send(event(T.ReparentNotify, [[16, p.id], [20, w.id], ...rest]), {});
      if (wasMapped) api.map(id);
    },
    // DeleteWindow: unmapped (with its exposures and crossing), then DestroyNotify for the inferiors first.
    destroy(id) {
      const w = get(id);
      if (!w || w === root) return [];
      if (w.mapped) api.unmap(id);
      const gone = [];
      const crush = (v) => { for (const k of v.kids.slice()) crush(k); structure(v, T.DestroyNotify, []); gone.push(v.id); };
      crush(w);
      w.parent.kids.splice(w.parent.kids.indexOf(w), 1);
      for (const g of gone) { const v = wins.get(g); wins.delete(g); if (sprite === v) sprite = w.parent; if (grab && grab.win === v) grab = null; if (focus === g) focus = POINTER_ROOT; }
      return gone;
    },
    destroySubwindows(id) { const w = get(id); if (!w) return []; return w.kids.slice().reverse().flatMap((k) => api.destroy(k.id)); },

    /** Where a point of `src` is in `dst`, and the child of `dst` under it (XTranslateCoordinates). */
    translate(srcId, dstId, x, y) {
      const s = get(srcId) ?? root, d = get(dstId) ?? root, so = origin(s), dd = origin(d);
      const rx = so.x + (x | 0), ry = so.y + (y | 0);
      let child = 0;
      for (let i = d.kids.length - 1; i >= 0; i--) { const k = d.kids[i]; if (k.mapped && contains(k, rx, ry)) { child = k.id; break; } }
      return { x: rx - dd.x, y: ry - dd.y, child };
    },
    pointerWindow,
    /** The child of `w` holding the pointer, for XQueryPointer. */
    pointerChild(id) { const w = get(id) ?? root, p = pointerWindow(); return p !== w && isInferior(w, p) ? childToward(w, p) : 0; },

    // ---- input, as a device makes it
    /** The pointer moved to (x, y) on the root: crossings, then a MotionNotify. `relative`: DGA's deltas instead. */
    motion(x, y, extra = {}) {
      if ((x | 0) === pointer.x && (y | 0) === pointer.y) return;
      pointer.x = x | 0; pointer.y = y | 0;
      const w = pointerWindow();
      if (w !== sprite) { const from = sprite; sprite = w; enterLeave(from, w, NOTIFY.Normal); }
      pointerEvent(T.MotionNotify, motionFilter(), 0, extra);
    },
    /** XWarpPointer moves the pointer as the hand does: the same events. */
    warp(x, y) { api.motion(x, y); },
    /** XF86DGA's mouse: the motion is how far it went, in x/y and x_root/y_root, and the pointer stays. */
    relativeMotion(dx, dy, extra = {}) {
      const w = pointerEvent(T.MotionNotify, motionFilter(), 0, { ...extra, relative: [dx | 0, dy | 0] });
      return w;
    },
    button(b, down, extra = {}) {
      const bit = 1 << ((b | 0) - 1);
      if (down) {
        if (buttons & bit) return;
        const w = pointerEvent(T.ButtonPress, M.ButtonPress, b, extra);
        buttons |= bit;
        // the implicit grab of a ButtonPress some window took
        if (w && !grab) {
          grab = { win: w, owner: !!(maskOf(w) & M.OwnerGrabButton), mask: maskOf(w), implicit: true };
          enterLeave(sprite, grab.win, NOTIFY.Grab);
        }
      } else {
        if (!(buttons & bit)) return;
        pointerEvent(T.ButtonRelease, M.ButtonRelease, b, extra);
        buttons &= ~bit;
        if (grab && grab.implicit && !buttons) { const g = grab.win; grab = null; enterLeave(g, sprite, NOTIFY.Ungrab); }
      }
    },
    /** A key: to the focus, or under PointerRoot to the window the pointer is in, and up to the focus. */
    key(code, down, extra = {}) {
      const type = down ? T.KeyPress : T.KeyRelease, filter = down ? M.KeyPress : M.KeyRelease;
      if (kgrab) {
        if (kgrab.owner && propagateKey(type, filter, code, extra)) return;
        send(event(type, deviceFields(kgrab.win, sprite, type, code)), extra);
        return;
      }
      propagateKey(type, filter, code, extra);
    },
    grabPointer(id, owner, mask) {
      const w = get(id);
      if (!w || !viewable(w)) return 3;                  // GrabNotViewable
      const was = grab ? grab.win : sprite;
      grab = { win: w, owner: !!owner, mask: mask >>> 0, implicit: false };
      enterLeave(was, w, NOTIFY.Grab);
      return 0;
    },
    ungrabPointer() { if (!grab) return; const g = grab.win; grab = null; enterLeave(g, sprite, NOTIFY.Ungrab); },
    grabKeyboard(id, owner) { const w = get(id); if (!w || !viewable(w)) return 3; kgrab = { win: w, owner: !!owner }; return 0; },
    ungrabKeyboard() { kgrab = null; },
    focusIn(id, mode = 0, detail = 3) {
      const w = get(id);
      if (w && selected(w, M.FocusChange)) send(event(T.FocusIn, [[16, w.id], [20, mode], [24, detail]]), {});
    },
  };
  function propagateKey(type, filter, code, extra) {
    if (focus === 0) return null;                         // None: discarded
    const f = focus === POINTER_ROOT ? null : get(focus);
    const source = !f ? sprite : ancestorOrSelf(f, sprite) ? sprite : f;
    return propagate(source, type, filter, code, f, extra);
  }
  return api;
}
