use serde_json::Value;
use std::{fs,path::Path};
fn validate(value:&Value)->Result<(),String>{if !value.is_object() || value.get("version").and_then(Value::as_u64)!=Some(1){return Err("Unsupported capture preferences; original preserved".into())}Ok(())}
pub fn write_with_limit(path: &Path, value: &Value, limit: usize) -> Result<(), String> {
    validate(value)?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    if bytes.len() > limit {
        return Err("Local data exceeds storage limit".into());
    }
    fs::create_dir_all(path.parent().ok_or("Settings directory missing")?)
        .map_err(|e| e.to_string())?;
    let temporary = path.with_extension("json.pending");
    let mut file = fs::File::create(&temporary).map_err(|e| e.to_string())?;
    use std::io::Write;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    drop(file);
    if path.exists() {
        fs::copy(path, path.with_extension("json.backup")).map_err(|e| e.to_string())?;
    }
    fs::rename(temporary, path).map_err(|e| format!("Cannot save settings: {e}"))
}

