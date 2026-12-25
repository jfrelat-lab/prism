// gate-trace.mjs — loaded into a gate, and the Node processes it starts, by tools/gates.mjs --index: notes the WebGL
// calls the gate makes and the source files its pages load, in $PRISM_GATE_TRACE. V8 notes the functions (NODE_V8_COVERAGE).
//
// The pages are reached through the servers the gates serve them with: every HTML answer gets a script, first, that
// wraps the contexts' methods and says each name once.
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.env.PRISM_GATE_TRACE;
if (DIR) {
  const out = join(DIR, `calls-${process.pid}`), said = new Set();
  const say = (l) => { if (!said.has(l)) { said.add(l); appendFileSync(out, l + '\n'); } };
  globalThis.PRISM_GATE_CALL = (n) => say(`gl ${n}`);               // gl-recorder.mjs, a context in Node
  const SCRIPT = `<script>(() => { const said = new Set(); let fresh = [];
  const tell = () => { if (fresh.length) navigator.sendBeacon('/__gate_call/' + fresh.join()); fresh = []; };
  for (const C of [self.WebGL2RenderingContext, self.WebGLRenderingContext]) if (C) for (const n of Object.getOwnPropertyNames(C.prototype)) {
    const d = Object.getOwnPropertyDescriptor(C.prototype, n); if (typeof d.value !== 'function' || n === 'constructor') continue;
    C.prototype[n] = function (...a) { if (!said.has(n)) { said.add(n); if (!fresh.length) setTimeout(tell); fresh.push(n); } return d.value.apply(this, a); };
  } })()</script>`;
  const create = http.createServer;
  http.createServer = (...args) => {
    const k = args.findIndex((a) => typeof a === 'function'); if (k < 0) return create(...args);
    const handler = args[k];
    args[k] = (req, res) => {
      const path = decodeURIComponent((req.url ?? '').split('?')[0]);
      if (path.startsWith('/__gate_call/')) { for (const n of path.slice(13).split(',')) say(`gl ${n}`); req.resume(); res.writeHead(204); return void res.end(); }
      const m = path.match(/\/((?:src|tools)\/.*\.m?js)$/); if (m) say(`page ${m[1]}`);
      const end = res.end.bind(res), head = res.writeHead.bind(res); let held = null, first = true;
      res.writeHead = (...h) => { held = h; return res; };
      const send = () => { res.writeHead = head; if (held) { head(...held); held = null; } };      // Node's own end() calls writeHead where nobody did
      const write = res.write.bind(res); res.write = (...w) => { send(); first = false; return write(...w); };
      res.end = (body, ...rest) => {
        const s = first && body && typeof body !== 'function' ? Buffer.from(body).subarray(0, 200).toString('latin1') : '';
        if (/^\s*<!doctype html|^\s*<html/i.test(s)) {
          const t = Buffer.from(body).toString('utf8');
          body = /<!doctype[^>]*>/i.test(t) ? t.replace(/<!doctype[^>]*>/i, (d) => d + SCRIPT) : SCRIPT + t;
          if (held) for (const h of held) if (h && typeof h === 'object') for (const n of Object.keys(h)) if (/^content-length$/i.test(n)) delete h[n];
          res.removeHeader('content-length');
        }
        send(); return end(body, ...rest);
      };
      return handler(req, res);
    };
    return create(...args);
  };
  syncBuiltinESMExports();
}
