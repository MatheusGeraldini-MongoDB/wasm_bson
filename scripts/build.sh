#!/usr/bin/env bash
set -euo pipefail

# Project root (directory containing Cargo.toml)
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

WASI_ADAPTER="${WASI_ADAPTER:-$ROOT/wasi_snapshot_preview1.reactor.wasm}"
WASM_MODULE="${WASM_MODULE:-$ROOT/target/wasm32-wasip1/release/wasm_bson.wasm}"
COMPONENT="${COMPONENT:-$ROOT/component.wasm}"
GENERATED="${GENERATED:-$ROOT/generated}"

echo "=== wasm-bson build ==="

# 1. Ensure Rust target is installed
if ! rustup target list --installed | grep -q wasm32-wasip1; then
  echo "Installing wasm32-wasip1 target..."
  rustup target add wasm32-wasip1
fi

# 2. Build Rust → WASM (use project target dir so output is in ./target)
echo "Building WASM module..."
unset CARGO_TARGET_DIR
cargo build --release --target wasm32-wasip1

if [[ ! -f "$WASM_MODULE" ]]; then
  echo "Error: expected $WASM_MODULE after build. Check that CARGO_TARGET_DIR is not overridden." >&2
  exit 1
fi

# 3. Download WASI adapter if missing
if [[ ! -f "$WASI_ADAPTER" ]]; then
  echo "Downloading WASI adapter..."
  curl -sSLo "$WASI_ADAPTER" \
    "https://github.com/bytecodealliance/wasmtime/releases/download/v31.0.0/wasi_snapshot_preview1.reactor.wasm"
fi

# 4. Componentize (module + adapter → component)
echo "Componentizing..."
if ! command -v wasm-tools &>/dev/null; then
  echo "Error: wasm-tools not found. Install with: cargo install wasm-tools" >&2
  exit 1
fi
wasm-tools component new "$WASM_MODULE" -o "$COMPONENT" \
  --adapt "wasi_snapshot_preview1=$WASI_ADAPTER"

# 5. Transpile component → JavaScript
echo "Transpiling to JavaScript..."
rm -rf "$GENERATED"
npx --yes @bytecodealliance/jco transpile "$COMPONENT" -o "$GENERATED" --name wasm_bson

echo "Done. Output: $GENERATED/"
ls -la "$GENERATED"/*.js "$GENERATED"/*.wasm 2>/dev/null || true
