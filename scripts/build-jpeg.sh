#!/bin/sh
set -eu
root=$PWD
build=$(mktemp -d)
cd "$build"
curl -fsSLO https://www.ijg.org/files/jpegsrc.v9f.tar.gz
echo '04705c110cb2469caa79fb71fba3d7bf834914706e9641a4589485c1f832565b  jpegsrc.v9f.tar.gz' | shasum -a 256 -c -
tar xzf jpegsrc.v9f.tar.gz
cd jpeg-9f
cp jconfig.txt jconfig.h
out="$root/public/stereo-webxr/vendor"
cp README "$out/jpeg-README.txt"
zig cc -target wasm32-wasi -O3 -msimd128 -ffp-contract=off -DNDEBUG -mexec-model=reactor -I. \
  -Wl,--export=__stack_pointer -Wl,--export=zip_crc -Wl,--export=prepare -Wl,--export=reserve -Wl,--export=decode -Wl,-z,stack-size=1048576 \
  -Wl,--max-memory=536870912 -Wl,--strip-all \
  "$root/scripts/jpeg.c" jaricom.c jcomapi.c jutils.c jerror.c jmemmgr.c \
  jdapimin.c jdapistd.c jdarith.c jdatasrc.c jdmaster.c jdinput.c jdmarker.c \
  jdhuff.c jdmainct.c jdcoefct.c jdpostct.c jddctmgr.c jidctfst.c jidctflt.c \
  jidctint.c jdsample.c jdcolor.c jquant1.c jquant2.c jdmerge.c -o "$out/jpeg.wasm"
