#!/bin/sh
set -eu
cd "$(dirname "$0")"
[ "$(uname -m)" = x86_64 ] || { echo "Linux x64 required"; exit 1; }
mkdir -p runtime
if [ "$(runtime/node -v 2>/dev/null || true)" != v24.9.0 ]; then
  echo "Downloading Node.js 24.9.0"
  curl -fL --retry 3 https://nodejs.org/dist/v24.9.0/node-v24.9.0-linux-x64.tar.xz -o runtime/node.part
  echo 'f52ec50e959d72d5c680d9731420b2661cd2a8070e94c7369b6ddfcd8b7278be  runtime/node.part' | sha256sum -c -
  tar -xJf runtime/node.part -C runtime --strip-components=2 node-v24.9.0-linux-x64/bin/node
  tar -xJf runtime/node.part -C runtime --strip-components=1 node-v24.9.0-linux-x64/LICENSE
  rm runtime/node.part
fi
exec runtime/node app/server.mjs --open
