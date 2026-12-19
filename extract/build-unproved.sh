#!/bin/bash
# Copyright 2026 rattlecrawl contributors
# SPDX-License-Identifier: Apache-2.0

# build-unproved.sh OUTPUT: builds the extractor without proofs, for testing. Rattle makes no guarantees for
# such a build. The proved build is `bazel build //cli:rattlecrawl_extract` in this folder.
#
# It uses the bootstrap's compilers in ../rattle/build, so it works part-way through ./bootstrap.sh:
# the stage-1 compiler, once stage 2 has written the library's interfaces.

set -euo pipefail
output=$(realpath "$1")
here=$(dirname "$(realpath "$0")")
cd "$here/../rattle"

libraries=core,os,access,heap,global,alloc,std
compiler=build/stage1/bootstrap
interfaces=build/stage2
[ -x "$compiler" ] && [ -s "$interfaces/std.codegen-interface" ] ||
  { echo "error: needs $compiler and $interfaces/std.codegen-interface from ./bootstrap.sh" >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
below=()
for crate in ${libraries//,/ }; do
  below+=(--interface "$interfaces/$crate.interface" --codegen-interface "$interfaces/$crate.codegen-interface")
done

# step STEP CRATE ROOT OPTION..
step() {
  local options=()
  [ "$1" != object ] || options=(--baseline)
  "$compiler" "$1" "${options[@]}" --library-crates "$libraries" --crate-name "$2" --output "$work/$2.$1" \
    "${below[@]}" "${@:4}" "$3"
}

for kind in interface codegen-interface object; do
  step "$kind" markdown "$here/markdown/src/lib.rt"
done
step object rattlecrawl_extract "$here/cli/src/main.rt" \
  --interface "$work/markdown.interface" --codegen-interface "$work/markdown.codegen-interface"

objects=()
for crate in ${libraries//,/ }; do objects+=("$interfaces/$crate.object"); done
"$compiler" link --unproved --library-crates "$libraries" --crate-name rattlecrawl_extract --output "$output" \
  "${objects[@]}" "$work/markdown.object" "$work/rattlecrawl_extract.object"
echo "built $output (unproved)"
