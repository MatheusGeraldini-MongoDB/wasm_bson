# wasm-bson Serialization Review

## Current Flow

```
JSON string (from JS) → serde_json::from_str → serde_json::Value → bson::serialize_to_buffer/vec → BSON bytes
```

### Single (`serialize`)
- `serde_json::from_str(&json)` → `Value` (allocates full tree)
- `serialize_to_vec(&value)` → allocates new `Vec`, writes BSON

### Batch (`serialize_batch`)
- Reuses a single `Vec` buffer via `serialize_to_buffer` + `std::mem::take`
- `buf.reserve(json.len())` before each serialize
- One allocation per output doc (unavoidable for `Vec<Vec<u8>>` result)

---

## Identified Bottlenecks

### 1. JSON parsing (primary)
`serde_json::from_str` builds a full `serde_json::Value` tree. Every object, array, string, and number allocates. This is likely the dominant cost, especially for larger documents.

### 2. BSON serialization (secondary)
`serialize_to_buffer` uses the bson crate’s `raw::Serializer`, which writes directly to the buffer. No extra intermediate structures. The bson path is already efficient.

### 3. Buffer sizing
`buf.reserve(json.len())` uses JSON length as a hint. BSON is often 60–90% of JSON size, so this may over-reserve slightly, but avoids reallocations.

---

## Possible Improvements

### A. Faster JSON parsing (high impact, needs benchmarking)

| Option | Notes |
|--------|------|
| **simd-json** | Previously tried and reverted (slower in WASM). Could be retried with `RUSTFLAGS="-C target-feature=+simd128"` for wasm32. |
| **json-steroids** | Claims ~1.6x faster dynamic JSON parsing. Worth testing in WASM. |
| **serde_json_wasm** | Targets WASM but does not support `Value`; would require a different design. |

### B. Alternative intermediate type (medium impact, needs benchmarking)

```rust
// Current
let value: Value = serde_json::from_str(&json)?;
serialize_to_buffer(&value, &mut buf)?;

// Alternative: bson::Document
let doc: Document = serde_json::from_str(&json)?;
serialize_to_buffer(&doc, &mut buf)?;
```

`Document` is `IndexMap<String, Bson>`. Allocation patterns may differ from `Value`; benchmark to see if it helps.

### C. Buffer reserve heuristic (low impact)

BSON is often smaller than JSON. A tighter reserve could reduce memory:

```rust
// Current
buf.reserve(json.len());

// Tighter (BSON often ~75% of JSON)
buf.reserve((json.len() * 3) / 4);
```

If the estimate is too low, a single reallocation will occur. Safe to try.

### D. `serialize_to_raw_document_buf` (no benefit)

In bson 3.x, `serialize_to_raw_document_buf` internally calls `serialize_to_vec` and then wraps the result. It adds work, so it is not an optimization.

### E. API change: avoid JSON in Rust (high impact, breaking)

If the JS side could pass a structured representation (e.g. via a custom binary format or WIT `list` of primitives), JSON parsing in Rust could be avoided. This would be a larger API change.

---

## Recommendations

1. **Benchmark `json-steroids`** – Drop-in replacement for `serde_json` for `from_str` → `Value`. Measure in WASM.
2. **Retry `simd-json` with SIMD** – Build with `RUSTFLAGS="-C target-feature=+simd128"` and compare.
3. **Try `Document` instead of `Value`** – Quick change; benchmark both.
4. **Tighten buffer reserve** – Use `(json.len() * 3) / 4` and verify no regressions.

---

## Files

- `src/lib.rs` – Serialization implementation
- `Cargo.toml` – Dependencies (bson 3.0, serde_json 1)
