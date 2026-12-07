#!/bin/sh
# Runs inside one old Debian image: installs the .debs under /debs if any,
# then prints evalorder.c's line for C and C++ at -O0 and -O2.
# usage: evalorder.sh <label> [<release to apt-get gcc from>]
set -e
if ls /debs/*.deb >/dev/null 2>&1; then
  dpkg --force-depends --force-conflicts -i /debs/*.deb >/tmp/dpkg.log 2>&1 || { tail -20 /tmp/dpkg.log; exit 1; }
fi
O="-o Acquire::Check-Valid-Until=false -o APT::Get::AllowUnauthenticated=true"
if [ -n "$2" ] && ! command -v gcc >/dev/null 2>&1 && [ -d /etc/apt ] && ! { apt-get $O update && apt-get $O -y install gcc g++; } >/tmp/apt0.log 2>&1; then
  # An archived release: its mirrors are gone, its keys expired.
  # The images carry their security updates, so the security archive must be there too.
  { echo "deb http://archive.debian.org/debian $2 main"
    echo "deb http://archive.debian.org/debian-security $2/updates main"
    echo "deb http://archive.debian.org/debian $2-lts main"; } >/etc/apt/sources.list
  rm -f /etc/apt/sources.list.d/* 2>/dev/null || true
  apt-get $O update >/tmp/apt.log 2>&1 || true
  apt-get $O -y install gcc g++ >>/tmp/apt.log 2>&1 || { tail -15 /tmp/apt.log; exit 1; }
fi
V=$(gcc -dumpversion 2>/dev/null || echo '?')
for lang in c c++; do
  for o in -O0 -O2; do
    if [ $lang = c ]; then CC=gcc; else CC=$(command -v g++ 2>/dev/null || command -v g++272); fi
    # Link with gcc: the program uses no C++ library, and an old g++ may lack its own.
    if $CC -x $lang $o -c /src/evalorder.c -o /tmp/e.o 2>/tmp/cc.log && { $CC /tmp/e.o -o /tmp/e 2>>/tmp/cc.log || gcc /tmp/e.o -o /tmp/e 2>>/tmp/cc.log; }; then
      printf '%s gcc-%s %s %s:' "$1" "$V" $lang $o; /tmp/e
    else
      printf '%s gcc-%s %s %s: BUILD FAILED %s\n' "$1" "$V" $lang $o "$(head -c 200 /tmp/cc.log | tr '\n' ' ')"
    fi
  done
done
