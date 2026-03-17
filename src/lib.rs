use bson::raw::RawDocumentBuf;
use bson::serialize_to_buffer;
use bson::serialize_to_vec;
use bson::Document;
use serde_json;

wit_bindgen::generate!({
    path: "wit",
    world: "bson",
});

struct BsonApi;

export!(BsonApi);

impl exports::mongo::bson::api::Guest for BsonApi {
    fn deserialize(bson_bytes: Vec<u8>) -> Result<String, String> {
        // Zero-copy: validate and wrap bytes without full parsing
        let raw_doc = RawDocumentBuf::from_bytes(bson_bytes)
            .map_err(|e| e.to_string())?;
        // RawDocumentBuf -> JSON string (only parses elements as needed)
        serde_json::to_string(&raw_doc).map_err(|e| e.to_string())
    }

    fn serialize(json: String) -> Result<Vec<u8>, String> {
        // JSON -> Document (bson), then serialize to BSON
        let doc: Document = serde_json::from_str(&json).map_err(|e| e.to_string())?;
        serialize_to_vec(&doc).map_err(|e| e.to_string())
    }

    fn deserialize_batch(docs: Vec<Vec<u8>>) -> Result<Vec<String>, String> {
        let mut results = Vec::with_capacity(docs.len());
        for (i, bson_bytes) in docs.into_iter().enumerate() {
            let raw_doc = RawDocumentBuf::from_bytes(bson_bytes)
                .map_err(|e| format!("doc[{}]: {}", i, e))?;
            let json = serde_json::to_string(&raw_doc)
                .map_err(|e| format!("doc[{}]: {}", i, e))?;
            results.push(json);
        }
        Ok(results)
    }

    fn serialize_batch(jsons: Vec<String>) -> Result<Vec<Vec<u8>>, String> {
        let mut results = Vec::with_capacity(jsons.len());
        let mut buf = Vec::new();
        for (i, json) in jsons.into_iter().enumerate() {
            let doc: Document = serde_json::from_str(&json)
                .map_err(|e| format!("doc[{}]: {}", i, e))?;
            buf.clear();
            buf.reserve(json.len());
            serialize_to_buffer(&doc, &mut buf)
                .map_err(|e| format!("doc[{}]: {}", i, e))?;
            results.push(std::mem::take(&mut buf));
        }
        Ok(results)
    }
}
