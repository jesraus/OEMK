#!/usr/bin/env bash
set -euo pipefail
dest=$PWD
b=$(mktemp -d /tmp/oemk-build.XXXXXX)
mkdir -p "$b/src/ggml" "$dest/skin/runtime"
git -C skin-src archive HEAD | tar -xC "$b/src"
git -C skin-src/ggml archive HEAD | tar -xC "$b/src/ggml"
cd "$b"
cmake -S src -B out -G Ninja -DCMAKE_BUILD_TYPE=Release -DSKINTOKENS_ENABLE_VULKAN=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DBUILD_SHARED_LIBS=OFF -DSKINTOKENS_DYNAMIC_BACKENDS=OFF -DSKINTOKENS_CPU_ALL_VARIANTS=OFF
cmake --build out -j6 --target skintokens-cli
cmake --install out --prefix "$b/dist"
cp -rL "$b/dist/." "$dest/skin/runtime/"
cd "$dest/.."
./engines/skin/runtime/bin/skintokens-cli inspect engines/skin --device cpu
