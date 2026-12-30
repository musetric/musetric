use std::{
    sync::{
        Arc, Mutex,
        mpsc::{self, Receiver, Sender},
    },
    thread,
};

use musetric_native_engine::{
    Refused,
    remote::{Card, NowPlaying, Remote},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Runtime,
    ipc::Channel,
    plugin::{Builder, PluginHandle, TauriPlugin},
};

use crate::{MAIN_WINDOW, dead_page};

const PLUGIN_NAME: &str = "remote";
const PLUGIN_PACKAGE: &str = "com.musetric.client";
const PLUGIN_CLASS: &str = "RemotePlugin";

struct System<R: Runtime> {
    plugin: PluginHandle<R>,
    card: Arc<SystemCard>,
}

struct SystemCard(Mutex<Sender<Option<NowPlaying>>>);

impl SystemCard {
    fn send(&self, now: Option<NowPlaying>) {
        let sent = self.0.lock().map(|card| card.send(now));
        if !matches!(sent, Ok(Ok(()))) {
            log::error!("the system's card no longer follows the song");
        }
    }
}

impl Card for SystemCard {
    fn show(&self, now: &NowPlaying) {
        self.send(Some(*now));
    }

    fn clear(&self) {
        self.send(None);
    }
}

#[derive(Deserialize)]
#[serde(tag = "order", rename_all = "camelCase")]
enum Order {
    Play,
    Pause,
    Toggle,
    Seek { seconds: f64 },
    OutputGone,
    PlayWithoutFocus,
    PageGone,
}

impl Order {
    fn send<R: Runtime>(&self, app: &AppHandle<R>, remote: &Remote) -> Result<(), Refused> {
        match self {
            Self::Play => remote.play(),
            Self::Pause => remote.pause(),
            Self::Toggle => remote.toggle(),
            Self::Seek { seconds } => remote.seek(*seconds),
            Self::OutputGone => remote.lose_output(),
            Self::PlayWithoutFocus => {
                log::warn!("the song does not play: the system refused the audio focus");
                Ok(())
            }
            Self::PageGone => {
                log::error!("the page's process ended");
                if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                    dead_page::follow(window.as_ref());
                }
                Ok(())
            }
        }
    }
}

fn run<R: Runtime>(app: &AppHandle<R>, command: &str, payload: Value) -> Result<(), String> {
    app.state::<System<R>>()
        .plugin
        .run_mobile_plugin::<Value>(command, payload)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn show_now<R: Runtime>(app: &AppHandle<R>, shown: Option<NowPlaying>) -> Result<(), String> {
    let Some(now) = shown else {
        return run(app, "clear", json!({}));
    };
    let payload = json!({
        "playing": now.playing,
        "seconds": now.seconds,
        "speed": now.speed,
        "duration": now.duration,
    });
    run(app, "show", payload)
}

fn show_all<R: Runtime>(app: &AppHandle<R>, shown: &Receiver<Option<NowPlaying>>) {
    for now in shown {
        let last = shown.try_iter().last().unwrap_or(now);
        if let Err(error) = show_now(app, last) {
            log::error!("the system's card did not follow the song: {error}");
        }
    }
}

pub(crate) fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new(PLUGIN_NAME)
        .setup(|app, api| {
            let plugin = api.register_android_plugin(PLUGIN_PACKAGE, PLUGIN_CLASS)?;
            let (sender, shown) = mpsc::channel();
            let card = Arc::new(SystemCard(Mutex::new(sender)));
            app.manage(System { plugin, card });
            let shower = app.clone();
            thread::Builder::new()
                .name("musetric-card".to_owned())
                .spawn(move || show_all(&shower, &shown))?;
            Ok(())
        })
        .build()
}

pub(crate) fn card<R: Runtime>(app: &AppHandle<R>) -> Arc<dyn Card> {
    Arc::clone(&app.state::<System<R>>().card) as Arc<dyn Card>
}

pub(crate) fn follow<R: Runtime>(app: &AppHandle<R>, remote: Remote) -> Result<(), String> {
    let card = card(app);
    let ordered = app.clone();
    let orders = Channel::<Value>::new(move |body| {
        let order: Order = body.deserialize()?;
        if let Err(error) = order.send(&ordered, &remote) {
            log::warn!("the native engine refused the system's order: {error}");
            card.clear();
        }
        Ok(())
    });
    run(app, "follow", json!({ "orders": orders }))
}

pub(crate) fn release<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    run(app, "release", json!({}))
}

pub(crate) fn renew_page<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    run(app, "renewPage", json!({}))
}
