#!/usr/bin/env bash
# Simulace stavového automatu rádia s falešným přehrávačem (bez Spotify). Spuštění: bash tests/run-sim.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
cp -r "$ROOT/js" "$TMP/js"
cp "$ROOT"/tests/sim/player.js "$ROOT"/tests/sim/playlist.js "$ROOT"/tests/sim/spotify-auth.js "$TMP/js/"
cp "$ROOT"/tests/sim/run.mjs "$ROOT"/tests/sim/loop.mjs "$TMP/"
cd "$TMP"
node run.mjs
node loop.mjs
