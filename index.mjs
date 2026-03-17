import { api } from "./generated/wasm_bson.js";

// === Single document operations ===
console.log("=== Single Document ===");
const json = JSON.stringify({ foo: 1, bar: "baz" });
const bsonBytes = api.serialize(json);
const jsonString = api.deserialize(bsonBytes);
console.log("Round-tripped JSON:", jsonString);

// === Batch operations ===
console.log("\n=== Batch Operations ===");
const docs = [
    { id: 1, name: "Alice", active: true },
    { id: 2, name: "Bob", active: false },
    { id: 3, name: "Charlie", tags: ["admin", "user"] },
];

// Batch serialize: JSON[] -> BSON[]
const jsonStrings = docs.map((d) => JSON.stringify(d));
console.log(`Serializing ${jsonStrings.length} documents...`);
const bsonBatch = api.serializeBatch(jsonStrings);
console.log(`Produced ${bsonBatch.length} BSON documents`);
console.log(`Total BSON size: ${bsonBatch.reduce((sum, b) => sum + b.length, 0)} bytes`);

// Batch deserialize: BSON[] -> JSON[]
console.log(`\nDeserializing ${bsonBatch.length} documents...`);
const resultJsons = api.deserializeBatch(bsonBatch);
console.log("Results:");
resultJsons.forEach((j, i) => console.log(`  [${i}] ${j}`));
