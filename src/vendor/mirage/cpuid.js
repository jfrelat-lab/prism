// cpuid.js — what CPUID answers in system mode, in one place for the two engines of one CPU.
//
// The x86-64 PC (src/cpu64/pclong.js) runs real and protected mode on the 32-bit core (src/cpu.js,
// profile 'x86-64') and long mode on SysCPU64 (src/cpu64/system.js). A loader asks CPUID in 32-bit code
// whether long mode is there and the kernel asks again in 64-bit code: both must hear the same
// processor. It sits outside cpu64/ and imports nothing, so a 32-bit machine never loads the 64-bit CPU
// (tools/test-fpu-exact.mjs checks it).

/** 64-bit instructions per cpu.cycles tick in long mode, by default (src/cpu64/pclong.js). The x86-64 PC's TSC
 *  counts cycles x this in its 32-bit modes too, so that it ticks at one rate in every mode: Haiku's loader
 *  measures its frequency in 32-bit code for a 64-bit kernel, which saw a clock 30 times too fast. */
export const LONG_SCALE = 30;

/** CPUID.1:ECX: SSE3 (0), SSSE3 (9), SSE4.1 (19) -- what cpu64 implements whole (src/cpu64/sse4.js). */
export const CPUID1_ECX = (1 << 0) | (1 << 9) | (1 << 19);

/**
 * CPUID.1:ECX in system mode: user mode's plus CX16 (13), SSE4.2 (20) and POPCNT (23), which with
 * LAHF/SAHF in long mode (0x80000001 ECX bit 0) make x86-64-v2 (sse42.js).
 */
export const SYS_CPUID1_ECX = CPUID1_ECX | (1 << 13) | (1 << 20) | (1 << 23);

/**
 * CPUID.1:EDX in system mode: FPU PSE TSC MSR PAE CX8 PGE CMOV PAT MMX FXSR SSE SSE2 -- what an x86-64
 * Linux kernel requires (arch/x86/include/asm/required-features.h) and cpu64 implements, and PAT (16),
 * whose MSR (277h) both cores keep (FreeBSD panics "no PAT??" without it); APIC (9) is added when the
 * machine has a local APIC.
 */
export const SYS_CPUID1_EDX = (1 << 0) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 6) | (1 << 8) | (1 << 13) | (1 << 15) | (1 << 16) | (1 << 23) | (1 << 24) | (1 << 25) | (1 << 26);

const BRAND = 'MIRAGE x86-64 system CPU'.padEnd(48, '\0');
const w = (s, i) => s.charCodeAt(i) | (s.charCodeAt(i + 1) << 8) | (s.charCodeAt(i + 2) << 16) | (s.charCodeAt(i + 3) << 24);

/**
 * CPUID leaf `leaf` (EAX) as [EAX, EBX, ECX, EDX], int32 each. Vendor `vendor` (twelve bytes), family
 * 6; 0x80000001 EDX = SYSCALL (11) and LM (29); a brand string; 48 linear / 40 physical address bits.
 * No NX, no XSAVE. An unknown leaf answers zeros.
 */
export function sysCpuid(leaf, vendor = 'MIRAGE      ', apic = false) {
  leaf >>>= 0;
  if (leaf === 0) return [1, w(vendor, 0), w(vendor, 8), w(vendor, 4)];
  if (leaf === 1) return [0x0600, 0x00010800, SYS_CPUID1_ECX, SYS_CPUID1_EDX | (apic ? 1 << 9 : 0)];   // 64-byte CLFLUSH line, one logical CPU
  if (leaf === 0x80000000) return [0x80000008 | 0, 0, 0, 0];
  if (leaf === 0x80000001) return [0, 0, 1, (1 << 29) | (1 << 11)];   // ECX: LAHF/SAHF in long mode
  if (leaf >= 0x80000002 && leaf <= 0x80000004) { const o = (leaf - 0x80000002) * 16; return [w(BRAND, o), w(BRAND, o + 4), w(BRAND, o + 8), w(BRAND, o + 12)]; }
  if (leaf === 0x80000008) return [0x3028, 0, 0, 0];
  return [0, 0, 0, 0];
}
