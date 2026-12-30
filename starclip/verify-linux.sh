#!/usr/bin/env bash
# Zero-paid-call runtime gate. Run as a dedicated non-root account, from fork checkout.
set -euo pipefail
[[ $EUID -ne 0 ]] || { echo 'Refusing root; use a separate unprivileged pilot account.' >&2; exit 1; }
cd -- "$(dirname -- "$0")/.."
[[ "$(node --version)" == v24.* ]] || { echo 'Node 24 required.' >&2; exit 1; }
[[ -f frontend/index.html ]] || { echo 'Run git show HEAD:frontend/index.html > frontend/index.html first.' >&2; exit 1; }
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
# Use the exact package-lock versions. No lifecycle scripts or optional native packages.
ajv="$(node -p 'require("./package-lock.json").packages["node_modules/ajv"].version')"
undici="$(node -p 'require("./package-lock.json").packages["node_modules/undici"].version')"
npm install --cache "$tmp/cache" --prefix "$tmp/deps" --ignore-scripts --no-fund --no-audit "ajv@$ajv" "undici@$undici"
for test in apiauth concurrency budget run-spend-pool capgate workspace-owner; do
  env -i PATH="$PATH" HOME="$tmp" NODE_PATH="$tmp/deps/node_modules" timeout 90 node "test/$test.test.js"
done
env -i PATH="$PATH" HOME="$tmp" NODE_PATH="$tmp/deps/node_modules" timeout 120 node test/run-cap-bounds-spawn.e2e.test.js
env -i PATH="$PATH" HOME="$tmp" NODE_PATH="$tmp/deps/node_modules" timeout 60 node starclip/runtime-bridge.test.mjs
echo 'PASS: Linux headless runtime gate. Mock provider only. No live inference or deployment.'
