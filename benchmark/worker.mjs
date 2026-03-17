#!/usr/bin/env node
/**
 * Worker for parallel BSON benchmark. Runs serialize → deserialize on a chunk of docs.
 * Receives: { lib, docs, inMemory }
 * Returns: { serMs, deserMs, totalMs, bytes, count }
 */
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

async function run() {
  const { lib, docs, inMemory } = workerData;
  const jsonStrings = docs.map((d) => JSON.stringify(d));

  if (lib === "wasm") {
    const { api } = await import("../generated/wasm_bson.js");
    const t0 = performance.now();
    const serialized = api.serializeBatch(jsonStrings);
    const serMs = performance.now() - t0;
    const bytes = Buffer.concat(serialized.map((b) => Buffer.from(b)));
    const t1 = performance.now();
    const chunks = [];
    let offset = 0;
    while (offset < bytes.length) {
      const len = bytes.readUInt32LE(offset);
      chunks.push(bytes.subarray(offset, offset + len));
      offset += len;
    }
    api.deserializeBatch([...chunks]);
    const deserMs = performance.now() - t1;
    parentPort.postMessage({ serMs, deserMs, totalMs: serMs + deserMs, bytes: bytes.length, count: docs.length });
    return;
  }

  if (lib === "mongo") {
    const m = await import("bson");
    const B = m.default ?? m;
    const t0 = performance.now();
    const buffers = docs.map((d) => B.serialize(d));
    const serMs = performance.now() - t0;
    const combined = Buffer.concat(buffers);
    const t1 = performance.now();
    let offset = 0;
    while (offset < combined.length) {
      const len = combined.readUInt32LE(offset);
      B.deserialize(combined.subarray(offset, offset + len));
      offset += len;
    }
    const deserMs = performance.now() - t1;
    parentPort.postMessage({ serMs, deserMs, totalMs: serMs + deserMs, bytes: combined.length, count: docs.length });
    return;
  }

  if (lib === "jsonpack") {
    const bsonModule = require("@jsonjoy.com/json-pack/lib/bson");
    const writerModule = require("@jsonjoy.com/buffers/lib/Writer");
    const Writer = writerModule.Writer ?? writerModule.default?.Writer;
    const BsonEncoder = bsonModule.BsonEncoder ?? bsonModule.default?.BsonEncoder;
    const BsonDecoder = bsonModule.BsonDecoder ?? bsonModule.default?.BsonDecoder;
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
    const t1 = performance.now();
    let offset = 0;
    while (offset < combined.length) {
      const len = combined.readUInt32LE(offset);
      decoder.decode(combined.subarray(offset, offset + len));
      offset += len;
    }
    const deserMs = performance.now() - t1;
    parentPort.postMessage({ serMs, deserMs, totalMs: serMs + deserMs, bytes: combined.length, count: docs.length });
    return;
  }

  throw new Error("Unknown lib: " + lib);
}

run().catch((e) => {
  parentPort.postMessage({ error: e.message });
});