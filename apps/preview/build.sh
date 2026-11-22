#!/usr/bin/env bash
# Builds the WebAssembly engine into apps/preview/pkg. Needs: rustup target add wasm32-unknown-unknown, and either wasm-pack or wasm-bindgen-cli 0.2.130.
set -euo pipefail
cd "$(dirname "$0")/../.."
if command -v wasm-pack >/dev/null; then
  wasm-pack build crates/rdnext-wasm --release --target web --out-dir ../../apps/preview/pkg --out-name rdnext_wasm
else
  cargo build -p rdnext-wasm --release --target wasm32-unknown-unknown
  wasm-bindgen --target web --out-dir apps/preview/pkg --out-name rdnext_wasm target/wasm32-unknown-unknown/release/rdnext_wasm.wasm
fi
ls -la apps/preview/pkg
echo "Serve the repo root (e.g. npx serve .) and open /apps/preview/"
