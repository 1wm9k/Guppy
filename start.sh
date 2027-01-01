#!/bin/sh
set -eu
cd "$(dirname "$0")"
[ "$(uname -m)" = x86_64 ] || { echo "Linux x64 required"; exit 1; }
if [ -f .guppy-update/applying.json ]; then
  [ -x runtime/node ] || { echo "Interrupted update: restore the verified backup before replacing runtime." >&2; exit 1; }
  runtime/node app/update-core.mjs
fi
# Check the actual portable browser files before bootstrapping Node.js.
# A GitHub source archive intentionally does not include npm dependencies.
missing=0
for asset in \
  app/node_modules/lucide/dist/umd/lucide.min.js \
  app/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2 \
  app/node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2
do
  if [ ! -f "$asset" ] || [ ! -s "$asset" ] || [ ! -r "$asset" ]; then
    if [ "$missing" -eq 0 ]; then
      echo "Guppy: required frontend assets are missing, empty or unreadable:" >&2
    fi
    printf '  %s\n' "$asset" >&2
    missing=1
  fi
done
if [ "$missing" -ne 0 ]; then
  echo "Use the complete Guppy-x64.zip release, or install Node.js 24.9.0 with npm for a source checkout." >&2
  echo "From the extracted project's app directory run: npm ci" >&2
  echo "Then run: npm start" >&2
  echo "No frontend dependencies are downloaded automatically. Offline: npm ci --offline requires the locked packages in the npm cache." >&2
  exit 1
fi
mkdir -p runtime
if [ "$(runtime/node -v 2>/dev/null || true)" != v24.9.0 ]; then
  echo "Downloading Node.js 24.9.0"
  curl -fL --retry 3 https://nodejs.org/dist/v24.9.0/node-v24.9.0-linux-x64.tar.xz -o runtime/node.part
  echo 'f52ec50e959d72d5c680d9731420b2661cd2a8070e94c7369b6ddfcd8b7278be  runtime/node.part' | sha256sum -c -
  tar -xJf runtime/node.part -C runtime --strip-components=2 node-v24.9.0-linux-x64/bin/node
  tar -xJf runtime/node.part -C runtime --strip-components=1 node-v24.9.0-linux-x64/LICENSE
  rm runtime/node.part
fi
runtime/node app/update-core.mjs
exec runtime/node app/server.mjs --portable-launch --open
