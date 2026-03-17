#!/usr/bin/env node
/**
 * Benchmark: wasm-bson vs MongoDB BSON vs JSON-Pack BSON
 *
 * Default flow: Connect to MongoDB → read collection → serialize → write to temp file →
 *               read file → deserialize. Serialized data is stored in a local temp directory
 *               (e.g. os.tmpdir()/wasm_bson_bench_<id>/wasm.bin). Reported "Serialize" time is
 *               in-memory only; "Deserialize" time includes reading the file + deserializing.
 *
 * Set BENCH_IN_MEMORY=1 to skip file I/O: serialize and deserialize in memory only
 * (pure CPU, no disk). Temp files are not created in that mode.
 *
 * Compares:
 *   - wasm-bson (this library, batch)
 *   - MongoDB BSON (standalone bson package)
 *   - JSON-Pack BSON (optional; install @jsonjoy.com/json-pack + @jsonjoy.com/buffers)
 *
 * Env: MONGODB_URI, MONGODB_DB (default: test), MONGODB_COLLECTION (default: bench),
 *      BENCH_LIMIT (default: 10000), BENCH_WARMUP (default: 2), BENCH_RUNS (default: 5),
 *      BENCH_IN_MEMORY (default: 0; set to 1 to skip file write/read),
 *      BENCH_WORKERS (default: 20; set to 2+ for parallel workers, uses in-memory mode)
 */

import { createRequire } from "module";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { dirname, join } from "path";
import { MongoClient } from "mongodb";
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { api as wasmBsonApi } from "../generated/wasm_bson.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const workerPath = join(__dirname, "worker.mjs");

const require = createRequire(import.meta.url);

// Lazy-load optional implementations
let BSONStandalone;
let jsonPackBson;

async function loadMongoDBBson() {
  if (!BSONStandalone) {
    const m = await import("bson");
    BSONStandalone = m.default ?? m;
  }
  return BSONStandalone;
}

async function loadJsonPackBson() {
  if (jsonPackBson) return jsonPackBson;
  try {
    const bsonModule = require("@jsonjoy.com/json-pack/lib/bson");
    const writerModule = require("@jsonjoy.com/buffers/lib/Writer");
    const Writer = writerModule.Writer ?? writerModule.default?.Writer;
    const BsonEncoder = bsonModule.BsonEncoder ?? bsonModule.default?.BsonEncoder;
    const BsonDecoder = bsonModule.BsonDecoder ?? bsonModule.default?.BsonDecoder;
    if (!Writer || !BsonEncoder || !BsonDecoder) {
      throw new Error("Missing Writer, BsonEncoder, or BsonDecoder");
    }
    jsonPackBson = { Writer, BsonEncoder, BsonDecoder };
    return jsonPackBson;
  } catch (e) {
    console.warn("JSON-Pack BSON not available (optional):", e.message);
  }
  return null;
}

async function fetchDocuments(uri, dbName, collName, limit) {
  const client = new MongoClient(uri, { connectTimeoutMS: 5000, serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const db = client.db(dbName);
  const coll = db.collection(collName);
  const docs = await coll.find({}).limit(limit).toArray();
  await client.close();
  return docs;
}

function formatBytes(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(2) + " MB";
  if (n >= 1e3) return (n / 1e3).toFixed(2) + " KB";
  return n + " B";
}

function formatOpsPerSec(ops, ms) {
  if (ms <= 0) return "—";
  const perSec = (ops / ms) * 1000;
  return perSec >= 1e6 ? (perSec / 1e6).toFixed(2) + "M" : (perSec / 1e3).toFixed(2) + "K";
}

function formatThroughput(opsPerSec) {
  if (opsPerSec >= 1e6) return (opsPerSec / 1e6).toFixed(2) + "M";
  if (opsPerSec >= 1e3) return (opsPerSec / 1e3).toFixed(1) + "K";
  return opsPerSec.toFixed(0);
}

function barChart(data, width = 40, title = "Throughput (docs/sec, higher is better)", formatValue = formatThroughput) {
  const max = Math.max(...data.map((d) => d.value), 1);
  const sepLen = 22 + 1 + width + 1 + 12;
  const lines = [
    "",
    "  " + title,
    "  " + "─".repeat(sepLen),
  ];
  for (const { name, value } of data) {
    const barLen = Math.round((value / max) * width);
    const bar = "█".repeat(barLen) + "░".repeat(width - barLen);
    const label = name.padEnd(22);
    lines.push(`  ${label} ${bar} ${formatValue(value)}`);
  }
  lines.push("  " + "─".repeat(sepLen));
  return lines.join("\n");
}

function getReadBytes(bytes, outPath, inMemory) {
  if (inMemory) return bytes;
  writeFileSync(outPath, bytes);
  return readFileSync(outPath);
}

async function runWasmBson(docs, outPath, batch, inMemory) {
  const jsonStrings = docs.map((d) => JSON.stringify(d));
  const t0 = performance.now();
  const serialized = batch ? wasmBsonApi.serializeBatch(jsonStrings) : jsonStrings.map((j) => wasmBsonApi.serialize(j));
  const serMs = performance.now() - t0;
  const bytes = batch
    ? Buffer.concat(serialized.map((b) => Buffer.from(b)))
    : Buffer.from(serialized[0] ?? []);
  const readBytes = getReadBytes(bytes, outPath, inMemory);
  const t1 = performance.now();
  if (batch) {
    const chunks = [];
    let offset = 0;
    while (offset < readBytes.length) {
      const len = readBytes.readUInt32LE(offset);
      chunks.push(readBytes.subarray(offset, offset + len));
      offset += len;
    }
    wasmBsonApi.deserializeBatch([...chunks]);
  } else {
    wasmBsonApi.deserialize(new Uint8Array(readBytes));
  }
  const deserMs = performance.now() - t1;
  return { serMs, deserMs, totalMs: serMs + deserMs, bytes: bytes.length, count: docs.length };
}

async function runMongoDBBson(docs, outPath, inMemory) {
  const B = await loadMongoDBBson();
  const t0 = performance.now();
  const buffers = docs.map((d) => B.serialize(d));
  const serMs = performance.now() - t0;
  const combined = Buffer.concat(buffers);
  const readBytes = getReadBytes(combined, outPath, inMemory);
  const t1 = performance.now();
  let offset = 0;
  while (offset < readBytes.length) {
    const len = readBytes.readUInt32LE(offset);
    B.deserialize(readBytes.subarray(offset, offset + len));
    offset += len;
  }
  const deserMs = performance.now() - t1;
  return { serMs, deserMs, totalMs: serMs + deserMs, bytes: combined.length, count: docs.length };
}

async function runJsonPackBson(docs, outPath, inMemory) {
  const lib = await loadJsonPackBson();
  if (!lib) return null;
  const { Writer, BsonEncoder, BsonDecoder } = lib;
  const writer = new Writer();
  const encoder = new BsonEncoder(writer);
  const decoder = new BsonDecoder();
  const t0 = performance.now();
  const buffers = docs.map((d) => {
    const out = encoder.encode(d);
    return Buffer.from(out);
  });
  const serMs = performance.now() - t0;
  const combined = Buffer.concat(buffers);
  const readBytes = getReadBytes(combined, outPath, inMemory);
  const t1 = performance.now();
  let offset = 0;
  while (offset < readBytes.length) {
    const len = readBytes.readUInt32LE(offset);
    const chunk = readBytes.subarray(offset, offset + len);
    decoder.decode(chunk);
    offset += len;
  }
  const deserMs = performance.now() - t1;
  return { serMs, deserMs, totalMs: serMs + deserMs, bytes: combined.length, count: docs.length };
}

function median(arr) {
  const a = [...arr].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function chunkArray(arr, n) {
  const chunks = [];
  const size = Math.ceil(arr.length / n);
  for (let i = 0; i < n; i++) {
    chunks.push(arr.slice(i * size, Math.min((i + 1) * size, arr.length)));
  }
  return chunks.filter((c) => c.length > 0);
}

function runParallel(lib, docs, workers) {
  return new Promise((resolve, reject) => {
    const chunks = chunkArray(docs, workers);
    const workerPromises = chunks.map(
      (chunk) =>
        new Promise((res, rej) => {
          const w = new Worker(workerPath, {
            workerData: { lib, docs: chunk, inMemory: true },
          });
          w.on("message", (msg) => {
            if (msg.error) rej(new Error(msg.error));
            else res(msg);
          });
          w.on("error", rej);
        })
    );
    Promise.all(workerPromises)
      .then((results) => {
        const totalDocs = results.reduce((a, r) => a + r.count, 0);
        const totalBytes = results.reduce((a, r) => a + r.bytes, 0);
        const maxSerMs = Math.max(...results.map((r) => r.serMs));
        const maxDeserMs = Math.max(...results.map((r) => r.deserMs));
        const maxTotalMs = Math.max(...results.map((r) => r.totalMs));
        resolve({
          serMs: maxSerMs,
          deserMs: maxDeserMs,
          totalMs: maxTotalMs,
          bytes: totalBytes,
          count: totalDocs,
        });
      })
      .catch(reject);
  });
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("Set MONGODB_URI to run the benchmark (e.g. mongodb://localhost:27017)");
    process.exit(1);
  }

  const dbName = process.env.MONGODB_DB || "test";
  const collName = process.env.MONGODB_COLLECTION || "bench";
  const limit = parseInt(process.env.BENCH_LIMIT || "10000", 10);
  const warmup = parseInt(process.env.BENCH_WARMUP || "2", 10);
  const runs = parseInt(process.env.BENCH_RUNS || "5", 10);
  const workers = Math.max(1, parseInt(process.env.BENCH_WORKERS || "20", 10));
  const inMemory = process.env.BENCH_IN_MEMORY === "1" || workers > 1;

  console.log("\n=== BSON Benchmark (MongoDB → serialize → file → deserialize) ===\n");
  console.log(`  URI: ${uri.replace(/:[^:@]+@/, ":***@")}`);
  console.log(`  DB: ${dbName}, Collection: ${collName}, Limit: ${limit}`);
  console.log(`  Warmup: ${warmup}, Measured runs: ${runs}${inMemory ? ", mode: in-memory (no file I/O)" : ""}${workers > 1 ? `, workers: ${workers}` : ""}`);
  const jsonPackAvailable = await loadJsonPackBson();
  console.log(`  JSON-Pack BSON: ${jsonPackAvailable ? "included" : "skipped (install @jsonjoy.com/json-pack + @jsonjoy.com/buffers)"}\n`);

  let docs;
  try {
    docs = await fetchDocuments(uri, dbName, collName, limit);
  } catch (e) {
    console.error("Failed to fetch documents:", e.message);
    process.exit(1);
  }

  if (docs.length === 0) {
    console.error("No documents in collection. Insert some data first.");
    process.exit(1);
  }

  const totalJsonSize = docs.reduce((acc, d) => acc + JSON.stringify(d).length, 0);
  console.log(`  Loaded ${docs.length} documents (${formatBytes(totalJsonSize)} JSON)\n`);

  const tmpDir = inMemory ? null : mkdtempSync(join(tmpdir(), "wasm_bson_bench_"));
  const wasmPath = tmpDir ? join(tmpDir, "wasm.bin") : "";
  const mongoPath = tmpDir ? join(tmpDir, "mongo.bin") : "";
  const jsonPackPath = tmpDir ? join(tmpDir, "jsonpack.bin") : "";
  const results = {};

  async function runSerial(lib, docs, wasmPath, mongoPath, jsonPackPath, inMemory) {
    if (lib === "wasm") return runWasmBson(docs, wasmPath, true, inMemory);
    if (lib === "mongo") return runMongoDBBson(docs, mongoPath, inMemory);
    if (lib === "jsonpack") return runJsonPackBson(docs, jsonPackPath, inMemory);
    throw new Error("Unknown lib: " + lib);
  }

  const runLib = (lib) =>
    workers > 1 ? runParallel(lib, docs, workers) : runSerial(lib, docs, wasmPath, mongoPath, jsonPackPath, inMemory);

  // Warmup (wasm-bson last)
  for (let i = 0; i < warmup; i++) {
    await runLib("mongo");
    if (jsonPackAvailable) await runLib("jsonpack");
    await runLib("wasm");
  }

  // Measured: MongoDB BSON
  const mongoTimes = { ser: [], deser: [], total: [] };
  for (let i = 0; i < runs; i++) {
    const r = await runLib("mongo");
    mongoTimes.ser.push(r.serMs);
    mongoTimes.deser.push(r.deserMs);
    mongoTimes.total.push(r.totalMs);
  }
  results["MongoDB BSON"] = {
    serMs: median(mongoTimes.ser),
    deserMs: median(mongoTimes.deser),
    totalMs: median(mongoTimes.total),
    bytes: (await runLib("mongo")).bytes,
    count: docs.length,
  };

  // Measured: JSON-Pack BSON (if available)
  let jp = null;
  if (jsonPackAvailable) {
    try {
      jp = await runLib("jsonpack");
    } catch (e) {
      if (workers > 1) jp = null;
      else throw e;
    }
  }
  if (jp) {
    const jpTimes = { ser: [], deser: [], total: [] };
    for (let i = 0; i < runs; i++) {
      const r = await runLib("jsonpack");
      jpTimes.ser.push(r.serMs);
      jpTimes.deser.push(r.deserMs);
      jpTimes.total.push(r.totalMs);
    }
    results["JSON-Pack BSON"] = {
      serMs: median(jpTimes.ser),
      deserMs: median(jpTimes.deser),
      totalMs: median(jpTimes.total),
      bytes: jp.bytes,
      count: docs.length,
    };
  }

  // Measured: wasm-bson (batch) — last
  const wasmTimes = { ser: [], deser: [], total: [] };
  for (let i = 0; i < runs; i++) {
    const r = await runLib("wasm");
    wasmTimes.ser.push(r.serMs);
    wasmTimes.deser.push(r.deserMs);
    wasmTimes.total.push(r.totalMs);
  }
  results["wasm-bson (batch)"] = {
    serMs: median(wasmTimes.ser),
    deserMs: median(wasmTimes.deser),
    totalMs: median(wasmTimes.total),
    bytes: (await runLib("wasm")).bytes,
    count: docs.length,
  };

  if (tmpDir) rmSync(tmpDir, { recursive: true });

  // Table
  const names = Object.keys(results);
  console.log("  Results (median of " + runs + " runs)\n");
  console.log("  " + "Library".padEnd(22) + "Serialize (ms)".padStart(14) + "Deserialize (ms)".padStart(16) + "Total (ms)".padStart(12) + "Throughput (docs/s)".padStart(22) + "  Size");
  console.log("  " + "─".repeat(95));
  for (const name of names) {
    const r = results[name];
    const throughput = (r.count / r.totalMs) * 1000;
    console.log(
      "  " +
        name.padEnd(22) +
        r.serMs.toFixed(2).padStart(14) +
        r.deserMs.toFixed(2).padStart(16) +
        r.totalMs.toFixed(2).padStart(12) +
        throughput.toFixed(0).padStart(22) +
        "  " +
        formatBytes(r.bytes)
    );
  }
  console.log("  " + "─".repeat(95));

  // Chart: serialize throughput (docs/sec)
  const serChartData = names.map((name) => ({
    name,
    value: (results[name].count / results[name].serMs) * 1000,
  }));
  console.log(barChart(serChartData, 42, "Serialize throughput (docs/sec, higher is better)"));

  // Chart: deserialize throughput (docs/sec)
  const deserChartData = names.map((name) => ({
    name,
    value: (results[name].count / results[name].deserMs) * 1000,
  }));
  console.log(barChart(deserChartData, 42, "Deserialize throughput (docs/sec, higher is better)"));

  // Chart: overall performance (round-trip throughput, docs/sec)
  const overallChartData = names.map((name) => ({
    name,
    value: (results[name].count / results[name].totalMs) * 1000,
  }));
  console.log(barChart(overallChartData, 42, "Overall performance (round-trip docs/sec, higher is better)"));

  const mongoResult = results["MongoDB BSON"];
  const wasmResult = results["wasm-bson (batch)"];
  if (mongoResult && wasmResult) {
    const speedup = (1 - wasmResult.totalMs / mongoResult.totalMs) * 100;
    console.log("\n  wasm-bson (batch) vs MongoDB BSON: " + (speedup > 0 ? speedup.toFixed(1) + "% faster" : (-speedup).toFixed(1) + "% slower") + " (total time).\n");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
