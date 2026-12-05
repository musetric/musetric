use musetric_native_engine::native::Interrupter;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Runtime,
    ipc::Channel,
    plugin::{Builder, PluginHandle, TauriPlugin},
};

const PLUGIN_NAME: &str = "interruptions";
const PLUGIN_PACKAGE: &str = "com.musetric.client";
const PLUGIN_CLASS: &str = "InterruptionsPlugin";

struct Interruptions<R: Runtime>(PluginHandle<R>);

pub(crate) fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new(PLUGIN_NAME)
        .setup(|app, api| {
            let handle = api.register_android_plugin(PLUGIN_PACKAGE, PLUGIN_CLASS)?;
            app.manage(Interruptions(handle));
            Ok(())
        })
        .build()
}

fn run<R: Runtime>(app: &AppHandle<R>, command: &str, payload: Value) -> Result<(), String> {
    app.state::<Interruptions<R>>()
        .0
        .run_mobile_plugin::<Value>(command, payload)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

pub(crate) fn follow<R: Runtime>(
    app: &AppHandle<R>,
    interrupter: Interrupter,
) -> Result<(), String> {
    let interrupts = Channel::<Value>::new(move |_| {
        if let Err(error) = interrupter.interrupt() {
            log::error!("the native engine did not stop for the system: {error}");
        }
        Ok(())
    });
    run(app, "follow", json!({ "interrupts": interrupts }))
}

pub(crate) fn release<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    run(app, "release", json!({}))
}
