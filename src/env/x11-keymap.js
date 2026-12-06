// x11-keymap.js — the keyboard as XFree86 3.3 shows it to a client, and what Xlib makes of a key.
//
// The KEYMAP is XFree86 3.3's default one (XF86_SVGA, the "xfree86" keycodes: a PC scan code + 8,
// the keys behind an E0 prefix renumbered after the keypad), as `xmodmap -pke` and `-pm` print it on
// the real server -- read there by MIRAGE (its linux/xcontrib-1997 image, src/hle/x11-keys.js), the
// same data, not a guess. TRANSLATE and CHARS are Xlib's own rules (KeyBind.c: _XTranslateKey,
// _XTranslateKeySym, KeyCodetoKeySym, XConvertCase, XKeysymToKeycode's column-first search), written
// down from that source: what XLookupString, XKeycodeToKeysym and XLookupKeysym answer.

const MAP = '9:Escape,10:1 exclam,11:2 at,12:3 numbersign,13:4 dollar,14:5 percent,15:6 asciicircum,16:7 ampersand,17:8 asterisk,' +
  '18:9 parenleft,19:0 parenright,20:minus underscore,21:equal plus,22:BackSpace,23:Tab ISO_Left_Tab,24:q Q,25:w W,26:e E,27:r R,' +
  '28:t T,29:y Y,30:u U,31:i I,32:o O,33:p P,34:bracketleft braceleft,35:bracketright braceright,36:Return,37:Control_L,38:a A,39:s S,' +
  '40:d D,41:f F,42:g G,43:h H,44:j J,45:k K,46:l L,47:semicolon colon,48:apostrophe quotedbl,49:grave asciitilde,50:Shift_L,' +
  '51:backslash bar,52:z Z,53:x X,54:c C,55:v V,56:b B,57:n N,58:m M,59:comma less,60:period greater,61:slash question,62:Shift_R,' +
  '63:KP_Multiply,64:Alt_L Meta_L,65:space,66:Caps_Lock,67:F1,68:F2,69:F3,70:F4,71:F5,72:F6,73:F7,74:F8,75:F9,76:F10,' +
  '77:Num_Lock Pointer_EnableKeys,78:Scroll_Lock,79:KP_Home KP_7,80:KP_Up KP_8,81:KP_Prior KP_9,82:KP_Subtract,83:KP_Left KP_4,' +
  '84:KP_Begin KP_5,85:KP_Right KP_6,86:KP_Add,87:KP_End KP_1,88:KP_Down KP_2,89:KP_Next KP_3,90:KP_Insert KP_0,91:KP_Delete KP_Decimal,' +
  '95:F11,96:F12,97:Home,98:Up,99:Prior,100:Left,102:Right,103:End,104:Down,105:Next,106:Insert,107:Delete,108:KP_Enter,109:Control_R,' +
  '110:Pause Break,111:Print Execute,112:KP_Divide,113:Alt_R Meta_R';
// XDisplayKeycodes on that server; two keysyms a keycode (xmodmap -pke's columns).
export const MIN_KEYCODE = 8, MAX_KEYCODE = 134, PER_KEYCODE = 2;

// <X11/keysymdef.h>'s values for the names above; Latin-1's printable keysyms are their characters.
const PUNCT = { space: 0x20, exclam: 0x21, quotedbl: 0x22, numbersign: 0x23, dollar: 0x24, percent: 0x25, ampersand: 0x26, apostrophe: 0x27,
  parenleft: 0x28, parenright: 0x29, asterisk: 0x2a, plus: 0x2b, comma: 0x2c, minus: 0x2d, period: 0x2e, slash: 0x2f, colon: 0x3a,
  semicolon: 0x3b, less: 0x3c, equal: 0x3d, greater: 0x3e, question: 0x3f, at: 0x40, bracketleft: 0x5b, backslash: 0x5c,
  bracketright: 0x5d, asciicircum: 0x5e, underscore: 0x5f, grave: 0x60, braceleft: 0x7b, bar: 0x7c, braceright: 0x7d, asciitilde: 0x7e };
const FUNC = { BackSpace: 0xff08, Tab: 0xff09, Return: 0xff0d, Pause: 0xff13, Scroll_Lock: 0xff14, Escape: 0xff1b, Home: 0xff50, Left: 0xff51,
  Up: 0xff52, Right: 0xff53, Down: 0xff54, Prior: 0xff55, Next: 0xff56, End: 0xff57, Print: 0xff61, Execute: 0xff62, Insert: 0xff63,
  Break: 0xff6b, Num_Lock: 0xff7f, KP_Enter: 0xff8d, KP_Home: 0xff95, KP_Left: 0xff96, KP_Up: 0xff97, KP_Right: 0xff98, KP_Down: 0xff99,
  KP_Prior: 0xff9a, KP_Next: 0xff9b, KP_End: 0xff9c, KP_Begin: 0xff9d, KP_Insert: 0xff9e, KP_Delete: 0xff9f, KP_Multiply: 0xffaa,
  KP_Add: 0xffab, KP_Subtract: 0xffad, KP_Decimal: 0xffae, KP_Divide: 0xffaf, Shift_L: 0xffe1, Shift_R: 0xffe2, Control_L: 0xffe3,
  Control_R: 0xffe4, Caps_Lock: 0xffe5, Meta_L: 0xffe7, Meta_R: 0xffe8, Alt_L: 0xffe9, Alt_R: 0xffea, ISO_Left_Tab: 0xfe20,
  Pointer_EnableKeys: 0xfef9, Delete: 0xffff };
for (let i = 0; i < 10; i++) FUNC[`KP_${i}`] = 0xffb0 + i;
for (let i = 1; i <= 12; i++) FUNC[`F${i}`] = 0xffbd + i;
// keysymdef.h's other spellings of the same values (Page_Up is Prior), which XStringToKeysym takes too
const ALIAS = { Page_Up: 0xff55, Page_Down: 0xff56, KP_Page_Up: 0xff9a, KP_Page_Down: 0xff9b };

/** XStringToKeysym: a keysym's value by its name, or 0 (NoSymbol). */
export function keysymOf(name) {
  if (FUNC[name] !== undefined) return FUNC[name];
  if (PUNCT[name] !== undefined) return PUNCT[name];
  if (ALIAS[name] !== undefined) return ALIAS[name];
  return /^[0-9A-Za-z]$/.test(name) ? name.charCodeAt(0) : 0;
}
const NAMES = new Map();
for (const [k, v] of [...Object.entries(PUNCT), ...Object.entries(FUNC)]) NAMES.set(v, k);
/** XKeysymToString: a keysym's name, or null. */
export function keysymName(ks) {
  if (NAMES.has(ks)) return NAMES.get(ks);
  return (ks >= 0x30 && ks <= 0x39) || (ks >= 0x41 && ks <= 0x5a) || (ks >= 0x61 && ks <= 0x7a) ? String.fromCharCode(ks) : null;
}

/** keycode -> [column 0, column 1] keysyms. */
export const KEYMAP = new Map(MAP.split(',').map((e) => { const [k, names] = e.split(':'); return [+k, names.split(' ').map(keysymOf)]; }));
const syms = (code) => KEYMAP.get(code) ?? [0, 0];

// Modifier bits (X.h) and XFree86's modifier map (xmodmap -pm): shift, lock, control, mod1..mod5.
export const SHIFT = 1, LOCK = 2, CONTROL = 4, MOD1 = 8, MOD2 = 16;
export const MODMAP = [[50, 62], [66, 0], [37, 109], [64, 113], [77, 0], [0, 0], [0, 0], [78, 0]];

/** XConvertCase for Latin-1: [lower, upper]. */
export function convertCase(ks) {
  if (ks >= 0x41 && ks <= 0x5a) return [ks + 0x20, ks];
  if (ks >= 0x61 && ks <= 0x7a) return [ks, ks - 0x20];
  if ((ks >= 0xc0 && ks <= 0xde && ks !== 0xd7)) return [ks + 0x20, ks];
  if ((ks >= 0xe0 && ks <= 0xfe && ks !== 0xf7)) return [ks, ks - 0x20];
  return [ks, ks];
}

/** KeyCodetoKeySym: what XKeycodeToKeysym and XLookupKeysym answer for column `col`. */
export function keycodeToKeysym(code, col, map = syms) {
  const s = map(code);
  if (col < 2 && !s[col | 1]) {
    const [lower, upper] = convertCase(s[col & ~1] || 0);
    return !(col & 1) ? lower : upper === lower ? 0 : upper;
  }
  return s[col] || 0;
}
/** XKeysymToKeycode: the first keycode with it, searching column 0 across every keycode, then column 1. */
export function keysymToKeycode(ks, codes = [...KEYMAP.keys()], map = syms) {
  for (let col = 0; col < PER_KEYCODE; col++) for (const k of codes) if (keycodeToKeysym(k, col, map) === ks) return k;
  return 0;
}

const isKeypad = (ks) => ks >= 0xff80 && ks <= 0xffbd;
/*
 * _XTranslateKey with XFree86's modifier map: Num_Lock is mod2, Lock means Caps_Lock, no mode switch.
 * The keysym XLookupString reports for `code` under `state`.
 */
export function translateKey(code, state, map = syms) {
  const s = map(code), per = s[1] ? 2 : 1;
  let ks;
  if ((state & MOD2) && per > 1 && isKeypad(s[1])) ks = state & SHIFT ? s[0] : s[1];
  else if (!(state & SHIFT) && !(state & LOCK)) ks = per === 1 ? convertCase(s[0])[0] : s[0];
  else if (!(state & LOCK)) ks = per === 1 ? convertCase(s[0])[1] : s[1];
  else {
    let sym = per === 1 ? s[0] : s[1];
    let [lsym, usym] = convertCase(sym);
    if (!(state & SHIFT) && sym !== s[0] && (sym !== usym || lsym === usym)) [lsym, usym] = convertCase(s[0]);
    ks = usym;
  }
  return ks === 0xffffff ? 0 : ks;              // VoidSymbol
}
/** _XTranslateKeySym: the characters of `ks` under `state` (Control making control characters). */
export function keysymChars(ks, state) {
  const hi = (ks >>> 8) & 0xff;
  if (ks >>> 16 || !(hi === 0 || (hi === 0xff && ((ks >= 0xff08 && ks <= 0xff0b) || ks === 0xff0d || ks === 0xff1b || ks === 0xff80 ||
      ks === 0xff89 || ks === 0xff8d || (ks >= 0xffaa && ks <= 0xffb9) || ks === 0xffbd || ks === 0xffff)))) return [];
  let c = hi === 0xff ? ks & 0x7f : ks & 0xff;
  if (state & CONTROL) {
    if ((c >= 0x40 && c < 0x7f) || c === 0x20) c &= 0x1f;
    else if (c === 0x32) c = 0;
    else if (c >= 0x33 && c <= 0x37) c -= 0x33 - 0x1b;
    else if (c === 0x38) c = 0x7f;
    else if (c === 0x2f) c = 0x5f & 0x1f;
  }
  return [c];
}

/*
 * The keyboard's state as the server keeps it: the keys down, and the modifiers they make. XFree86's
 * keyboard driver makes Caps_Lock and Num_Lock LOCK: one is down from its first press until the
 * release that follows its second (what xev shows on that server: Lock is in the state of the second
 * press and of its release). `locking` names those keycodes; `modmap` is the modifier map.
 */
export function keyboardState({ modmap = MODMAP, locking = [66, 77] } = {}) {
  const down = new Uint8Array(32), lockSet = new Set(locking), modkey = new Map();
  modmap.forEach((keys, bit) => keys.forEach((k) => { if (k) modkey.set(k, 1 << bit); }));
  let locked = 0, unlock = 0;
  const isDown = (k) => (down[k >> 3] >> (k & 7)) & 1;
  return {
    down,
    mods() {
      let m = locked;
      for (const [k, bit] of modkey) if (!lockSet.has(k) && isDown(k)) m |= bit;
      return m;
    },
    update(code, pressed) {
      const bit = lockSet.has(code) ? modkey.get(code) ?? 0 : 0;
      if (pressed) {
        if (bit && !isDown(code)) { if (locked & bit) unlock |= bit; else locked |= bit; }
        down[code >> 3] |= 1 << (code & 7);
      } else {
        down[code >> 3] &= ~(1 << (code & 7));
        if (unlock & bit) { locked &= ~bit; unlock &= ~bit; }
      }
    },
  };
}
