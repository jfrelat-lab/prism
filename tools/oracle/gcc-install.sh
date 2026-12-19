#!/bin/sh
# Runs inside one old Debian i386 image: installs that release's gcc and g++ (its own mirror if it still
# answers, else archive.debian.org), then prints what the image now holds. gcc-images.sh commits the result.
# usage: gcc-install.sh <release>
set -e
O="-o Acquire::Check-Valid-Until=false -o APT::Get::AllowUnauthenticated=true"
if ! command -v gcc >/dev/null 2>&1 && ! { apt-get $O update && apt-get $O -y install gcc g++; } >/tmp/apt0.log 2>&1; then
  # An archived release: its mirrors are gone, its keys expired.
  # The images carry their security updates, so the security archive must be there too.
  { echo "deb http://archive.debian.org/debian $1 main"
    echo "deb http://archive.debian.org/debian-security $1/updates main"
    echo "deb http://archive.debian.org/debian $1-lts main"; } >/etc/apt/sources.list
  rm -f /etc/apt/sources.list.d/* 2>/dev/null || true
  apt-get $O update >/tmp/apt.log 2>&1 || true
  apt-get $O -y install gcc g++ >>/tmp/apt.log 2>&1 || { tail -15 /tmp/apt.log; exit 1; }
fi
apt-get clean >/dev/null 2>&1 || true
echo "$1 gcc-$(gcc -dumpversion) libc6-$(dpkg -s libc6 2>/dev/null | sed -n 's/^Version: //p')"
