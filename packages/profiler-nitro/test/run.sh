#!/bin/sh
# Builds and runs the host test of the shared protocol core. Skips with a note when there is no C++ compiler.
set -e
here=$(cd "$(dirname "$0")" && pwd)
compiler=${CXX:-$(command -v c++ || command -v clang++ || command -v g++ || true)}
if [ -z "$compiler" ]; then echo "no C++ compiler; skipping the protocol test"; exit 0; fi
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
"$compiler" -std=c++20 -Wall -Werror -I "$here/stub" -I "$here/../cpp/include" \
  "$here/protocol_test.cpp" "$here/../cpp/ProfilerLinkCore.cpp" -o "$out/protocol_test"
"$out/protocol_test"
