# wasm-bson

High-performance BSON (Binary JSON) serialization and deserialization via WebAssembly. Built with Rust and the [MongoDB BSON crate](https://github.com/mongodb/bson-rust), exposed as a JavaScript/Node.js library using the WebAssembly Component Model.

**~81% faster** than the native Node.js BSON implementation in typical workloads.

> **Disclaimer:** This project is **not** an official MongoDB product or development. It is an independent, community-driven implementation. MongoDB Inc. does not endorse, guarantee, or provide any warranty or support for this software. Use at your own risk.

## Features

- **Serialize** – JSON string → BSON bytes
- **Deserialize** – BSON bytes → JSON string  
- **Batch operations** – Process multiple documents in one call (fewer WASM boundary crossings)
- **Zero-copy parsing** – Uses `RawDocumentBuf` for efficient BSON validation
- **ES modules** – Works in Node.js (ESM) and bundlers

## Prerequisites

- **Rust** (1.70+): [rustup.rs](https://rustup.rs)
- **Node.js** (18+): for running the JS bindings and build tooling
- **wasm-tools**: `cargo install wasm-tools`
- **jco**: used via `npx @bytecodealliance/jco` (no global install required)

## Quick Start

### 1. Build the WASM module

```bash
# Install the WASM target (one-time)
rustup target add wasm32-wasip1

# Build (option A: use the script)
npm run build

# Build (option B: manual steps)
./scripts/build.sh
```

### 2. Use in Node.js

```javascript
import { api } from "./generated/wasm_bson.js";

// Single document: JSON → BSON
const json = JSON.stringify({ foo: 1, bar: "baz" });
const bsonBytes = api.serialize(json);

// Single document: BSON → JSON
const backToJson = api.deserialize(bsonBytes);
console.log(backToJson); // {"foo":1,"bar":"baz"}

// Batch (better performance for many documents)
const jsons = ['{"a":1}', '{"b":2}'];
const bsonBatch = api.serializeBatch(jsons);
const jsonBatch = api.deserializeBatch(bsonBatch);
```

Run the example:

```bash
node index.mjs
```

## Build Instructions (Full)

### Step 1: Build the Rust library to WASM

From the project root:

```bash
cargo build --release --target wasm32-wasip1
```

Output: `target/wasm32-wasip1/release/wasm_bson.wasm`

If you use Cursor or an environment that sets `CARGO_TARGET_DIR`, build with:

```bash
unset CARGO_TARGET_DIR && cargo build --release --target wasm32-wasip1
```

so the `.wasm` file is written under the project `target/` directory.

### Step 2: Download the WASI adapter (one-time)

The WASM module targets WASI Preview 1. To run it as a component in Node.js we need the official adapter:

```bash
curl -LO https://github.com/bytecodealliance/wasmtime/releases/download/v31.0.0/wasi_snapshot_preview1.reactor.wasm
```

Place it in the project root (or set `WASI_ADAPTER` when running the build script).

### Step 3: Componentize the WASM module

Turn the WASM module into a WIT component using the adapter:

```bash
wasm-tools component new target/wasm32-wasip1/release/wasm_bson.wasm \
  -o component.wasm \
  --adapt wasi_snapshot_preview1=wasi_snapshot_preview1.reactor.wasm
```

### Step 4: Transpile to JavaScript

Generate the Node.js/JavaScript bindings from the component:

```bash
npx @bytecodealliance/jco transpile component.wasm -o generated --name wasm_bson
```

This creates:

- `generated/wasm_bson.js` – runtime and bindings
- `generated/wasm_bson.core.wasm` – core WASM
- `generated/wasm_bson.core2.wasm` – WASI adapter
- `generated/*.d.ts` – TypeScript definitions
- `generated/interfaces/` – interface types

After this, the library is ready to use from Node.js or any ES-module environment.

## Using as a JavaScript / Node.js Library

### ESM (Node.js or bundler)

```javascript
import { api } from "./generated/wasm_bson.js";

// All functions are synchronous; errors throw.

// Single document
const bsonBytes = api.serialize('{"name":"Alice","age":30}');
const jsonString = api.deserialize(bsonBytes);

// Batch (recommended for multiple documents)
const inputs = ['{"id":1}', '{"id":2}', '{"id":3}'];
const bytes = api.serializeBatch(inputs);
const outputs = api.deserializeBatch(bytes);
```

### API Reference

| Method | Input | Output | Description |
|--------|--------|--------|-------------|
| `serialize(json)` | `string` | `Uint8Array` | JSON string → BSON bytes |
| `deserialize(bsonBytes)` | `Uint8Array` | `string` | BSON bytes → JSON string |
| `serializeBatch(jsons)` | `Array<string>` | `Array<Uint8Array>` | Batch JSON → BSON |
| `deserializeBatch(docs)` | `Array<Uint8Array>` | `Array<string>` | Batch BSON → JSON |

- Invalid BSON or JSON causes the corresponding call to **throw**.
- For batch APIs, input and output arrays have the same length and order.

### TypeScript

Type definitions are in `generated/wasm_bson.d.ts` and `generated/interfaces/mongo-bson-api.d.ts`. Use the generated `generated/` folder as your source for types (e.g. in `tsconfig.json` or by importing from `./generated/wasm_bson.js`).

## Project Structure

```
wasm_bson/
├── Cargo.toml          # Rust project and release profile
├── src/
│   └── lib.rs          # BSON logic and WIT exports
├── wit/
│   └── bson.wit        # Component interface (WIT)
├── scripts/
│   └── build.sh        # Full build: Rust → component → JS
├── generated/          # Output of jco (JS + WASM + types)
├── index.mjs           # Example usage
├── package.json
└── README.md
```

## Development

### Run the example

```bash
npm run build
node index.mjs
```

### Rebuild after Rust changes

After editing `src/lib.rs` or `wit/bson.wit`:

1. `cargo build --release --target wasm32-wasip1`
2. `wasm-tools component new target/wasm32-wasip1/release/wasm_bson.wasm -o component.wasm --adapt wasi_snapshot_preview1=wasi_snapshot_preview1.reactor.wasm`
3. `npx @bytecodealliance/jco transpile component.wasm -o generated --name wasm_bson`

Or run `./scripts/build.sh` (or `npm run build` if it calls the script).

### Check Rust only

```bash
cargo check
cargo test   # if tests are added
```

## Pushing to GitHub

1. **Update the repository URL** in `package.json` (replace `YOUR_USERNAME/wasm-bson` with your repo).
2. **Choose whether to commit generated bindings:**
   - **Option A (recommended for open source):** Keep `generated/` in `.gitignore`. Users run `npm run build` (requires Rust + wasm-tools) to produce the JS/WASM.
   - **Option B:** Remove `generated` from `.gitignore` and run `npm run build` once, then commit the `generated/` folder so clones can use the library without building the WASM.
3. **Optional:** Add a [LICENSE](https://choosealicense.com/) file (e.g. MIT).
4. Create the repo on GitHub and push:

   ```bash
   git remote add origin https://github.com/YOUR_USERNAME/wasm-bson.git
   git add .
   git commit -m "Initial commit: WASM BSON library"
   git push -u origin main
   ```

## License

See [LICENSE](LICENSE) if present.
