// jni.js — the `android` environment's Java Native Interface: the JNIEnv and JavaVM a native library of an Android
// application is handed, for a library compiled by PRISM. What stands behind it is the application's Java side, kept
// out of here: either `java` and `fields` (its methods and fields by name, an application's adapter) or `vm`, a Java
// that runs -- the interface of MIRAGE's src/android/jni.js (vm.invoke, vm.get, vm.set), so one Java runtime can serve
// both hosts later.
//
// THE TABLES are read from <jni.h> itself (src/env/headers-android.js, AOSP's): each function's place is its place in
// struct JNINativeInterface (233, the first four reserved) and struct JNIInvokeInterface (8), so the order is the
// header's and not a list kept here. A function not written below throws by name when the library calls it.
//
// ARGUMENTS of the Call<Type>Method family come three ways: `...` (the call's variadic tail, which PRISM hands a
// function as a pointer after its named arguments: i386 slots, a float promoted to double, a char to int), V (a
// va_list, the same pointer) and A (an array of jvalue, 8 bytes each). Each is decoded by the method's signature.
//
// REFERENCES are small integers into one table, 0 being null; a class is its name, a method or field its class,
// name and signature. Local references are not dropped when a native method returns: a library that leaks them
// costs a table entry each, which no program here has made count.
//
//   installJni(M, { java, fields, vm })   -> M.jni: { env, vm, natives, ref, of, load(program), call(name, ...args) }
//     java:   { 'Class.method(sig)': (...args) => value } or { 'method': fn }: the static and instance methods it calls
//     fields: { 'Class.field': value } or { 'field': value }: what Get<Type>Field reads, and Set<Type>Field writes
//     vm:     { invoke(desc, args, done, park), get(cls, name, self), set(cls, name, self, v) }: a Java that runs instead
//     activity: the object SDL_AndroidGetActivity answers (its `class` names the activity's class)
import { ANDROID_HEADERS } from './headers-android.js';
import { guestOf } from '../runtime/guest.js';

/** The functions' names in a struct of <jni.h>, by place: `void* reserved0;` and `(*Name)(...)` entries in order. */
export function jniTable(tag) {
  const h = ANDROID_HEADERS['jni.h'], i = h.indexOf(`struct ${tag} {`);
  if (i < 0) throw new Error(`jni: no struct ${tag} in jni.h`);
  return [...h.slice(i, h.indexOf('};', i)).matchAll(/\(\*(\w+)\)|void\*\s+(reserved\d)/g)].map((m) => m[1] ?? m[2]);
}

/** Java's modified UTF-8 (a zero is two bytes, a character past FFFFh two surrogates of three bytes each). */
const toUtf = (s) => {
  const out = [];
  for (let k = 0; k < s.length; k++) {
    const c = s.charCodeAt(k);
    if (c >= 1 && c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
};
const fromUtf = (b) => {
  let s = '';
  for (let k = 0; k < b.length;) {
    const c = b[k];
    if (c < 0x80) { s += String.fromCharCode(c); k++; } else if (c < 0xe0) { s += String.fromCharCode(((c & 31) << 6) | (b[k + 1] & 63)); k += 2; } else if (c < 0xf0) { s += String.fromCharCode(((c & 15) << 12) | ((b[k + 1] & 63) << 6) | (b[k + 2] & 63)); k += 3; } else { s += String.fromCodePoint(((c & 7) << 18) | ((b[k + 1] & 63) << 12) | ((b[k + 2] & 63) << 6) | (b[k + 3] & 63)); k += 4; }
  }
  return s;
};
/** A signature's argument types: `(Ljava/lang/String;I)V` -> ['Ljava/lang/String;', 'I']; and its result type. */
const argTypes = (sig) => sig.slice(1, sig.indexOf(')')).match(/\[*(?:L[^;]*;|[A-Z])/g) ?? [];
const resultType = (sig) => sig.slice(sig.indexOf(')') + 1);
const KINDS = ['Object', 'Boolean', 'Byte', 'Char', 'Short', 'Int', 'Long', 'Float', 'Double', 'Void'];
const LETTER = { Object: 'L', Boolean: 'Z', Byte: 'B', Char: 'C', Short: 'S', Int: 'I', Long: 'J', Float: 'F', Double: 'D', Void: 'V' };

export function installJni(M, { java = {}, fields = {}, vm: running = null, activity = { class: 'org/libsdl/app/SDLActivity' } } = {}) {
  const G = guestOf(M);
  const refs = [null], of = (r) => refs[r >>> 0] ?? null;
  const ref = (o) => (o === null || o === undefined ? 0 : refs.push(o) - 1);
  const members = new Map();
  const member = (o) => { const k = `${o.cls}.${o.name}${o.sig}`; if (!members.has(k)) members.set(k, ref(o)); return members.get(k); };
  const classes = new Map(), classRef = (name) => { if (!classes.has(name)) classes.set(name, ref({ class: name })); return classes.get(name); };
  const nameOf = (r) => of(r)?.class ?? '';
  const str = (p) => { let e = p; while (G.get8(e)) e++; return fromUtf(G.copyIn(p, e - p)); };
  const natives = new Map();

  /** The arguments of `sig`: at `p`, in variadic slots (`a` false) or jvalues (`a` true). */
  const args = (sig, p, a) => argTypes(sig).map((t) => {
    const at = p;
    if (a) p += 8; else p += t === 'J' || t === 'D' || t === 'F' ? 8 : 4;
    switch (t) {
      case 'Z': return a ? G.get8(at) : G.get32(at) & 0xff;
      case 'B': return a ? G.gets8(at) : (G.get32(at) << 24) >> 24;
      case 'C': return a ? G.get16(at) : G.get32(at) & 0xffff;
      case 'S': return a ? G.gets16(at) : (G.get32(at) << 16) >> 16;
      case 'I': return G.gets32(at);
      case 'F': return a ? G.getf32(at) : G.getf64(at);
      case 'D': return G.getf64(at);
      case 'J': return BigInt.asIntN(64, G.get64(at));
      default: return of(G.get32(at));
    }
  });
  /** What a Java value is to the library: a reference for an object, a number otherwise (a jlong has no way back yet). */
  const answer = (t, v) => {
    if (t === 'V') return undefined;
    if (t[0] === 'L' || t[0] === '[') return ref(v);
    if (t === 'J') throw new Error('jni: a jlong result is not written');
    if (t === 'Z') return v ? 1 : 0;
    return typeof v === 'number' ? v : Number(v);
  };
  const lookup = (table, o) => table[`${o.cls}.${o.name}${o.sig ?? ''}`] ?? table[`${o.cls}.${o.name}`] ?? table[o.name];
  const invoke = (m, self, list) => {
    const o = of(m);
    if (!o?.sig) throw new Error('jni: a call through something that is not a method ID');
    if (running) {
      // MIRAGE's java.js answers through `done`, and may park the call when the method waits; PRISM's code cannot wait
      // in the middle of a C function, so a method that does not answer at once is refused by name.
      let got = false, value;
      const r = running.invoke({ cls: o.cls, name: o.name, sig: o.sig, self }, list, (v) => { got = true; value = v; return v; }, () => null);
      if (!got && r === undefined && resultType(o.sig) !== 'V') throw new Error(`jni: the Java method ${o.cls}.${o.name}${o.sig} waits, which a PRISM library cannot`);
      return answer(resultType(o.sig), got ? value : r);
    }
    const f = lookup(java, o);
    if (typeof f !== 'function') throw new Error(`jni: the application's Java method ${o.cls}.${o.name}${o.sig} is not made here`);
    return answer(resultType(o.sig), f(...list));
  };
  const readField = (f, self) => {
    const o = of(f);
    if (running) return running.get(o.cls, o.name, self);
    const v = lookup(fields, o);
    if (v === undefined) throw new Error(`jni: the application's field ${o.cls}.${o.name} is not made here`);
    return v;
  };
  const writeField = (f, self, v) => {
    const o = of(f);
    if (running) return running.set(o.cls, o.name, self, v);
    const k = [`${o.cls}.${o.name}`, o.name].find((n) => n in fields) ?? `${o.cls}.${o.name}`;
    fields[k] = v;
    return undefined;
  };

  // The functions written, by name; each gets the JNIEnv first, as the library passes it.
  const does = {
    GetVersion: () => 0x10006,
    FindClass: (e, n) => classRef(str(n)),
    GetObjectClass: (e, o) => classRef(running?.classOf?.(of(o)) ?? of(o)?.class ?? 'java/lang/Object'),
    NewGlobalRef: (e, r) => (r ? ref(of(r)) : 0), DeleteGlobalRef: () => undefined, DeleteLocalRef: () => undefined, NewLocalRef: (e, r) => (r ? ref(of(r)) : 0),
    IsSameObject: (e, a, b) => (of(a) === of(b) ? 1 : 0),
    PushLocalFrame: () => 0, PopLocalFrame: (e, r) => r, EnsureLocalCapacity: () => 0,
    ExceptionCheck: () => 0, ExceptionOccurred: () => 0, ExceptionClear: () => undefined, ExceptionDescribe: () => undefined,
    FatalError: (e, m) => { throw new Error(`jni: FatalError from the library: ${str(m)}`); },
    GetMethodID: (e, c, n, s) => member({ cls: nameOf(c), name: str(n), sig: str(s) }),
    GetStaticMethodID: (e, c, n, s) => member({ cls: nameOf(c), name: str(n), sig: str(s) }),
    GetFieldID: (e, c, n, s) => member({ cls: nameOf(c), name: str(n), sig: null, type: str(s) }),
    GetStaticFieldID: (e, c, n, s) => member({ cls: nameOf(c), name: str(n), sig: null, type: str(s) }),
    NewStringUTF: (e, p) => (p ? ref(str(p)) : 0),
    GetStringUTFLength: (e, r) => toUtf(String(of(r))).length,
    GetStringLength: (e, r) => String(of(r)).length,
    GetStringUTFChars: (e, r, copied) => {
      const b = toUtf(String(of(r))), p = G.malloc(b.length + 1);
      G.copyOut(p, Uint8Array.from([...b, 0]));
      if (copied) G.set8(copied, 1);
      return p;
    },
    ReleaseStringUTFChars: (e, r, p) => { G.free(p); },
    GetStringUTFRegion: (e, r, at, n, buf) => { G.copyOut(buf, Uint8Array.from([...toUtf(String(of(r)).slice(at, at + n)), 0])); },
    RegisterNatives: (e, c, list, n) => {
      for (let k = 0; k < n; k++) natives.set(str(G.get32(list + 12 * k)), { cls: nameOf(c), sig: str(G.get32(list + 12 * k + 4)), fn: G.get32(list + 12 * k + 8) });
      return 0;
    },
    UnregisterNatives: () => 0,
    GetJavaVM: (e, pp) => { G.set32(pp, vmPtr); return 0; },
  };
  for (const k of KINDS) {
    const t = LETTER[k];
    for (const [pre, stat] of [['Call', false], ['CallStatic', true]]) {
      // Call<K>Method(env, obj, mid, ...): the variadic pointer comes after the named arguments
      does[`${pre}${k}Method`] = (e, o, m, va) => invoke(m, stat ? null : of(o), args(of(m).sig, va, false));
      does[`${pre}${k}MethodV`] = (e, o, m, ap) => invoke(m, stat ? null : of(o), args(of(m).sig, ap, false));
      does[`${pre}${k}MethodA`] = (e, o, m, jv) => invoke(m, stat ? null : of(o), args(of(m).sig, jv, true));
    }
    if (k === 'Void') continue;
    for (const [pre, stat] of [['', false], ['Static', true]]) {
      does[`Get${pre}${k}Field`] = (e, o, f) => answer(t === 'L' ? 'Ljava/lang/Object;' : t, readField(f, stat ? null : of(o)));
      does[`Set${pre}${k}Field`] = (e, o, f, v) => writeField(f, stat ? null : of(o), t === 'L' ? of(v) : t === 'Z' ? (v ? 1 : 0) : v);
    }
  }

  const table = (names, impl) => {
    const t = G.malloc(4 * names.length), p = G.malloc(4);
    names.forEach((n, k) => {
      if (/^reserved\d$/.test(n)) { G.set32(t + 4 * k, 0); return; }
      const f = impl[n] ?? (() => { throw new Error(`jni: ${n} is called and not written yet`); });
      G.set32(t + 4 * k, G.entry(`jni$${n}`, (...a) => { const r = f(...a); return typeof r === 'number' ? r : r; }));
    });
    G.set32(p, t);
    return p;
  };
  const envPtr = table(jniTable('JNINativeInterface'), does);
  const vmPtr = table(jniTable('JNIInvokeInterface'), {
    GetEnv: (v, pp) => { G.set32(pp, envPtr); return 0; },
    AttachCurrentThread: (v, pp) => { G.set32(pp, envPtr); return 0; },
    AttachCurrentThreadAsDaemon: (v, pp) => { G.set32(pp, envPtr); return 0; },
    DetachCurrentThread: () => 0,
    DestroyJavaVM: () => 0,
  });

  M.jni = {
    env: envPtr, vm: vmPtr, natives, ref, of,
    /** The application's activity, as SDL_AndroidGetActivity hands it out (a fresh local reference each time). */
    activity,
    /**
     * A library has no main: what run() does before main is done here (each C++ unit's initialisers), then
     * JNI_OnLoad, as System.loadLibrary calls it. Returns the version it asks for, or 0 when it has none.
     */
    load(program) {
      const F = program.F;
      for (const name of Object.keys(F)) if (/(^|\$)__prism_cxx_init_/.test(name)) F[name]();
      return F.JNI_OnLoad ? F.JNI_OnLoad(vmPtr, 0) : 0;
    },
    /** A native method by its Java name, as Java calls it: the env and the class (static) or object first. */
    call(name, self, ...a) {
      const n = natives.get(name);
      if (!n) throw new Error(`jni: no native method ${name} registered`);
      return M.icall(n.fn, [envPtr, self ?? classRef(n.cls), ...a]);
    },
  };
  return M.jni;
}
