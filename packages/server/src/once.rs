use std::sync::{
    Arc, Mutex, PoisonError,
    atomic::{AtomicBool, Ordering},
};

use axum::{
    Error,
    body::{Body, Bytes, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::Response,
};
use futures_util::{StreamExt, TryStreamExt, stream::unfold};
use tokio::{
    select, spawn,
    sync::{Mutex as TurnMutex, watch},
};

use crate::failure::{Failure, finish};

const NAME_HEADER: &str = "idempotency-key";
const KEPT_ANSWERS: usize = 128;
const SENT_AGAIN: &str = "The request was sent again";

#[derive(PartialEq, Eq)]
struct ChangeName {
    method: Method,
    path: String,
    given: HeaderValue,
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    body: Bytes,
}

struct Change {
    name: ChangeName,
    sent: watch::Sender<u32>,
    answer: TurnMutex<Option<Answer>>,
}

#[derive(Default)]
pub(crate) struct Changes {
    named: Mutex<Vec<Arc<Change>>>,
}

pub(crate) async fn change_once(
    State(changes): State<Arc<Changes>>,
    request: Request,
    next: Next,
) -> Response<Body> {
    let Some(name) = read_name(&request) else {
        return next.run(request).await;
    };
    let (change, turn) = changes.find(name);
    spawn(async move { change.answer(turn, request, next).await })
        .await
        .unwrap_or_else(|failure| finish(Err(Failure::failed(failure))))
}

fn read_name(request: &Request) -> Option<ChangeName> {
    if request.method().is_safe() {
        return None;
    }
    Some(ChangeName {
        method: request.method().clone(),
        path: request.uri().path().to_owned(),
        given: request.headers().get(NAME_HEADER)?.clone(),
    })
}

impl Changes {
    fn find(&self, name: ChangeName) -> (Arc<Change>, u32) {
        let mut named = self.named.lock().unwrap_or_else(PoisonError::into_inner);
        named.retain(|known| known.is_answered() || Arc::strong_count(known) > 1);
        if named.iter().filter(|known| known.is_answered()).count() > KEPT_ANSWERS
            && let Some(oldest) = named.iter().position(|known| known.is_answered())
        {
            named.remove(oldest);
        }
        let found = named.iter().find(|known| known.name == name).cloned();
        let change = found.unwrap_or_else(|| {
            let added = Arc::new(Change {
                name,
                sent: watch::Sender::new(0),
                answer: TurnMutex::default(),
            });
            named.push(Arc::clone(&added));
            added
        });
        change.sent.send_modify(|turn| *turn += 1);
        let turn = *change.sent.borrow();
        (change, turn)
    }
}

impl Change {
    fn is_answered(&self) -> bool {
        self.answer.try_lock().is_ok_and(|answer| answer.is_some())
    }

    async fn answer(&self, turn: u32, request: Request, next: Next) -> Response<Body> {
        let mut kept = self.answer.lock().await;
        if let Some(answer) = &*kept {
            let response = answer.response();
            drop(kept);
            let mut unread = request.into_body().into_data_stream();
            while let Some(Ok(_)) = unread.next().await {}
            return response;
        }
        let broken = Arc::new(AtomicBool::new(false));
        let followed = request.map(|body| self.follow(turn, body, Arc::clone(&broken)));
        let (parts, written) = next.run(followed).await.into_parts();
        let body = match to_bytes(written, usize::MAX).await {
            Ok(body) => body,
            Err(error) => return finish(Err(Failure::failed(error))),
        };
        let answer = Answer {
            status: parts.status,
            headers: parts.headers,
            body,
        };
        let response = answer.response();
        if !broken.load(Ordering::Acquire) {
            *kept = Some(answer);
        }
        response
    }

    fn follow(&self, turn: u32, body: Body, broken: Arc<AtomicBool>) -> Body {
        let unread = (body.into_data_stream(), self.sent.subscribe());
        let chunks = unfold(unread, move |(mut chunks, mut sent)| async move {
            let chunk = select! {
                read = chunks.next() => read?,
                _ = sent.wait_for(|newest| *newest > turn) => Err(Error::new(SENT_AGAIN)),
            };
            Some((chunk, (chunks, sent)))
        });
        Body::from_stream(chunks.inspect_err(move |_| broken.store(true, Ordering::Release)))
    }
}

impl Answer {
    fn response(&self) -> Response<Body> {
        let mut response = Response::new(Body::from(self.body.clone()));
        *response.status_mut() = self.status;
        *response.headers_mut() = self.headers.clone();
        response
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use axum::{
        Error, Router,
        body::{Body, Bytes, to_bytes},
        extract::State,
        http::{Request, StatusCode},
        middleware::from_fn_with_state,
        routing::post,
    };
    use futures_util::stream::iter;
    use tower::ServiceExt;

    use super::{Changes, NAME_HEADER, change_once};

    async fn add(State(songs): State<Arc<AtomicUsize>>, song: String) -> String {
        let number = songs.fetch_add(1, Ordering::Relaxed) + 1;
        format!("{song}, number {number}")
    }

    async fn send(router: &Router, song: Body) -> (StatusCode, Bytes) {
        let request = Request::post("/song")
            .header(NAME_HEADER, "one press")
            .body(song)
            .expect("the request should be valid");
        let response = router
            .clone()
            .oneshot(request)
            .await
            .expect("the router should answer");
        let status = response.status();
        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("the body should be readable");
        (status, body)
    }

    #[tokio::test]
    async fn a_song_whose_upload_broke_off_is_added_once_by_the_requests_after_it() {
        let songs = Arc::new(AtomicUsize::new(0));
        let router = Router::new()
            .route("/song", post(add))
            .layer(from_fn_with_state(
                Arc::new(Changes::default()),
                change_once,
            ))
            .with_state(Arc::clone(&songs));
        let half = iter([
            Ok(Bytes::from_static(b"half a")),
            Err(Error::new("the line broke")),
        ]);

        let (broken, _) = send(&router, Body::from_stream(half)).await;
        let second = send(&router, Body::from("a song")).await;
        let third = send(&router, Body::from("a song")).await;

        assert_eq!(broken, StatusCode::BAD_REQUEST);
        assert_eq!(
            second,
            (StatusCode::OK, Bytes::from_static(b"a song, number 1"))
        );
        assert_eq!(third, second);
        assert_eq!(songs.load(Ordering::Relaxed), 1);
    }
}
