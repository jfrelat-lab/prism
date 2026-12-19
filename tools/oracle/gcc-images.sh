#!/bin/sh
# Builds prism-gcc:<release>, one image per Debian i386 release with that release's gcc and g++ installed,
# so a question for "the gcc of every release" (gate-evalorder's, the default C standard...) is asked
# without downloading again. Starts from debian/eol:<release> (i386/debian:bookworm for bookworm);
# an image already built is kept. hamm is not here: it predates apt, and its gcc came from .debs.
# usage: sh tools/oracle/gcc-images.sh [release...]
cd "$(dirname "$0")" || exit 1
RELEASES=${*:-"potato woody sarge etch lenny squeeze wheezy jessie stretch buster bullseye bookworm"}
for r in $RELEASES; do
  if docker image inspect "prism-gcc:$r" >/dev/null 2>&1; then echo "$r: prism-gcc:$r already built"; continue; fi
  base="debian/eol:$r"; [ "$r" = bookworm ] && base="i386/debian:bookworm"
  name="prism-gcc-build-$r"
  docker rm -f "$name" >/dev/null 2>&1
  if docker run --platform linux/386 --name "$name" -v "$PWD/gcc-install.sh:/gcc-install.sh:ro" "$base" sh /gcc-install.sh "$r"; then
    docker commit -c 'CMD ["/bin/sh"]' "$name" "prism-gcc:$r" >/dev/null && echo "$r: committed prism-gcc:$r"
  else
    echo "$r: FAILED"
  fi
  docker rm -f "$name" >/dev/null 2>&1
done
