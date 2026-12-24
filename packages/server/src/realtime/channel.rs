use std::time::Duration;

use axum::{
    body::Bytes,
    extract::ws::{Message, WebSocket},
};
use futures_util::{
    SinkExt, StreamExt,
    stream::{SplitSink, SplitStream},
};
use tokio::{
    sync::{
        mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
        oneshot, watch,
    },
    task::JoinHandle,
    time::{Instant, Interval, MissedTickBehavior, interval_at, sleep, sleep_until},
};

use crate::realtime::{events, rooms::Outgoing};

pub(crate) const CLOSE_GOING_AWAY: u16 = 1001;
pub(crate) const CLOSE_UNSUPPORTED: u16 = 1003;
pub(crate) const CLOSE_POLICY: u16 = 1008;
pub(crate) const CLOSE_INTERNAL: u16 = 1011;

const CLOSING_WAIT: Duration = Duration::from_secs(1);

#[derive(Clone, Copy)]
pub(crate) struct Heartbeat {
    pub(crate) interval: Duration,
    pub(crate) silence: Duration,
}

pub(crate) const HEARTBEAT: Heartbeat = Heartbeat {
    interval: Duration::from_secs(1),
    silence: Duration::from_secs(4),
};

fn every(period: Duration) -> Interval {
    let mut ticks = interval_at(Instant::now() + period, period);
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    ticks
}

struct Patience {
    closing: watch::Receiver<bool>,
    silence: Duration,
    last_call: Option<Instant>,
}

impl Patience {
    async fn run_out(&mut self) {
        tokio::select! {
            () = sleep(self.silence) => {}
            () = hear_closing(&mut self.closing) => {
                let last_call = self.last_call.get_or_insert_with(|| Instant::now() + CLOSING_WAIT);
                sleep_until(*last_call).await;
            }
        }
    }
}

async fn hear_closing(closing: &mut watch::Receiver<bool>) {
    let _ = closing.wait_for(|closed| *closed).await;
}

enum Order {
    Flush(oneshot::Sender<()>),
    Last(Vec<Message>, oneshot::Sender<()>),
}

struct Writer {
    sink: SplitSink<WebSocket, Message>,
    outgoing: UnboundedReceiver<Outgoing>,
    orders: UnboundedReceiver<Order>,
    patience: Patience,
    beats: Interval,
    left: watch::Sender<bool>,
}

impl Writer {
    async fn run(mut self) {
        loop {
            let sent = tokio::select! {
                next = self.outgoing.recv(), if !*self.left.borrow() => {
                    if let Some(queued) = next {
                        self.send(queued).await
                    } else {
                        self.left.send_replace(true);
                        true
                    }
                }
                _ = self.beats.tick() => self.beat().await,
                order = self.orders.recv() => match order {
                    Some(Order::Flush(done)) => {
                        let sent = self.flush().await;
                        let _ = done.send(());
                        sent
                    }
                    Some(Order::Last(messages, done)) => {
                        self.send_last(messages).await;
                        let _ = done.send(());
                        return;
                    }
                    None => return,
                },
            };
            if !sent {
                return;
            }
        }
    }

    async fn beat(&mut self) -> bool {
        self.send_message(events::text(&events::beat())).await
            && self.send_message(Message::Ping(Bytes::new())).await
    }

    async fn flush(&mut self) -> bool {
        while let Ok(queued) = self.outgoing.try_recv() {
            if !self.send(queued).await {
                return false;
            }
        }
        true
    }

    async fn send_last(&mut self, messages: Vec<Message>) {
        if !self.flush().await {
            return;
        }
        for message in messages {
            if !self.send_message(message).await {
                return;
            }
        }
    }

    async fn send_message(&mut self, message: Message) -> bool {
        self.send(Outgoing {
            message,
            place: None,
        })
        .await
    }

    async fn send(&mut self, outgoing: Outgoing) -> bool {
        let Outgoing { message, place } = outgoing;
        let sent = tokio::select! {
            biased;
            sent = self.sink.send(message) => sent.is_ok(),
            () = self.patience.run_out() => false,
        };
        drop(place);
        sent
    }
}

pub(crate) struct Channel {
    incoming: SplitStream<WebSocket>,
    orders: UnboundedSender<Order>,
    writer: JoinHandle<()>,
    left: watch::Receiver<bool>,
    closing: watch::Receiver<bool>,
    silence: Duration,
    watch: Interval,
    heard: Instant,
}

impl Channel {
    pub(crate) fn create(
        socket: WebSocket,
        outgoing: UnboundedReceiver<Outgoing>,
        closing: watch::Receiver<bool>,
        heartbeat: Heartbeat,
    ) -> Self {
        let (sink, incoming) = socket.split();
        let (orders, ordered) = unbounded_channel();
        let (left_sender, left) = watch::channel(false);
        let writer = Writer {
            sink,
            outgoing,
            orders: ordered,
            patience: Patience {
                closing: closing.clone(),
                silence: heartbeat.silence,
                last_call: None,
            },
            beats: every(heartbeat.interval),
            left: left_sender,
        };
        Self {
            incoming,
            orders,
            writer: tokio::spawn(writer.run()),
            left,
            closing,
            silence: heartbeat.silence,
            watch: every(heartbeat.interval),
            heard: Instant::now(),
        }
    }

    pub(crate) async fn receive(&mut self) -> Option<Message> {
        loop {
            tokio::select! {
                biased;
                received = self.incoming.next() => {
                    self.heard = Instant::now();
                    return received.and_then(Result::ok);
                }
                tick = self.watch.tick() => {
                    self.heard += tick.elapsed();
                    if self.heard.elapsed() >= self.silence {
                        return None;
                    }
                }
                () = self.orders.closed() => return None,
                _ = self.left.wait_for(|left| *left) => return None,
                _ = self.closing.wait_for(|closed| *closed) => return None,
            }
        }
    }

    pub(crate) const fn heard(&self) -> Instant {
        self.heard
    }

    pub(crate) async fn fail(&self, reason: &str) {
        let failed = events::text(&events::failed(reason));
        self.send_last(vec![failed, events::close(CLOSE_INTERNAL, reason)])
            .await;
    }

    pub(crate) async fn close(&self, code: u16, reason: &str) {
        self.send_last(vec![events::close(code, reason)]).await;
    }

    pub(crate) async fn flush(&self) {
        let (done, flushed) = oneshot::channel();
        if self.orders.send(Order::Flush(done)).is_ok() {
            let _ = flushed.await;
        }
    }

    async fn send_last(&self, messages: Vec<Message>) {
        let (done, sent) = oneshot::channel();
        if self.orders.send(Order::Last(messages, done)).is_ok() {
            let _ = sent.await;
        }
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        self.writer.abort();
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use axum::{
        Router,
        extract::{
            State,
            ws::{Message, WebSocket, WebSocketUpgrade},
        },
        response::Response,
        routing::get,
    };
    use futures_util::SinkExt;
    use tokio::{
        net::{TcpListener, TcpStream},
        sync::{
            mpsc::{UnboundedSender, unbounded_channel},
            watch,
        },
        time::{sleep, timeout},
    };
    use tokio_tungstenite::{
        MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message as ClientMessage,
    };

    use super::{Channel, Heartbeat};
    use crate::realtime::rooms::Outgoing;

    const PATIENCE: Duration = Duration::from_secs(10);
    const QUIET: Heartbeat = Heartbeat {
        interval: Duration::from_secs(60),
        silence: Duration::from_secs(60),
    };

    async fn hand_over(
        upgrade: WebSocketUpgrade,
        State(upgraded): State<UnboundedSender<WebSocket>>,
    ) -> Response {
        upgrade.on_upgrade(async move |socket| drop(upgraded.send(socket)))
    }

    async fn open_page() -> (WebSocketStream<MaybeTlsStream<TcpStream>>, WebSocket) {
        let (upgraded, mut sockets) = unbounded_channel();
        let app = Router::new()
            .route("/", get(hand_over))
            .with_state(upgraded);
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("the port should bind");
        let address = listener
            .local_addr()
            .expect("the port should have an address");
        tokio::spawn(async move { axum::serve(listener, app).await });
        let (page, _) = connect_async(format!("ws://{address}/"))
            .await
            .expect("the page should connect");
        let socket = sockets.recv().await.expect("the socket should open");
        (page, socket)
    }

    fn greeting() -> Outgoing {
        Outgoing {
            message: Message::text("anybody there"),
            place: None,
        }
    }

    async fn write_until_gone(outgoing: UnboundedSender<Outgoing>) {
        while outgoing.send(greeting()).is_ok() {
            sleep(Duration::from_millis(1)).await;
        }
    }

    #[tokio::test]
    async fn reads_what_has_arrived_after_its_writer_found_the_page_gone() {
        const ARRIVED: usize = 32;
        let (mut page, socket) = open_page().await;
        let (outgoing, queued) = unbounded_channel();
        let (_closing, closing) = watch::channel(false);
        let mut channel = Channel::create(socket, queued, closing, QUIET);
        for number in 0..ARRIVED {
            page.feed(ClientMessage::text(number.to_string()))
                .await
                .expect("the message should be taken");
        }
        page.flush().await.expect("the messages should be sent");
        assert_eq!(channel.receive().await, Some(Message::text("0")));

        drop(page);
        timeout(PATIENCE, write_until_gone(outgoing))
            .await
            .expect("the writer should find the page gone");

        for number in 1..ARRIVED {
            let expected = Message::text(number.to_string());
            assert_eq!(channel.receive().await, Some(expected));
        }
    }
}
