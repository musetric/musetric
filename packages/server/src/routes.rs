mod analysis;
mod audio;
mod item;
mod log;
mod mixdown;
mod models;
mod preview;
mod processing;
mod project;
mod recording;
mod status;

use std::{path::PathBuf, sync::Arc};

use musetric_gpu::ExecutorHost;

use axum::{Router, middleware::from_fn_with_state};

use musetric_jobs::Queue;

pub(crate) use audio::read_stem_files;

use crate::{
    analysis::{ExecutorTurn, models::ModelPins},
    kept_log::KeptLog,
    mixdown::Mixdowns,
    once::{Changes, change_once},
    realtime,
    realtime::Rooms,
    storage::Storage,
};

#[derive(Clone)]
pub(crate) struct RouteState {
    pub(crate) rooms: Arc<Rooms>,
    pub(crate) storage: Arc<Storage>,
    pub(crate) queue: Arc<Queue>,
    pub(crate) executor: Arc<ExecutorHost>,
    pub(crate) turn: ExecutorTurn,
    pub(crate) models_path: PathBuf,
    pub(crate) pins: Arc<ModelPins>,
    pub(crate) mixdowns: Arc<Mixdowns>,
    pub(crate) log: Arc<KeptLog>,
}

pub(crate) fn create_router(state: RouteState) -> Router {
    analysis::create_router()
        .merge(audio::create_router())
        .merge(log::create_router())
        .merge(mixdown::create_router())
        .merge(models::create_router())
        .merge(preview::create_router())
        .merge(processing::create_router())
        .merge(project::create_router())
        .merge(recording::create_router())
        .merge(status::create_router())
        .merge(realtime::create_router())
        .layer(from_fn_with_state(
            Arc::new(Changes::default()),
            change_once,
        ))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::{
        Router,
        body::Body,
        http::{
            Request, StatusCode,
            header::{CACHE_CONTROL, ETAG, IF_NONE_MATCH},
        },
        response::Response,
    };
    use http_body_util::BodyExt;
    use musetric_gpu::ExecutorSessionOptions;
    use serde_json::json;
    use tower::ServiceExt;

    use super::create_router;
    use crate::test_workspace::{FakePage, Workspace, create_route_state};

    const RECORDING_PIECES_URL: &str = "/api/audio/project/1/recording/1/pieces";
    const RECORDINGS_URL: &str = "/api/project/1/recording";
    const PROJECT_URL: &str = "/api/project/1";
    const KEY_URL: &str = "/api/key/project/1";
    const STEMS_URL: &str = "/api/audio/project/1/stems";
    const LEAD_URL: &str = "/api/audio/project/1/master/lead/content";
    const PAUSE_URL: &str = "/api/processing/pause";
    const CREATE_RECORDING: &str = "
      INSERT INTO Recording (id, projectId, name, active) VALUES (1, 1, 'Recording 1', 1);
    ";
    const CREATE_PROJECT: &str = "
      INSERT INTO Project (id, name, sampleRate, frameCount)
      VALUES (1, 'Fixture project', 44100, 441000);
    ";

    async fn read_body(response: Response<Body>) -> String {
        let payload = response
            .into_body()
            .collect()
            .await
            .expect("the body should be readable")
            .to_bytes();
        String::from_utf8(payload.to_vec()).expect("the body should be text")
    }

    async fn send(router: Router, method: &str, url: &str, body: &str) -> Response<Body> {
        let request = Request::builder()
            .method(method)
            .uri(url)
            .header("content-type", "application/json")
            .body(Body::from(body.to_owned()))
            .expect("the request should be valid");
        router
            .oneshot(request)
            .await
            .expect("the router should answer")
    }

    async fn request(router: Router, url: &str) -> Response<Body> {
        let request = Request::builder()
            .uri(url)
            .body(Body::empty())
            .expect("the request should be valid");
        router
            .oneshot(request)
            .await
            .expect("the router should answer")
    }

    #[tokio::test]
    async fn refuses_to_switch_the_recording_while_a_take_is_saved() {
        let workspace = Workspace::new();
        workspace.seed(CREATE_PROJECT);
        workspace.seed(CREATE_RECORDING);
        let state = create_route_state(&workspace, workspace.create_storage()).await;
        let saving = state.rooms.begin_edit(1).expect("the room should be free");
        let router = create_router(state.clone());

        let created = send(
            router.clone(),
            "POST",
            &format!("{RECORDINGS_URL}/create"),
            "",
        )
        .await;
        let renamed = send(
            router.clone(),
            "PATCH",
            &format!("{RECORDINGS_URL}/1/edit"),
            "{\"name\":\"Warm up\"}",
        )
        .await;

        assert_eq!(created.status(), StatusCode::CONFLICT);
        assert_eq!(renamed.status(), StatusCode::OK);
        state.rooms.end_session(1, saving);
        let freed = send(router, "POST", &format!("{RECORDINGS_URL}/create"), "").await;
        assert_eq!(freed.status(), StatusCode::OK);
    }

    fn take_form(start_frame: u32, samples: &[f32]) -> (String, Vec<u8>) {
        let boundary = "loop-try";
        let mut body = Vec::new();
        let fields = [
            ("takeId", "0b7c1f7e-4a43-4c0e-9d55-0f3a51c1f0aa".to_owned()),
            ("startFrame", start_frame.to_string()),
            ("movedFrames", "0".to_owned()),
            ("tempo", "1".to_owned()),
            ("transpose", "0".to_owned()),
            ("octave", "0".to_owned()),
            ("gainDb", "0".to_owned()),
            ("sampleRate", "44100".to_owned()),
            ("frameCount", "441000".to_owned()),
        ];
        for (name, value) in fields {
            body.extend_from_slice(
                format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
                )
                .as_bytes(),
            );
        }
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"samples\"; filename=\"take.f32\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        for sample in samples {
            body.extend_from_slice(&sample.to_le_bytes());
        }
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        (format!("multipart/form-data; boundary={boundary}"), body)
    }

    async fn send_take(router: Router, start_frame: u32, samples: &[f32]) -> Response<Body> {
        let (content_type, body) = take_form(start_frame, samples);
        let request = Request::builder()
            .method("POST")
            .uri(format!("{RECORDINGS_URL}/1/take"))
            .header("content-type", content_type)
            .body(Body::from(body))
            .expect("the request should be valid");
        router
            .oneshot(request)
            .await
            .expect("the router should answer")
    }

    #[tokio::test]
    async fn inserts_a_loop_try_as_the_fresh_take() {
        let workspace = Workspace::new();
        workspace.seed(CREATE_PROJECT);
        workspace.seed(CREATE_RECORDING);
        let state = create_route_state(&workspace, workspace.create_storage()).await;
        let saving = state.rooms.begin_edit(1).expect("the room should be free");
        let router = create_router(state.clone());

        let refused = send_take(router.clone(), 4410, &[0.5; 8]).await;
        assert_eq!(refused.status(), StatusCode::CONFLICT);
        state.rooms.end_session(1, saving);

        let inserted = send_take(router.clone(), 4410, &[0.5; 8]).await;
        assert_eq!(inserted.status(), StatusCode::OK);
        let response = request(router, RECORDING_PIECES_URL).await;
        let listed: serde_json::Value =
            serde_json::from_str(&read_body(response).await).expect("the pieces should be json");
        let pieces = listed["pieces"]
            .as_array()
            .expect("the pieces should be a list");
        assert_eq!(pieces.len(), 1);
        assert_eq!(pieces[0]["songStartFrame"], 4410);
        assert_eq!(pieces[0]["frameCount"], 8);
    }

    #[tokio::test]
    async fn stops_the_job_a_paused_step_leaves_on_the_page() {
        let workspace = Workspace::new();
        let state = create_route_state(&workspace, workspace.create_storage()).await;
        let mut page = FakePage::attach(&state.executor).await;
        let step = Arc::clone(&state.turn).lock_owned().await;
        let session = state.executor.open(ExecutorSessionOptions {
            label: "Analysis".to_owned(),
            require_shader_f16: true,
            on_phase: Arc::new(|_| {}),
            units: None,
        });
        session
            .wait_ready()
            .await
            .expect("the page should be ready");
        let _ticket = session
            .send_job("musetricAiSeparate", &json!({}))
            .expect("the job should be sent");
        let router = create_router(state.clone());

        let paused = send(router, "POST", PAUSE_URL, r#"{"paused":true}"#).await;
        drop(session);
        drop(step);

        assert_eq!(paused.status(), StatusCode::OK);
        assert_eq!(page.heard_until_closed().await, ["job", "reload"]);
    }

    async fn open_song(key: &str, picture: &str) -> (Workspace, Router) {
        let workspace = Workspace::new();
        workspace.seed(CREATE_PROJECT);
        workspace.seed(&format!(
            "INSERT INTO Key (projectId, blobId) VALUES (1, 'key-of-{key}');
             INSERT INTO Preview (projectId, blobId, filename, contentType)
             VALUES (1, '{picture}', 'cover.png', 'image/png');"
        ));
        workspace.add_blob(&format!("key-of-{key}"), key);
        workspace.add_blob(picture, picture);
        let state = create_route_state(&workspace, workspace.create_storage()).await;
        let router = create_router(state);
        (workspace, router)
    }

    #[tokio::test]
    async fn a_song_with_the_number_of_an_old_one_gives_its_own_answers() {
        let (_old, old) = open_song("Gm", "old-cover").await;
        let held = request(old, KEY_URL).await;
        let mark = held.headers()[ETAG].clone();
        assert_eq!(held.headers()[CACHE_CONTROL], "public, max-age=0");

        let (_new, new) = open_song("F", "new-cover").await;
        let asked = Request::builder()
            .uri(KEY_URL)
            .header(IF_NONE_MATCH, mark)
            .body(Body::empty())
            .expect("the request should be valid");
        let answered = new.clone().oneshot(asked).await.expect("an answer");
        assert_eq!(answered.status(), StatusCode::OK);
        assert_eq!(read_body(answered).await, "F");

        let song: serde_json::Value =
            serde_json::from_str(&read_body(request(new.clone(), PROJECT_URL).await).await)
                .expect("the song should be json");
        assert_eq!(song["previewUrl"], "/api/preview/new-cover");
        let picture = request(new.clone(), "/api/preview/new-cover").await;
        assert_eq!(picture.status(), StatusCode::OK);
        assert_eq!(read_body(picture).await, "new-cover");
        let by_number = request(new, "/api/preview/1").await;
        assert_eq!(by_number.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn a_stem_made_anew_is_not_found_at_the_address_of_the_one_before() {
        let workspace = Workspace::new();
        workspace.seed(CREATE_PROJECT);
        workspace.seed(
            "INSERT INTO AudioMaster (projectId, type, blobId) VALUES
             (1, 'lead', 'first-lead'), (1, 'backing', 'backing'),
             (1, 'instrumental', 'instrumental');",
        );
        workspace.add_blob("first-lead", "first");
        workspace.add_blob("second-lead", "second");
        let state = create_route_state(&workspace, workspace.create_storage()).await;
        let router = create_router(state);
        let first = request(router.clone(), &format!("{LEAD_URL}/first-lead")).await;
        assert_eq!(first.headers()[CACHE_CONTROL], "public, max-age=86400");
        assert_eq!(read_body(first).await, "first");

        workspace.seed("UPDATE AudioMaster SET blobId = 'second-lead' WHERE type = 'lead';");
        let stems: serde_json::Value =
            serde_json::from_str(&read_body(request(router.clone(), STEMS_URL).await).await)
                .expect("the stems should be json");
        assert_eq!(stems["lead"], "second-lead");
        assert_eq!(stems["backing"], "backing");
        let gone = request(router.clone(), &format!("{LEAD_URL}/first-lead")).await;
        assert_eq!(gone.status(), StatusCode::NOT_FOUND);
        let second = request(router, &format!("{LEAD_URL}/second-lead")).await;
        assert_eq!(read_body(second).await, "second");
    }
}
