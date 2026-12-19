#!/bin/sh
# Runs inside one prism-gcc:<release> image (gcc-images.sh): whether its gcc has __has_attribute, and what it
# answers for each name given. One line: <release> gcc-<v> has_attribute:<yes|no> <name>=<value> ...
# usage: has-attribute.sh <release> <name>...
r=$1; shift
v=$(gcc -dumpversion)
printf '#ifdef __has_attribute\nyes\n#else\nno\n#endif\n' > /tmp/h.c
has=$(gcc -E -P -x c /tmp/h.c | grep -E '^(yes|no)$')
line="$r gcc-$v has_attribute:$has"
if [ "$has" = yes ]; then
  for n in "$@"; do
    printf 'V __has_attribute(%s)\n' "$n" > /tmp/a.c
    val=$(gcc -E -P -x c /tmp/a.c 2>/dev/null | sed -n 's/^V //p')
    line="$line $n=${val:-?}"
  done
fi
echo "$line"
