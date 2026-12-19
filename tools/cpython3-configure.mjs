// cpython3-configure.mjs — what CPython 3.15.2's `python` links, as its own configure and Makefile say, written as
// the target (targets/cpython3.json) and the files the build generates (corpus/Python-3.15.2-generated).
//
//   node tools/cpython3-configure.mjs           configure and build in the oracle, then write both
//   node tools/cpython3-configure.mjs --reuse   read the last build's logs, without running it again
//
// The interpreter is built once, for real, in the i386 oracle container on a copy under .oracle/py315: its link
// line names the units, its compile lines their defines, and the build writes what PRISM does not run at build
// time -- pyconfig.h, Modules/config.c and the frozen modules that Programs/_freeze_module and _bootstrap_python
// make from Lib/. mimalloc and computed gotos are configured out; the modules are Setup.bootstrap's, built in.
// The make target is python.exe: configure names it so on a case-insensitive disk, where `python` is Python/.
import { writeFileSync, readFileSync, rmSync, existsSync, mkdirSync, cpSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = 'Python-3.15.2', GEN = 'Python-3.15.2-generated', WORK = join(ROOT, '.oracle/py315');
// pyconfig.h is configure's but for UNDEFINED: what it found in gcc or glibc that PRISM is not -- a header PRISM
// does not have, or a function its headers do not declare. CPython has its own way without each.
// X87_DOUBLE_ROUNDING is gcc's i386 x87 unit; PRISM's doubles are JavaScript's, rounded once, so repr is the short one.
const UNDEFINED = `
  HAVE_SIGALTSTACK HAVE_EXECINFO_H HAVE_DLADDR HAVE_DLADDR1 HAVE_DL_ITERATE_PHDR HAVE_LINK_H HAVE_PROCESS_VM_READV
  HAVE_WAITID X87_DOUBLE_ROUNDING HAVE_DECL_PR_SET_VMA_ANON_NAME _Py_HAVE_PR_SET_VMA_ANON_NAME HAVE_ASM_TYPES_H HAVE_CURSES_H HAVE_LINUX_AUXVEC_H HAVE_LINUX_CAN_BCM_H HAVE_LINUX_CAN_H
  HAVE_LINUX_CAN_ISOTP_H HAVE_LINUX_CAN_J1939_H HAVE_LINUX_CAN_RAW_H HAVE_LINUX_FS_H HAVE_LINUX_LIMITS_H
  HAVE_LINUX_MEMFD_H HAVE_LINUX_NETFILTER_IPV4_H HAVE_LINUX_NETLINK_H HAVE_LINUX_QRTR_H HAVE_LINUX_RANDOM_H
  HAVE_LINUX_SCHED_H HAVE_LINUX_TIPC_H HAVE_LINUX_VM_SOCKETS_H HAVE_LINUX_WAIT_H HAVE_NCURSESW_CURSES_H
  HAVE_NCURSESW_NCURSES_H HAVE_NCURSESW_PANEL_H HAVE_NCURSES_H HAVE_NETPACKET_PACKET_H HAVE_NET_ETHERNET_H
  HAVE_PANEL_H HAVE_SCHED_H HAVE_SHADOW_H HAVE_SPAWN_H HAVE_SYS_AUXV_H HAVE_SYS_EPOLL_H HAVE_SYS_EVENTFD_H
  HAVE_SYS_PIDFD_H HAVE_SYS_SENDFILE_H HAVE_SYS_SOUNDCARD_H HAVE_SYS_SYSCALL_H HAVE_SYS_TIMERFD_H HAVE_SYS_XATTR_H
  HAVE_TERM_H HAVE_UTMP_H HAVE_UUID_H HAVE_ACCEPT4 HAVE_BACKTRACE HAVE_CLEARENV HAVE_CLOCK_GETRES HAVE_CLOCK_NANOSLEEP
  HAVE_CLOCK_SETTIME HAVE_CLOSEFROM HAVE_CLOSE_RANGE HAVE_COMPUTED_GOTOS HAVE_COPY_FILE_RANGE HAVE_CURSES_ESCDELAY
  HAVE_CURSES_FILTER HAVE_CURSES_GETMOUSE HAVE_CURSES_HAS_KEY HAVE_CURSES_IMMEDOK HAVE_CURSES_IS_PAD
  HAVE_CURSES_IS_TERM_RESIZED HAVE_CURSES_RESIZETERM HAVE_CURSES_RESIZE_TERM HAVE_CURSES_SET_ESCDELAY
  HAVE_CURSES_SET_TABSIZE HAVE_CURSES_SYNCOK HAVE_CURSES_TABSIZE HAVE_CURSES_TYPEAHEAD HAVE_CURSES_USE_ENV
  HAVE_CURSES_WCHGAT HAVE_DEV_PTMX HAVE_DIRFD HAVE_DUP3 HAVE_EPOLL HAVE_EPOLL_CREATE1 HAVE_ERF HAVE_ERFC HAVE_EVENTFD
  HAVE_FACCESSAT HAVE_FCHMODAT HAVE_FCHOWNAT HAVE_FDOPENDIR HAVE_FEXECVE HAVE_FFI_CLOSURE_ALLOC HAVE_FFI_PREP_CIF_VAR
  HAVE_FFI_PREP_CLOSURE_LOC HAVE_FSTATAT HAVE_FUTIMENS HAVE_FUTIMES HAVE_FUTIMESAT HAVE_GCC_ASM_FOR_X87 HAVE_GETGRENT
  HAVE_GETGRGID_R HAVE_GETGRNAM_R HAVE_GETGROUPLIST HAVE_GETLOGIN_R HAVE_GETPROTOBYNAME HAVE_GETRANDOM_SYSCALL
  HAVE_GETRESGID HAVE_GETRESUID HAVE_GETSERVBYPORT HAVE_GETSPENT HAVE_GETSPNAM HAVE_GRANTPT HAVE_HSTRERROR
  HAVE_HTOLE64 HAVE_IF_NAMEINDEX HAVE_LINKAT HAVE_LINUX_CAN_RAW_FD_FRAMES HAVE_LINUX_CAN_RAW_JOIN_FILTERS HAVE_LOCKF
  HAVE_LOGIN_TTY HAVE_LUTIMES HAVE_MADVISE HAVE_MEMFD_CREATE HAVE_MEMRCHR HAVE_MKDIRAT HAVE_MKFIFOAT HAVE_MKNODAT
  HAVE_NCURSESW HAVE_OPENAT HAVE_PANELW HAVE_PIPE2 HAVE_POSIX_FADVISE HAVE_POSIX_FALLOCATE HAVE_POSIX_OPENPT
  HAVE_POSIX_SPAWN HAVE_POSIX_SPAWNP HAVE_POSIX_SPAWN_FILE_ACTIONS_ADDCLOSEFROM_NP HAVE_PPOLL HAVE_PREADV HAVE_PREADV2
  HAVE_PRLIMIT HAVE_PTHREAD_CONDATTR_SETCLOCK HAVE_PTHREAD_GETATTR_NP HAVE_PTHREAD_GETCPUCLOCKID
  HAVE_PTHREAD_GETNAME_NP HAVE_PTHREAD_KILL HAVE_PTHREAD_SETNAME_NP HAVE_PTHREAD_SIGMASK HAVE_PTSNAME HAVE_PTSNAME_R
  HAVE_PWRITEV HAVE_PWRITEV2 HAVE_READLINKAT HAVE_RENAMEAT HAVE_RL_APPEND_HISTORY HAVE_RL_CATCH_SIGNAL
  HAVE_RL_COMPDISP_FUNC_T HAVE_RL_COMPLETION_APPEND_CHARACTER HAVE_RL_COMPLETION_DISPLAY_MATCHES_HOOK
  HAVE_RL_COMPLETION_MATCHES HAVE_RL_COMPLETION_SUPPRESS_APPEND HAVE_RL_PRE_INPUT_HOOK HAVE_RL_RESIZE_TERMINAL
  HAVE_SCHED_GET_PRIORITY_MAX HAVE_SCHED_RR_GET_INTERVAL HAVE_SCHED_SETAFFINITY HAVE_SCHED_SETPARAM
  HAVE_SCHED_SETSCHEDULER HAVE_SEM_CLOCKWAIT HAVE_SEM_GETVALUE HAVE_SEM_OPEN HAVE_SEM_TIMEDWAIT HAVE_SEM_UNLINK
  HAVE_SENDFILE HAVE_SETHOSTNAME HAVE_SETNS HAVE_SETRESGID HAVE_SETRESUID HAVE_SHM_OPEN HAVE_SHM_UNLINK
  HAVE_SIGINFO_T_SI_BAND HAVE_SIGINTERRUPT HAVE_SIGPENDING HAVE_SIGRELSE HAVE_SIGTIMEDWAIT HAVE_SIGWAIT
  HAVE_SIGWAITINFO HAVE_SOCKADDR_ALG HAVE_SPLICE HAVE_STATX HAVE_STRSIGNAL HAVE_STRUCT_STATX_STX_DIO_MEM_ALIGN
  HAVE_STRUCT_STATX_STX_MNT_ID HAVE_SYMLINKAT HAVE_SYNC HAVE_TIMEGM HAVE_TIMERFD_CREATE HAVE_TRUNCATE HAVE_TTYNAME_R
  HAVE_UNLINKAT HAVE_UNLOCKPT HAVE_UNSHARE HAVE_UTIMENSAT HAVE_UUID_GENERATE_TIME_SAFE HAVE_VFORK HAVE_WCSCOLL
  HAVE_WCSFTIME`.trim().split(/\s+/);
const OPTIONS = ['--without-mimalloc', '--without-computed-gotos', '--disable-test-modules', '--without-ensurepip',
  '--with-pymalloc', '--disable-shared', 'CFLAGS=-O1'];

if (!existsSync(join(ROOT, 'corpus', SRC))) { console.error(`no corpus/${SRC}: see the "fetch" line of targets/cpython3.json`); process.exit(1); }
if (!process.argv.includes('--reuse')) {
  const run = (what, cmd) => { const r = sh(cmd, { timeout: 3600000 }); if (r.code !== 0) { console.error(`${what} failed:\n${r.stdout}${r.stderr}`); process.exit(1); } };
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  cpSync(join(ROOT, 'corpus', SRC), join(WORK, 'src'), { recursive: true, preserveTimestamps: true });
  run('configure', `cd /work/py315/src && ./configure ${OPTIONS.join(' ')} > ../cfg.log 2>&1 || { tail -20 ../cfg.log; exit 1; }`);
  run('make', 'cd /work/py315/src && make -j4 python.exe > ../make.log 2>&1 || { tail -30 ../make.log; exit 1; }');
}

// One shell word a time: single quotes literal, double quotes with \" and \\, a backquoted command as empty
// (getbuildinfo's git queries, which print nothing outside a checkout).
const words = (line) => {
  const out = [];
  let w = null, i = 0;
  const put = (s) => { w = (w ?? '') + s; };
  while (i < line.length) {
    const c = line[i];
    if (/\s/.test(c)) { if (w !== null) out.push(w); w = null; i++; continue; }
    if (c === "'") { const j = line.indexOf("'", i + 1); put(line.slice(i + 1, j)); i = j + 1; continue; }
    if (c === '`') { const j = line.indexOf('`', i + 1); put(''); i = j + 1; continue; }
    if (c === '"') {
      i++;
      let s = '';
      while (line[i] !== '"') {
        if (line[i] === '\\' && '"\\$`'.includes(line[i + 1])) { s += line[i + 1]; i += 2; continue; }
        if (line[i] === '`') { i = line.indexOf('`', i + 1) + 1; continue; }
        s += line[i++];
      }
      put(s); i++; continue;
    }
    if (c === '\\') { put(line[i + 1]); i += 2; continue; }
    put(c); i++;
  }
  if (w !== null) out.push(w);
  return out;
};

const log = readFileSync(join(WORK, 'make.log'), 'utf8').replace(/\\\n/g, ' ').split('\n');
const compiled = new Map();
for (const line of log) {
  if (!/^gcc\s/.test(line) || !/\s-c\s/.test(line)) continue;
  const ws = words(line);
  const o = ws[ws.indexOf('-o') + 1], src = ws.filter((x) => /\.c$/.test(x)).pop().replace(/^\.\//, '');
  const defines = {};
  const std = ws.filter((x) => x.startsWith('-std=')).pop()?.slice(5);
  for (const x of ws) if (x.startsWith('-D')) { const [k, ...v] = x.slice(2).split('='); defines[k] = v.length ? v.join('=') : '1'; }
  compiled.set(o, { src, defines, std });
}
const ar = words(log.find((l) => /^ar rcs libpython/.test(l))).slice(3);
const link = words(log.find((l) => /^gcc\s.*-o python\.exe /.test(l)));
// The link line names every object of libpython itself (a static build links them, not the archive): each once.
const objects = [...new Set([...link.filter((x) => x.endsWith('.o')), ...ar])];
const generated = new Set(['Modules/config.c']);
const units = objects.map((o) => {
  const c = compiled.get(o);
  if (!c) throw new Error(`no compile line for ${o}`);
  return { file: `${generated.has(c.src) ? GEN : SRC}/${c.src}`, defines: c.defines, std: c.std };
});
// The C standard of the build (-std=c11 on every line): one for the target, or the build is not one PRISM describes.
const stds = new Set(units.map((u) => u.std));
if (stds.size !== 1) throw new Error(`the compile lines name ${stds.size} C standards: ${[...stds].join(', ')}`);
const [std] = stds;
const include = [GEN, `${GEN}/Python`, `${SRC}/Include/internal`, SRC, `${SRC}/Include`];
const common = Object.fromEntries(Object.entries(units[0].defines).filter(([k, v]) => units.every((u) => u.defines[k] === v)));
const unitDefines = {};
for (const u of units) {
  const own = Object.entries(u.defines).filter(([k, v]) => common[k] !== v);
  if (own.length) unitDefines[u.file.toLowerCase()] = Object.fromEntries(own);
}
const fetch = 'curl -sL -o corpus/cpython-3.15.2-dl/Python-3.15.2.tar.xz https://www.python.org/ftp/python/3.15.2/Python-3.15.2.tar.xz (sha256 8b5536d2...97de), untarred into corpus; then node tools/cpython3-configure.mjs';
const target = {
  name: 'cpython3',
  title: 'CPython 3.15.2: the python interpreter, with the modules Setup.bootstrap builds in',
  dir: 'corpus',
  fetch,
  _build: 'Written by tools/cpython3-configure.mjs from the link and compile lines of a real i386 build of python.exe. Meant to run as a process: tools/hle.mjs build targets/cpython3.json.',
  // src/env/wide.c: mbstowcs and wcstombs, which a target lists (the C locale, one byte a character).
  units: { list: [...units.map((u) => u.file), '../src/env/wide.c'] },
  include,
  defines: { ...common, __linux__: '1' },
  unitDefines,
  env: ['stdio', 'getopt', 'tz', 'environ', 'fnmatch', 'pthread'],
  host: 'console',
  compile: { memory: 256, longDouble: 64, ...(std ? { std } : {}) },
};
const files = new Map([['targets/cpython3.json', `${JSON.stringify(target, null, 1)}\n`]]);
let pyconfig = readFileSync(join(WORK, 'src/pyconfig.h'), 'utf8');
for (const n of UNDEFINED) {
  const re = new RegExp(`^#define ${n} 1$`, 'm');
  if (!re.test(pyconfig)) throw new Error(`pyconfig.h does not define ${n}`);
  pyconfig = pyconfig.replace(re, `/* #undef ${n} */`);
}
files.set(`corpus/${GEN}/pyconfig.h`, pyconfig);
files.set(`corpus/${GEN}/Modules/config.c`, readFileSync(join(WORK, 'src/Modules/config.c'), 'utf8'));
for (const f of readdirSync(join(WORK, 'src/Python/frozen_modules')).filter((f) => f.endsWith('.h'))) {
  files.set(`corpus/${GEN}/Python/frozen_modules/${f}`, readFileSync(join(WORK, 'src/Python/frozen_modules', f), 'utf8'));
}
for (const [f, text] of files) { mkdirSync(dirname(join(ROOT, f)), { recursive: true }); writeFileSync(join(ROOT, f), text); }
console.log(`wrote targets/cpython3.json: ${units.length} units, ${files.size - 1} generated files`);
