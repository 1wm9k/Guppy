#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="$PWD/runtime:$PATH"
[ -d node_modules/lucide ] || npm ci
exec node server.mjs --open
