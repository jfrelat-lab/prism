// libc-oracles.mjs — build a C program against each real C library PRISM's shared libc (src/libc/) stands in for,
// run it, and return what it printed. One place for the harnesses gate-libc-scan.mjs (and, in time,
// gate-libc-format.mjs) ask:
//
//   glibc        the oracle container's (i386 Debian bookworm, glibc 2.36)
//   glibc-<rel>  prism-gcc:<rel>, a Debian i386 release with its own gcc and glibc (tools/oracle/gcc-images.sh):
//                potato (2.1.3) woody sarge etch lenny squeeze wheezy jessie stretch buster bullseye bookworm (2.36)
//   apple        this Mac's libSystem, through clang
//   msvcrt       Visual C++ 7.1's static libc.lib, its own cl under Wine (.oracle/msvc/wcl.sh)
//   ucrt         ucrtbase.dll 10.0.26624, loaded by a VC7.1 program under another name (the program says which)
//   watcom       Open Watcom 2.0's clib built for Linux 386 (oracle container)
//   borland      Borland C++ 3.1, large model, BCC in DOSBox-X, the program in QEMU on FreeDOS (tools/qemu-dos.mjs)
//   djgpp        DJGPP 2.05, its own gcc 9.3 in QEMU on FreeDOS, compile and run
//
//   const text = await libcRun('glibc-woody', source, { dir: '.oracle/libc-scan', name: 'scan' });
//
// Answers are cached (tools/ref-cache.mjs) on the source and what identifies the library. A library that is not
// here comes back as { missing: why }.
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { release } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bccRun, BC_DEFAULT } from './oracle-borland.mjs';
import { qemuDos, qemuDosMissing } from './qemu-dos.mjs';
import { up, sh, watcom } from './oracle.mjs';
import { refCached } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const UCRT_DLL = join(ROOT, '.oracle/ucrt/redist/tree/Program Files/Windows Kits/10/Redist/ucrt/DLLs/x86/ucrtbase.dll');
export const UCRT_NAME = 'ucrt26624.dll';
const DJ = resolve(process.env.PRISM_DJGPP ?? join(ROOT, '.oracle/djgpp'));
const DJGPP_ZIPS = ['djdev205', 'gcc930b', 'bnu2351b', 'csdpmi7b'];
export const GLIBC_RELEASES = ['potato', 'woody', 'sarge', 'etch', 'lenny', 'squeeze', 'wheezy', 'jessie', 'stretch', 'buster', 'bullseye', 'bookworm'];

const dockerHas = (img) => { try { execFileSync('docker', ['image', 'inspect', img], { stdio: 'ignore' }); return true; } catch { return false; } };

/** Why `lib` cannot run here, or null. */
export function libcMissing(lib) {
  if (lib.startsWith('glibc-')) return dockerHas(`prism-gcc:${lib.slice(6)}`) ? null : `no image prism-gcc:${lib.slice(6)} (tools/oracle/gcc-images.sh)`;
  if (lib === 'ucrt' && !existsSync(UCRT_DLL)) return `no ucrtbase.dll at ${UCRT_DLL}`;
  if (lib === 'msvcrt' || lib === 'ucrt') return existsSync(join(ROOT, '.oracle/msvc/wcl.sh')) ? null : 'no Visual C++ 7.1 in .oracle/msvc';
  if (lib === 'borland') return !existsSync(join(BC_DEFAULT, 'BIN', 'BCC.EXE')) ? `no Borland C++ 3.1 at ${BC_DEFAULT} (PRISM_BC)` : qemuDosMissing();
  if (lib === 'djgpp') return qemuDosMissing() ?? (DJGPP_ZIPS.every((z) => existsSync(join(DJ, 'dl', z, `${z}.zip`))) ? null : `no DJGPP archives in ${DJ}/dl (PRISM_DJGPP)`);
  if (lib === 'apple') return process.platform === 'darwin' ? null : 'not a Mac';
  return null;
}

const identity = (lib) =>
  lib.startsWith('glibc-') ? execFileSync('docker', ['image', 'inspect', '-f', '{{.Id}}', `prism-gcc:${lib.slice(6)}`], { encoding: 'utf8' }).trim()
  : lib === 'apple' ? release()
  : lib === 'ucrt' ? readFileSync(UCRT_DLL)
  : lib === 'borland' ? readFileSync(join(BC_DEFAULT, 'LIB', 'CL.LIB'))
  : lib === 'djgpp' ? DJGPP_ZIPS.map((z) => readFileSync(join(DJ, 'dl', z, `${z}.zip`)))
  : '';

/** Build and run `source` against `lib`; its stdout (CRLF made LF), or { missing } / throws on a build error. */
export async function libcRun(lib, source, { dir, name = 'prog', tag = 'libc-oracles' } = {}) {
  const missing = libcMissing(lib);
  if (missing) return { missing };
  const W = resolve(ROOT, dir);
  const got = await refCached([tag, lib, name, source, identity(lib)], async () => {
    mkdirSync(W, { recursive: true });
    const file = `${name}-${lib}`;
    writeFileSync(join(W, `${file}.c`), source);
    const rel = W.slice(join(ROOT, '.oracle').length + 1);
    if (lib === 'glibc' || lib === 'watcom') {
      up();
      const r = lib === 'glibc' ? sh(`cd /work/${rel} && gcc -O0 -w -o ${file} ${file}.c && ./${file}`)
        : watcom(`cd /work/${rel} && wcl386 -q -bt=linux -l=linux -ox ${file}.c -fe=${file}.elf && ./${file}.elf`);
      return r.code ? { error: r.stderr || r.stdout } : { text: r.stdout };
    }
    if (lib.startsWith('glibc-')) {
      try {
        return { text: execFileSync('docker', ['run', '--rm', '--platform', 'linux/386', '-v', `${W}:/w:ro`, `prism-gcc:${lib.slice(6)}`, 'sh', '-c',
          `cd /tmp && gcc -O0 -w -o p /w/${file}.c && ./p`], { encoding: 'latin1', maxBuffer: 1 << 27 }) };
      } catch (e) { return { error: `${e.stdout ?? ''}${e.stderr ?? ''}`.slice(0, 2000) }; }
    }
    if (lib === 'apple') return { text: execFileSync('sh', ['-c', `clang -O0 -w -o ${file} ${file}.c && ./${file}`], { cwd: W, encoding: 'latin1', maxBuffer: 1 << 27 }) };
    if (lib === 'msvcrt' || lib === 'ucrt') {
      if (lib === 'ucrt') copyFileSync(UCRT_DLL, join(W, UCRT_NAME));
      execFileSync(join(ROOT, '.oracle/msvc/wcl.sh'), [W, 'cl.exe', '/nologo', '/ML', '/O2', `${file}.c`, 'kernel32.lib'], { stdio: 'ignore' });
      execFileSync('sh', ['-c', `docker run --rm --platform linux/386 -v "${ROOT}/.oracle/msvc/winehi/winehi:/usr/lib/wine/winehi:ro" -v "${W}:/work" -w /work -e WINEDEBUG=-all -e WINEPREFIX=/tmp/wine -e WINELOADER=/usr/lib/wine/winehi prism-msvc-wine /usr/lib/wine/winehi ${file}.exe > ${file}.txt 2>/dev/null`], { cwd: W });
      return { text: readFileSync(join(W, `${file}.txt`), 'latin1') };
    }
    if (lib === 'borland') {
      const [o] = bccRun([{ name: 'PROG', source }], { options: ['-ml', '-f87', '-w-'], run: false });
      if (!o.exe) return { error: o.compileLog };
      const d = join(W, `${file}-dos`);
      rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true });
      copyFileSync(o.exe, join(d, 'PROG.EXE'));
      return { text: await qemuDos(d, ['PROG'], { seconds: 900 }) };
    }
    if (lib === 'djgpp') {
      const R = join(DJ, 'run');
      if (!existsSync(join(R, 'bin', 'gcc.exe'))) {
        mkdirSync(R, { recursive: true });
        for (const z of DJGPP_ZIPS) execFileSync('python3', ['-I', '-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', join(DJ, 'dl', z, `${z}.zip`), R]);
      }
      rmSync(join(R, 'w'), { recursive: true, force: true }); mkdirSync(join(R, 'w'));
      writeFileSync(join(R, 'w', 'prog.c'), source);
      const text = await qemuDos(R, ['redir -eo gcc -x c -O1 -w W/PROG.C -o W/PROG.EXE', 'W\\PROG.EXE'], { memory: 256, seconds: 1500,
        setup: ['SET DJGPP=D:\\DJGPP.ENV', 'SET PATH=D:\\BIN;%PATH%', 'SET TMPDIR=C:/TEMP', 'MD C:\\TEMP'] });
      return { text };
    }
    return { error: `libc-oracles: no library ${lib}` };
  });
  if (got.error) throw new Error(`${lib}: ${got.error}`);
  return got.text.replace(/\r\n/g, '\n');
}
