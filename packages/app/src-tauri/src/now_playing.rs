use std::sync::Arc;

use musetric_native_engine::{
    apple::card::{self, Label},
    remote::{Card, Remote},
};
use musetric_server::{BoxedError, EmbeddedServer};
use tauri::{AppHandle, Manager, Runtime};

const DEFAULT_COVER: &str = "media-artwork.png";

pub(crate) type SharedCard = Arc<card::SystemCard>;

fn read_label<R: Runtime>(app: &AppHandle<R>, project: i64) -> Result<Label, BoxedError> {
    let server = app
        .try_state::<EmbeddedServer>()
        .ok_or("the host is not running")?;
    let label = server.project_label(project)?;
    let fallback = app
        .asset_resolver()
        .get(DEFAULT_COVER.to_owned())
        .map(|asset| asset.bytes);
    Ok(Label {
        title: label.name,
        cover: label.preview,
        fallback,
    })
}

pub(crate) fn card<R: Runtime>(app: &AppHandle<R>) -> Arc<dyn Card> {
    Arc::clone(&app.state::<SharedCard>()) as Arc<dyn Card>
}

pub(crate) fn follow<R: Runtime>(app: &AppHandle<R>, remote: Remote) {
    app.state::<SharedCard>().follow(remote);
}

pub(crate) fn forget<R: Runtime>(app: &AppHandle<R>) {
    app.state::<SharedCard>().forget();
}

pub(crate) fn name<R: Runtime>(app: &AppHandle<R>, project: i64) {
    let card = SharedCard::clone(&app.state::<SharedCard>());
    let song = card.expect_song();
    let host = app.clone();
    tauri::async_runtime::spawn_blocking(move || match read_label(&host, project) {
        Ok(label) => card.name(song, label),
        Err(error) => log::warn!("the system's card has no name of the song: {error}"),
    });
}
