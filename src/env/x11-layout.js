// x11-layout.js — where Xlib's structures put their fields, for an i386 program and for an x86-64 one.
//
// XLIB_I386 is XFree86 3.3's <X11/Xlib.h>, Xutil.h and extensions/XShm.h on i386 (ILP32), which is
// also what PRISM's own headers declare; XLIB_LP64 is Debian bookworm's on x86-64 (LP64: pointers,
// long and every XID 8 bytes). tools/gate-x11-abi.mjs compiles offsetof and sizeof for every entry
// with a real gcc against those headers (i386 in the oracle container, amd64 in tools/oracle64) and
// fails on any difference, including a field LONG below calls 8 bytes wide that is not.
//
// src/env/x11.js keeps its events as i386 XEvents, 96 bytes, whatever the program's width: an
// LP64 program's are converted at the edge (layoutOf(...).eventOut / eventIn), field by field.
export const XLIB_I386 = {
  // _XPrivDisplay: what ConnectionNumber, DefaultScreen, ScreenCount, QLength... read
  display: { size: 176, fd: 8, proto_major_version: 16, proto_minor_version: 20, vendor: 24, byte_order: 48, bitmap_unit: 52,
    bitmap_pad: 56, bitmap_bit_order: 60, nformats: 64, pixmap_format: 68, release: 76, qlen: 88, last_request_read: 92, request: 96,
    max_request_size: 116, display_name: 128, default_screen: 132, nscreens: 136, screens: 140, motion_buffer: 144,
    min_keycode: 152, max_keycode: 156, xdefaults: 172 },
  screen: { size: 80, display: 4, root: 8, width: 12, height: 16, mwidth: 20, mheight: 24, ndepths: 28, depths: 32, root_depth: 36,
    root_visual: 40, default_gc: 44, cmap: 48, white_pixel: 52, black_pixel: 56, max_maps: 60, min_maps: 64, backing_store: 68,
    save_unders: 72, root_input_mask: 76 },
  visual: { size: 32, visualid: 4, class: 8, red_mask: 12, green_mask: 16, blue_mask: 20, bits_per_rgb: 24, map_entries: 28 },
  depth: { size: 12, depth: 0, nvisuals: 4, visuals: 8 },
  screenFormat: { size: 16, depth: 4, bits_per_pixel: 8, scanline_pad: 12 },
  image: { size: 88, width: 0, height: 4, xoffset: 8, format: 12, data: 16, byte_order: 20, bitmap_unit: 24, bitmap_bit_order: 28,
    bitmap_pad: 32, depth: 36, bytes_per_line: 40, bits_per_pixel: 44, red_mask: 48, green_mask: 52, blue_mask: 56, obdata: 60,
    'f.create_image': 64, 'f.destroy_image': 68, 'f.get_pixel': 72, 'f.put_pixel': 76, 'f.sub_image': 80, 'f.add_pixel': 84 },
  visualInfo: { size: 40, visual: 0, visualid: 4, screen: 8, depth: 12, class: 16, red_mask: 20, green_mask: 24, blue_mask: 28,
    colormap_size: 32, bits_per_rgb: 36 },
  windowAttributes: { size: 92, x: 0, y: 4, width: 8, height: 12, border_width: 16, depth: 20, visual: 24, root: 28, class: 32,
    bit_gravity: 36, win_gravity: 40, backing_store: 44, backing_planes: 48, backing_pixel: 52, save_under: 56, colormap: 60,
    map_installed: 64, map_state: 68, all_event_masks: 72, your_event_mask: 76, do_not_propagate_mask: 80, override_redirect: 84,
    screen: 88 },
  setWindowAttributes: { size: 60, background_pixmap: 0, background_pixel: 4, border_pixmap: 8, border_pixel: 12, bit_gravity: 16,
    win_gravity: 20, backing_store: 24, backing_planes: 28, backing_pixel: 32, save_under: 36, event_mask: 40,
    do_not_propagate_mask: 44, override_redirect: 48, colormap: 52, cursor: 56 },
  windowChanges: { size: 28, x: 0, y: 4, width: 8, height: 12, border_width: 16, sibling: 20, stack_mode: 24 },
  color: { size: 12, pixel: 0, red: 4, green: 6, blue: 8, flags: 10, pad: 11 },
  shmSegmentInfo: { size: 16, shmseg: 0, shmid: 4, shmaddr: 8, readOnly: 12 },
  shmCompletionEvent: { size: 36, type: 0, serial: 4, send_event: 8, display: 12, drawable: 16, major_code: 20, minor_code: 24,
    shmseg: 28, offset: 32 },
  event: { size: 96, 'xany.type': 0, 'xany.serial': 4, 'xany.send_event': 8, 'xany.display': 12, 'xany.window': 16,
    'xkey.root': 20, 'xkey.subwindow': 24, 'xkey.time': 28, 'xkey.x': 32, 'xkey.y': 36, 'xkey.x_root': 40, 'xkey.y_root': 44,
    'xkey.state': 48, 'xkey.keycode': 52, 'xkey.same_screen': 56,
    'xbutton.root': 20, 'xbutton.subwindow': 24, 'xbutton.time': 28, 'xbutton.x': 32, 'xbutton.y': 36, 'xbutton.x_root': 40,
    'xbutton.y_root': 44, 'xbutton.state': 48, 'xbutton.button': 52, 'xbutton.same_screen': 56,
    'xmotion.root': 20, 'xmotion.subwindow': 24, 'xmotion.time': 28, 'xmotion.x': 32, 'xmotion.y': 36, 'xmotion.x_root': 40,
    'xmotion.y_root': 44, 'xmotion.state': 48, 'xmotion.is_hint': 52, 'xmotion.same_screen': 56,
    'xcrossing.root': 20, 'xcrossing.subwindow': 24, 'xcrossing.time': 28, 'xcrossing.x': 32, 'xcrossing.y': 36,
    'xcrossing.x_root': 40, 'xcrossing.y_root': 44, 'xcrossing.mode': 48, 'xcrossing.detail': 52, 'xcrossing.same_screen': 56,
    'xcrossing.focus': 60, 'xcrossing.state': 64,
    'xfocus.mode': 20, 'xfocus.detail': 24, 'xkeymap.key_vector': 20,
    'xexpose.x': 20, 'xexpose.y': 24, 'xexpose.width': 28, 'xexpose.height': 32, 'xexpose.count': 36,
    'xcreatewindow.parent': 16, 'xcreatewindow.window': 20, 'xcreatewindow.x': 24, 'xcreatewindow.y': 28,
    'xcreatewindow.width': 32, 'xcreatewindow.height': 36, 'xcreatewindow.border_width': 40, 'xcreatewindow.override_redirect': 44,
    'xdestroywindow.event': 16, 'xdestroywindow.window': 20,
    'xunmap.event': 16, 'xunmap.window': 20, 'xunmap.from_configure': 24,
    'xmap.event': 16, 'xmap.window': 20, 'xmap.override_redirect': 24,
    'xreparent.event': 16, 'xreparent.window': 20, 'xreparent.parent': 24, 'xreparent.x': 28, 'xreparent.y': 32,
    'xreparent.override_redirect': 36,
    'xconfigure.event': 16, 'xconfigure.window': 20, 'xconfigure.x': 24, 'xconfigure.y': 28, 'xconfigure.width': 32,
    'xconfigure.height': 36, 'xconfigure.border_width': 40, 'xconfigure.above': 44, 'xconfigure.override_redirect': 48,
    'xproperty.atom': 20, 'xproperty.time': 24, 'xproperty.state': 28,
    'xselection.requestor': 16, 'xselection.selection': 20, 'xselection.target': 24, 'xselection.property': 28,
    'xselection.time': 32,
    'xclient.message_type': 20, 'xclient.format': 24, 'xclient.data': 28,
    'xmapping.request': 20, 'xmapping.first_keycode': 24, 'xmapping.count': 28 },
};

export const XLIB_LP64 = {
  display: { size: 296, fd: 16, proto_major_version: 24, proto_minor_version: 28, vendor: 32, byte_order: 80, bitmap_unit: 84,
    bitmap_pad: 88, bitmap_bit_order: 92, nformats: 96, pixmap_format: 104, release: 116, qlen: 136, last_request_read: 144,
    request: 152, max_request_size: 192, display_name: 216, default_screen: 224, nscreens: 228, screens: 232, motion_buffer: 240,
    min_keycode: 256, max_keycode: 260, xdefaults: 288 },
  screen: { size: 128, display: 8, root: 16, width: 24, height: 28, mwidth: 32, mheight: 36, ndepths: 40, depths: 48,
    root_depth: 56, root_visual: 64, default_gc: 72, cmap: 80, white_pixel: 88, black_pixel: 96, max_maps: 104, min_maps: 108,
    backing_store: 112, save_unders: 116, root_input_mask: 120 },
  visual: { size: 56, visualid: 8, class: 16, red_mask: 24, green_mask: 32, blue_mask: 40, bits_per_rgb: 48, map_entries: 52 },
  depth: { size: 16, depth: 0, nvisuals: 4, visuals: 8 },
  screenFormat: { size: 24, depth: 8, bits_per_pixel: 12, scanline_pad: 16 },
  image: { size: 136, width: 0, height: 4, xoffset: 8, format: 12, data: 16, byte_order: 24, bitmap_unit: 28,
    bitmap_bit_order: 32, bitmap_pad: 36, depth: 40, bytes_per_line: 44, bits_per_pixel: 48, red_mask: 56, green_mask: 64,
    blue_mask: 72, obdata: 80, 'f.create_image': 88, 'f.destroy_image': 96, 'f.get_pixel': 104, 'f.put_pixel': 112,
    'f.sub_image': 120, 'f.add_pixel': 128 },
  visualInfo: { size: 64, visual: 0, visualid: 8, screen: 16, depth: 20, class: 24, red_mask: 32, green_mask: 40, blue_mask: 48,
    colormap_size: 56, bits_per_rgb: 60 },
  windowAttributes: { size: 136, x: 0, y: 4, width: 8, height: 12, border_width: 16, depth: 20, visual: 24, root: 32, class: 40,
    bit_gravity: 44, win_gravity: 48, backing_store: 52, backing_planes: 56, backing_pixel: 64, save_under: 72, colormap: 80,
    map_installed: 88, map_state: 92, all_event_masks: 96, your_event_mask: 104, do_not_propagate_mask: 112,
    override_redirect: 120, screen: 128 },
  setWindowAttributes: { size: 112, background_pixmap: 0, background_pixel: 8, border_pixmap: 16, border_pixel: 24,
    bit_gravity: 32, win_gravity: 36, backing_store: 40, backing_planes: 48, backing_pixel: 56, save_under: 64, event_mask: 72,
    do_not_propagate_mask: 80, override_redirect: 88, colormap: 96, cursor: 104 },
  windowChanges: { size: 40, x: 0, y: 4, width: 8, height: 12, border_width: 16, sibling: 24, stack_mode: 32 },
  color: { size: 16, pixel: 0, red: 8, green: 10, blue: 12, flags: 14, pad: 15 },
  shmSegmentInfo: { size: 32, shmseg: 0, shmid: 8, shmaddr: 16, readOnly: 24 },
  shmCompletionEvent: { size: 64, type: 0, serial: 8, send_event: 16, display: 24, drawable: 32, major_code: 40, minor_code: 44,
    shmseg: 48, offset: 56 },
  event: { size: 192, 'xany.type': 0, 'xany.serial': 8, 'xany.send_event': 16, 'xany.display': 24, 'xany.window': 32,
    'xkey.root': 40, 'xkey.subwindow': 48, 'xkey.time': 56, 'xkey.x': 64, 'xkey.y': 68, 'xkey.x_root': 72, 'xkey.y_root': 76,
    'xkey.state': 80, 'xkey.keycode': 84, 'xkey.same_screen': 88,
    'xbutton.root': 40, 'xbutton.subwindow': 48, 'xbutton.time': 56, 'xbutton.x': 64, 'xbutton.y': 68, 'xbutton.x_root': 72,
    'xbutton.y_root': 76, 'xbutton.state': 80, 'xbutton.button': 84, 'xbutton.same_screen': 88,
    'xmotion.root': 40, 'xmotion.subwindow': 48, 'xmotion.time': 56, 'xmotion.x': 64, 'xmotion.y': 68, 'xmotion.x_root': 72,
    'xmotion.y_root': 76, 'xmotion.state': 80, 'xmotion.is_hint': 84, 'xmotion.same_screen': 88,
    'xcrossing.root': 40, 'xcrossing.subwindow': 48, 'xcrossing.time': 56, 'xcrossing.x': 64, 'xcrossing.y': 68,
    'xcrossing.x_root': 72, 'xcrossing.y_root': 76, 'xcrossing.mode': 80, 'xcrossing.detail': 84, 'xcrossing.same_screen': 88,
    'xcrossing.focus': 92, 'xcrossing.state': 96,
    'xfocus.mode': 40, 'xfocus.detail': 44, 'xkeymap.key_vector': 40,
    'xexpose.x': 40, 'xexpose.y': 44, 'xexpose.width': 48, 'xexpose.height': 52, 'xexpose.count': 56,
    'xcreatewindow.parent': 32, 'xcreatewindow.window': 40, 'xcreatewindow.x': 48, 'xcreatewindow.y': 52,
    'xcreatewindow.width': 56, 'xcreatewindow.height': 60, 'xcreatewindow.border_width': 64, 'xcreatewindow.override_redirect': 68,
    'xdestroywindow.event': 32, 'xdestroywindow.window': 40,
    'xunmap.event': 32, 'xunmap.window': 40, 'xunmap.from_configure': 48,
    'xmap.event': 32, 'xmap.window': 40, 'xmap.override_redirect': 48,
    'xreparent.event': 32, 'xreparent.window': 40, 'xreparent.parent': 48, 'xreparent.x': 56, 'xreparent.y': 60,
    'xreparent.override_redirect': 64,
    'xconfigure.event': 32, 'xconfigure.window': 40, 'xconfigure.x': 48, 'xconfigure.y': 52, 'xconfigure.width': 56,
    'xconfigure.height': 60, 'xconfigure.border_width': 64, 'xconfigure.above': 72, 'xconfigure.override_redirect': 80,
    'xproperty.atom': 40, 'xproperty.time': 48, 'xproperty.state': 56,
    'xselection.requestor': 32, 'xselection.selection': 40, 'xselection.target': 48, 'xselection.property': 56,
    'xselection.time': 64,
    'xclient.message_type': 40, 'xclient.format': 48, 'xclient.data': 56,
    'xmapping.request': 40, 'xmapping.first_keycode': 44, 'xmapping.count': 48 },
};

/*
 * The fields that are a pointer, a long or an XID: 4 bytes on i386, 8 on x86-64. Every other field is
 * an int (or a Bool), but for SIZES' -- the same on both.
 */
const words = (s) => s.split(' ');
export const LONG = {
  display: words('vendor pixmap_format last_request_read request display_name screens motion_buffer xdefaults'),
  screen: words('display root depths root_visual default_gc cmap white_pixel black_pixel root_input_mask'),
  visual: words('visualid red_mask green_mask blue_mask'),
  depth: words('visuals'),
  screenFormat: [],
  image: words('data red_mask green_mask blue_mask obdata f.create_image f.destroy_image f.get_pixel f.put_pixel f.sub_image f.add_pixel'),
  visualInfo: words('visual visualid red_mask green_mask blue_mask'),
  windowAttributes: words('visual root backing_planes backing_pixel colormap all_event_masks your_event_mask do_not_propagate_mask screen'),
  setWindowAttributes: words('background_pixmap background_pixel border_pixmap border_pixel backing_planes backing_pixel event_mask do_not_propagate_mask colormap cursor'),
  windowChanges: words('sibling'),
  color: words('pixel'),
  shmSegmentInfo: words('shmseg shmaddr'),
  shmCompletionEvent: words('serial display drawable shmseg offset'),
  event: words('xany.serial xany.display xany.window ' +
    'xkey.root xkey.subwindow xkey.time xbutton.root xbutton.subwindow xbutton.time xmotion.root xmotion.subwindow xmotion.time ' +
    'xcrossing.root xcrossing.subwindow xcrossing.time xcreatewindow.parent xcreatewindow.window ' +
    'xdestroywindow.event xdestroywindow.window xunmap.event xunmap.window xmap.event xmap.window ' +
    'xreparent.event xreparent.window xreparent.parent xconfigure.event xconfigure.window xconfigure.above ' +
    'xproperty.atom xproperty.time xselection.requestor xselection.selection xselection.target xselection.property ' +
    'xselection.time xclient.message_type'),
};
// Fields that are neither an int nor a LONG: their size in bytes, on both widths (xclient.data excepted: 20 bytes, or 5 longs).
export const SIZES = { 'color.red': 2, 'color.green': 2, 'color.blue': 2, 'color.flags': 1, 'color.pad': 1,
  'event.xmotion.is_hint': 1, 'event.xkeymap.key_vector': 32, 'event.xclient.data': 20 };

// Which arm of the XEvent union an event type is read through.
const ARM = { 2: 'xkey', 3: 'xkey', 4: 'xbutton', 5: 'xbutton', 6: 'xmotion', 7: 'xcrossing', 8: 'xcrossing', 9: 'xfocus',
  10: 'xfocus', 11: 'xkeymap', 12: 'xexpose', 16: 'xcreatewindow', 17: 'xdestroywindow', 18: 'xunmap', 19: 'xmap',
  21: 'xreparent', 22: 'xconfigure', 28: 'xproperty', 31: 'xselection', 33: 'xclient', 34: 'xmapping' };
const ARM_FIELDS = {};
for (const k of Object.keys(XLIB_I386.event)) { const [arm, f] = k.split('.'); if (f) (ARM_FIELDS[arm] ??= []).push(f); }

/*
 * A layout by name ('i386', the default, or 'lp64'): its table, its word size, and the moves between
 * this file's i386 events and the program's. `shmEvent` is MIT-SHM's ShmCompletion type, which has a
 * structure of its own.
 */
export function layoutOf(name = 'i386', { shmEvent = -1 } = {}) {
  const lp64 = name === 'lp64';
  if (!lp64 && name !== 'i386') throw new Error(`x11: no layout '${name}' (i386 or lp64)`);
  const L = lp64 ? XLIB_LP64 : XLIB_I386;
  const long = Object.fromEntries(Object.entries(LONG).map(([s, f]) => [s, new Set(f)]));
  const sizeOf = (s, f, wide) => SIZES[`${s}.${f}`] ?? (long[s].has(f) ? (wide ? 8 : 4) : 4);
  // A value into a field: a LONG gets its upper half cleared on x86-64, since the memory may hold anything.
  function put(dv, base, s, f, v) {
    const at = base + L[s][f], n = sizeOf(s, f, lp64);
    if (n === 2) dv.setUint16(at, v & 0xffff, true);
    else if (n === 1) dv.setUint8(at, v & 0xff);
    else { dv.setUint32(at, v >>> 0, true); if (n === 8) dv.setUint32(at + 4, 0, true); }
  }
  // A field's value; a LONG's low 32 bits, which hold any address or XID a 32-bit server hands out.
  function get(dv, base, s, f) {
    const at = base + L[s][f], n = sizeOf(s, f, lp64);
    return n === 2 ? dv.getUint16(at, true) : n === 1 ? dv.getUint8(at) : dv.getUint32(at, true);
  }
  // A pointer-sized cell (an out-parameter Window*, Atom*, KeySym*, or an array element).
  const word = lp64 ? 8 : 4;
  const putWord = (dv, at, v) => { dv.setUint32(at, v >>> 0, true); if (lp64) dv.setUint32(at + 4, 0, true); };
  const getWord = (dv, at) => dv.getUint32(at, true);

  function convert(src, from, dst, to, type) {
    const sv = new DataView(src.buffer, src.byteOffset, src.byteLength), dvv = new DataView(dst.buffer, dst.byteOffset, dst.byteLength);
    const s = type === shmEvent ? 'shmCompletionEvent' : 'event';
    const fields = s === 'shmCompletionEvent' ? Object.keys(from.shmCompletionEvent).filter((f) => f !== 'size')
      : ['xany.type', 'xany.serial', 'xany.send_event', 'xany.display', 'xany.window', ...(ARM_FIELDS[ARM[type]] ?? []).map((f) => `${ARM[type]}.${f}`)];
    for (const f of fields) {
      const a = from[s][f], b = to[s][f];
      if (f === 'xclient.data') {
        const format = sv.getInt32(from.event['xclient.format'], true);
        if (format === 32) for (let i = 0; i < 5; i++) {
          const lo = sv.getUint32(a + i * (from === XLIB_LP64 ? 8 : 4), true);
          dvv.setUint32(b + i * (to === XLIB_LP64 ? 8 : 4), lo, true);
          if (to === XLIB_LP64) dvv.setUint32(b + i * 8 + 4, (lo | 0) < 0 ? -1 : 0, true);   // data.l is a signed long
        }
        else dst.set(src.subarray(a, a + 20), b);
        continue;
      }
      const n = SIZES[`${s}.${f}`] ?? 4;
      if (n === 4) dvv.setUint32(b, sv.getUint32(a, true), true);
      else dst.set(src.subarray(a, a + n), b);
    }
  }
  return {
    name: lp64 ? 'lp64' : 'i386', L, word, put, get, putWord, getWord,
    // An i386 event (96 bytes) as the program lays it out.
    eventOut: lp64 ? (raw) => { const out = new Uint8Array(L.event.size); convert(raw, XLIB_I386, out, L, new DataView(raw.buffer, raw.byteOffset).getInt32(0, true) & 0x7f); return out; } : (raw) => raw,
    // The program's event (L.event.size bytes) as an i386 one.
    eventIn: lp64 ? (bytes) => { const raw = new Uint8Array(96); convert(bytes, L, raw, XLIB_I386, new DataView(bytes.buffer, bytes.byteOffset).getInt32(0, true) & 0x7f); return raw; } : (bytes) => bytes,
  };
}
