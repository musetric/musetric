use std::time::Duration;

use axum::{
    body::Bytes,
    extract::ws::{Message, WebSocket},
};
use tokio::{
    sync::{mpsc::UnboundedReceiver, watch},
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

pub(crate) struct Channel {
    socket: WebSocket,
    outgoing: UnboundedReceiver<Outgoing>,
    patience: Patience,
    beats: Interval,
    heard: Instant,
    stuck: bool,
}

impl Channel {
    pub(crate) fn create(
        socket: WebSocket,
        outgoing: UnboundedReceiver<Outgoing>,
        closing: watch::Receiver<bool>,
        heartbeat: Heartbeat,
    ) -> Self {
        let mut beats = interval_at(Instant::now() + heartbeat.interval, heartbeat.interval);
        beats.set_missed_tick_behavior(MissedTickBehavior::Delay);
        Self {
            socket,
            outgoing,
            patience: Patience {
                closing,
                silence: heartbeat.silence,
                last_call: None,
            },
            beats,
            heard: Instant::now(),
            stuck: false,
        }
    }

    pub(crate) async fn receive(&mut self) -> Option<Message> {
        loop {
            let (next, then) = tokio::select! {
                received = self.socket.recv() => {
                    self.heard = Instant::now();
                    return received.and_then(Result::ok);
                }
                queued = self.outgoing.recv() => (queued?, None),
                tick = self.beats.tick() => {
                    let stalled = tick.elapsed();
                    self.heard += stalled;
                    if self.heard.elapsed() >= self.patience.silence {
                        return None;
                    }
                    let beat = Outgoing { message: events::text(&events::beat()), place: None };
                    (beat, Some(Outgoing { message: Message::Ping(Bytes::new()), place: None }))
                }
                _ = self.patience.closing.wait_for(|closed| *closed) => return None,
            };
            if !self.send(next).await {
                return None;
            }
            if let Some(ping) = then
                && !self.send(ping).await
            {
                return None;
            }
        }
    }

    pub(crate) const fn heard(&self) -> Instant {
        self.heard
    }

    async fn send(&mut self, outgoing: Outgoing) -> bool {
        if self.stuck {
            return false;
        }
        let Outgoing { message, place } = outgoing;
        self.stuck = tokio::select! {
            biased;
            sent = self.socket.send(message) => sent.is_err(),
            () = self.patience.run_out() => true,
        };
        drop(place);
        !self.stuck
    }

    pub(crate) async fn fail(&mut self, reason: &str) {
        self.flush().await;
        self.send(Outgoing {
            message: events::text(&events::failed(reason)),
            place: None,
        })
        .await;
        self.close(CLOSE_INTERNAL, reason).await;
    }

    pub(crate) async fn close(&mut self, code: u16, reason: &str) {
        self.flush().await;
        self.send(Outgoing {
            message: events::close(code, reason),
            place: None,
        })
        .await;
    }

    pub(crate) async fn flush(&mut self) {
        while let Ok(queued) = self.outgoing.try_recv() {
            if !self.send(queued).await {
                return;
            }
        }
    }
}
