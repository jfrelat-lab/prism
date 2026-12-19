#!/bin/sh
# Runs inside one prism-gcc:<release> image (gcc-images.sh). Prints, for its gcc and g++:
#   <release> gcc-<v> libc6-<v> c:<default __STDC_VERSION__> c++:<default __cplusplus>
#             static_assert:<does <assert.h> define it by default> gnu_source:<...under _GNU_SOURCE>
# and with `all`, one line per -std value the gcc accepts:
#   <release> std <s>: <__STDC_VERSION__> strict:<__STRICT_ANSI__> i386:<i386 macro>
# usage: stdc.sh <release> [all]
v=$(gcc -dumpversion)
libc=$(dpkg -s libc6 2>/dev/null | sed -n 's/^Version: //p')
c=$(echo | gcc -dM -E -x c - 2>/dev/null | sed -n 's/^#define __STDC_VERSION__ //p')
cxx=$(echo | g++ -dM -E -x c++ - 2>/dev/null | sed -n 's/^#define __cplusplus //p' | tr -d ' \r')
printf '#include <assert.h>\n#ifdef static_assert\nyes\n#else\nno\n#endif\n' > /tmp/sa.c
sa=$(gcc -E -P /tmp/sa.c 2>/dev/null | grep -E '^(yes|no)$')
sag=$(gcc -D_GNU_SOURCE -E -P /tmp/sa.c 2>/dev/null | grep -E '^(yes|no)$')
echo "$1 gcc-$v libc6-$libc c:${c:-none} c++:${cxx:-none} static_assert:${sa:-?} gnu_source:${sag:-?}"
[ "$2" = all ] || exit 0
for s in c89 gnu89 c99 gnu99 c11 gnu11 c17 gnu17; do
  m=$(echo | gcc -std=$s -dM -E -x c - 2>/dev/null) || continue
  ver=$(echo "$m" | sed -n 's/^#define __STDC_VERSION__ //p')
  strict=$(echo "$m" | sed -n 's/^#define __STRICT_ANSI__ //p')
  i=$(echo "$m" | sed -n 's/^#define i386 //p')
  echo "$1 std $s: ${ver:-none} strict:${strict:-none} i386:${i:-none}"
done
