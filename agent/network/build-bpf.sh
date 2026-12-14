#!/bin/sh
set -eu

cd "$(dirname "$0")"
compiler=${CLANG:-clang}
for name in sockets domains; do
    "$compiler" -target bpfel -O2 -g -Wall -Wextra -Werror \
        -fdebug-compilation-dir=. -ffile-prefix-map="$PWD"=. \
        -c "bpf/$name.bpf.c" -o "${name}_bpfel.o"
done
