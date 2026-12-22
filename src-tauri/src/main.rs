#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(target_os="macos")]
mod macos;
mod screenshot;
mod settings;
/// The only `generate_context!` call: a second one embeds Info.plist twice in macOS debug builds.
pub fn context()->tauri::Context<tauri::Wry>{tauri::generate_context!()}
fn main(){
 if std::env::args().nth(1).as_deref()==Some("--self-check"){
  let result=(||->Result<(),String>{let path=std::env::args().nth(2).ok_or("Receipt path missing")?;let context=context();let mut report=screenshot::self_check()?;report["productName"]=serde_json::json!(context.config().product_name);report["identifier"]=serde_json::json!(context.config().identifier);report["version"]=serde_json::json!(context.config().version);use std::io::Write;let mut f=std::fs::OpenOptions::new().create_new(true).write(true).open(path).map_err(|e|e.to_string())?;f.write_all(serde_json::to_string_pretty(&report).map_err(|e|e.to_string())?.as_bytes()).map_err(|e|e.to_string())})();if result.is_err(){std::process::exit(1)}return;
 }
 screenshot::run_standalone()
}
