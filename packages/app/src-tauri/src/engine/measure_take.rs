use musetric_server::EmbeddedServer;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, ipc::Response};

use crate::blocking::blocking;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Created {
    recording_id: i64,
}

#[tauri::command]
pub(super) async fn measure_create<R: Runtime>(
    app: AppHandle<R>,
    project: i64,
    nonce: String,
) -> Result<Created, String> {
    let server = app
        .try_state::<EmbeddedServer>()
        .ok_or("The measure recording could not be created")?;
    let recording_id = server
        .measure_create(project, &nonce)
        .await
        .map_err(str::to_owned)?;
    Ok(Created { recording_id })
}

#[tauri::command]
pub(super) async fn measure_bind<R: Runtime>(
    app: AppHandle<R>,
    nonce: String,
    take_id: String,
) -> Result<(), String> {
    let server = app
        .try_state::<EmbeddedServer>()
        .ok_or("The measure take is not available")?;
    server
        .measure_bind(&nonce, &take_id)
        .await
        .map_err(str::to_owned)
}

#[tauri::command]
pub(super) async fn measure_fresh<R: Runtime>(
    app: AppHandle<R>,
    nonce: String,
) -> Result<Response, String> {
    blocking(move || {
        let server = app
            .try_state::<EmbeddedServer>()
            .ok_or("The measure snapshot is unavailable")?;
        let bytes = server.measure_fresh(&nonce).map_err(str::to_owned)?;
        Ok(Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub(super) async fn measure_cancel<R: Runtime>(
    app: AppHandle<R>,
    nonce: String,
) -> Result<(), String> {
    let server = app
        .try_state::<EmbeddedServer>()
        .ok_or("The measure cleanup is pending")?;
    server.measure_cancel(&nonce).await.map_err(str::to_owned)
}
