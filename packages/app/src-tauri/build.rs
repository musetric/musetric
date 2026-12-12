use std::{env, error::Error};

use serde_json::Value;
use tauri_utils::{config::parse, platform::Target};

const PUBLISH_VARIABLE: &str = "MUSETRIC_PUBLISH";
const CONFIG_VARIABLE: &str = "TAURI_CONFIG";
const MICROPHONE_PLUGIN: &str = "microphone";
const MICROPHONE_COMMANDS: &[&str] = &["clock", "devices", "start", "stop", "watch"];
const ENGINE_PLUGIN: &str = "engine";
const ENGINE_COMMANDS: &[&str] = &[
    "clock",
    "open",
    "choose_output",
    "close",
    "command",
    "mount",
    "set_takes",
    "unmount",
    "metronome",
    "target",
    "measure",
    "measure_tap",
    "open_microphone",
    "close_microphone",
    "set_input_gain",
    "open_monitoring",
    "close_monitoring",
    "set_monitor_level",
    "set_monitor_reverb",
    "monitoring_state",
    "monitoring_levels",
    "simulate_monitoring_route",
    "limit_monitoring_delay",
    "stall_voice_input",
    "start_voice_loudness",
    "finish_voice_loudness",
    "watch_input_level",
    "calibrate",
    "stop_calibration",
    "start_loop_try",
    "read_loop_try",
    "keep_loop_tries",
    "start_take",
    "answer",
    "audio_devices",
    "watch_devices",
    "microphone_access",
    "open_microphone_settings",
    "prepare_input",
    "output_volume",
    "set_output_volume",
];

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo:rustc-check-cfg=cfg(development)");
    println!("cargo:rerun-if-env-changed={PUBLISH_VARIABLE}");
    println!("cargo:rerun-if-env-changed={CONFIG_VARIABLE}");
    if development()? {
        println!("cargo:rustc-cfg=development");
    }
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        ios::link_ios_plugins()?;
    }
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .plugin(
                MICROPHONE_PLUGIN,
                tauri_build::InlinedPlugin::new()
                    .commands(MICROPHONE_COMMANDS)
                    .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
            )
            .plugin(
                ENGINE_PLUGIN,
                tauri_build::InlinedPlugin::new()
                    .commands(ENGINE_COMMANDS)
                    .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
            ),
    )?;
    Ok(())
}

fn development() -> Result<bool, Box<dyn Error>> {
    let debug = env::var_os("CARGO_CFG_DEBUG_ASSERTIONS").is_some();
    Ok(match env::var("CARGO_CFG_TARGET_OS")?.as_str() {
        "ios" => identity_changed()?,
        "android" => debug || !published()?,
        _ => debug,
    })
}

fn identity_changed() -> Result<bool, Box<dyn Error>> {
    let (file, _) = parse::read_from(Target::Ios, &env::current_dir()?)?;
    let released = identifier(&file).ok_or("tauri.conf.json has no identifier")?;
    let given = match env::var(CONFIG_VARIABLE) {
        Ok(config) => serde_json::from_str::<Value>(&config)?,
        Err(env::VarError::NotPresent) => Value::Null,
        Err(error) => return Err(error.into()),
    };
    Ok(identifier(&given).is_some_and(|identifier| identifier != released))
}

fn identifier(config: &Value) -> Option<&str> {
    config.get("identifier").and_then(Value::as_str)
}

fn published() -> Result<bool, Box<dyn Error>> {
    match env::var(PUBLISH_VARIABLE) {
        Err(env::VarError::NotPresent) => Ok(false),
        Ok(value) if value == "false" => Ok(false),
        Ok(value) if value == "true" => Ok(true),
        Ok(value) => Err(format!("{PUBLISH_VARIABLE} must be true or false, got {value}").into()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(target_os = "macos")]
mod ios {
    use std::{
        env,
        error::Error,
        fs,
        path::{Path, PathBuf},
    };

    const LIBRARY: &str = "musetric-ios";
    const PACKAGE: &str = "ios";
    const TAURI_API: &str = ".tauri/tauri-api";
    const SKIPPED: [&str; 3] = [".build", "Package.resolved", "Tests"];

    pub(crate) fn link_ios_plugins() -> Result<(), Box<dyn Error>> {
        let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?);
        let tauri_api = PathBuf::from(env::var("DEP_TAURI_IOS_LIBRARY_PATH")?);
        let copy = manifest.join(TAURI_API);
        if copy.exists() {
            fs::remove_dir_all(&copy)?;
        }
        copy_folder(&tauri_api, &copy)?;
        println!("cargo:rerun-if-changed={PACKAGE}");
        tauri_utils::build::link_apple_library(LIBRARY, manifest.join(PACKAGE));
        Ok(())
    }

    fn copy_folder(source: &Path, target: &Path) -> Result<(), Box<dyn Error>> {
        fs::create_dir_all(target)?;
        for listed in fs::read_dir(source)? {
            let entry = listed?;
            let name = entry.file_name();
            if SKIPPED.iter().any(|skipped| name == *skipped) {
                continue;
            }
            let from = entry.path();
            let to = target.join(&name);
            if entry.file_type()?.is_dir() {
                copy_folder(&from, &to)?;
            } else {
                fs::copy(&from, &to)?;
            }
        }
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
mod ios {
    use std::error::Error;

    pub(crate) fn link_ios_plugins() -> Result<(), Box<dyn Error>> {
        Err("iOS builds need a macOS host".into())
    }
}
