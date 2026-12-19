use std::{path::PathBuf, sync::Arc};

use axum::Router;
use musetric_gpu::ExecutorHost;
use musetric_jobs::Queue;

use crate::{
    analysis::{ExecutorTurn, models::ModelPins},
    frontend,
    frontend::Frontend,
    mixdown::Mixdowns,
    realtime::Rooms,
    routes,
    routes::RouteState,
    storage::Storage,
};

pub(crate) struct RouterOptions {
    pub(crate) frontend: Frontend,
    pub(crate) rooms: Arc<Rooms>,
    pub(crate) storage: Arc<Storage>,
    pub(crate) queue: Arc<Queue>,
    pub(crate) executor: Arc<ExecutorHost>,
    pub(crate) turn: ExecutorTurn,
    pub(crate) models_path: PathBuf,
    pub(crate) pins: Arc<ModelPins>,
}

pub(crate) fn create_router(options: RouterOptions) -> Router {
    let state = RouteState {
        rooms: options.rooms,
        mixdowns: Arc::new(Mixdowns::create(&options.storage.work_path)),
        storage: options.storage,
        queue: options.queue,
        executor: options.executor,
        turn: options.turn,
        models_path: options.models_path,
        pins: options.pins,
    };
    routes::create_router(state).merge(frontend::create_router(options.frontend))
}
