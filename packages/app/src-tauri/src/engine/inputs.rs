use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Phone {
    model: String,
    built_in_ids: Vec<String>,
}

#[tauri::command]
pub(super) const fn prepare_input() -> Phone {
    Phone {
        model: String::new(),
        built_in_ids: Vec::new(),
    }
}

#[tauri::command]
pub(super) const fn output_volume() -> Value {
    Value::Null
}
