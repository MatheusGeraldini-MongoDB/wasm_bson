# wasm-bson

High-performance BSON (Binary JSON) serialization and deserialization via WebAssembly. Built with Rust and the [MongoDB BSON crate](https://github.com/mongodb/bson-rust), exposed as a JavaScript/Node.js library using the WebAssembly Component Model.

**Up to 80% faster** than the native Node.js BSON implementation in typical workloads.

> **Disclaimer:** This project is a proof of concept and should be considered as an exercise of what can be achieved by using WebAssembly modules as replacement for build-in NodeJs driver functions. This is **not** an official MongoDB product or development, but an independent, community-driven implementation. MongoDB Inc. does not endorse, guarantee, or provide any warranty or support for this software. Use at your own risk.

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
├── benchmark/
│   ├── run.mjs         # Benchmark vs MongoDB BSON and JSON-Pack
│   └── worker.mjs      # Worker for parallel benchmark (BENCH_WORKERS > 1)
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

## Benchmark

A benchmark compares **wasm-bson** with:

- **MongoDB BSON** – the standalone [bson](https://www.npmjs.com/package/bson) package
- **JSON-Pack BSON** – [JSON-Pack BSON](https://github.com/jsonjoy-com/json-pack/blob/HEAD/src/bson/README.md) (optional; install `@jsonjoy.com/json-pack` and `@jsonjoy.com/buffers`)

It connects to a MongoDB cluster, reads documents from a collection, serializes them to BSON and writes to a file, then reads the file and deserializes. Results are printed as a table and a simple throughput chart.

### Example results (23,539 docs, sample_mflix.movies, in-memory, 20 workers)

| Library | Serialize (ms) | Deserialize (ms) | Total (ms) | Throughput (docs/s) |
|---------|----------------|------------------|------------|---------------------|
| MongoDB BSON | 74.7 | 90.2 | 142.1 | 165.7K |
| JSON-Pack BSON | 115.4 | 83.3 | 154.7 | 152.2K |
| wasm-bson (batch) | **27.8** | **12.1** | **36.6** | **643.8K** |

*wasm-bson (batch) vs MongoDB BSON: 74.3% faster (total time). Run `npm run benchmark` with your data to get actual numbers. Results vary by hardware, document shape, and worker count.*

### Requirements

- MongoDB cluster (local or Atlas) with a collection containing documents.
- Build the WASM module first: `npm run build`.
- Install dev dependencies: `npm install`.

### Run

```bash
# Required: connection string
export MONGODB_URI="mongodb://localhost:27017"
# Optional: database and collection (defaults: test, bench)
export MONGODB_DB="sample_mflix"
export MONGODB_COLLECTION="movies"
# Optional: max documents (default 10000), warmup runs (2), measured runs (5)
export BENCH_LIMIT=30000
export BENCH_WARMUP=2
export BENCH_RUNS=5
# Optional: skip file I/O and benchmark serialize/deserialize in memory only (pure CPU)
export BENCH_IN_MEMORY=1
# Optional: run benchmark in parallel across N workers (uses in-memory mode)
export BENCH_WORKERS=20

npm run benchmark
```

With `BENCH_WORKERS=20`, the benchmark splits documents across 20 worker threads. Each worker loads its own WASM instance and processes a chunk in parallel. Throughput is reported as total docs / max(worker time). Best gains on large datasets (e.g. `BENCH_LIMIT=10000`).

By default, serialized BSON is written to a **local temp directory** (e.g. `os.tmpdir()/wasm_bson_bench_<id>/wasm.bin`). Serialize time is measured in-memory only; deserialize time includes reading the file plus deserializing. Use `BENCH_IN_MEMORY=1` to skip file write/read and measure pure CPU (no temp files created).

Output includes:

- **Table:** Serialize time, deserialize time, total time, throughput (docs/sec), and serialized size for each library.
- **Chart:** ASCII bar chart of throughput (higher is better).
- **Summary:** wasm-bson vs MongoDB BSON speedup/slowdown.

To include **JSON-Pack BSON** in the comparison, install:

```bash
npm install @jsonjoy.com/json-pack @jsonjoy.com/buffers
```

If those packages are not installed, the benchmark runs only wasm-bson and MongoDB BSON; a short warning is printed for JSON-Pack.

## License

See [LICENSE](LICENSE) if present.
