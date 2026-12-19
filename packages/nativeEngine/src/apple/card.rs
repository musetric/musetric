use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Instant,
};

use super::media_player::{self, Answer, Cover, Order, Orders, Shown, on_main};
use crate::{
    Refused,
    remote::{Card, NowPlaying, Remote},
};

const ARTIST: &str = "Musetric";

pub struct Label {
    pub title: String,
    pub cover: Option<Vec<u8>>,
    pub fallback: Option<Vec<u8>>,
}

#[derive(Clone, Copy)]
pub struct Song(u64);

struct Named {
    title: String,
    cover: Option<Cover>,
}

#[derive(Default)]
struct Face {
    remote: Option<Remote>,
    named: Option<Named>,
    now: Option<(NowPlaying, Instant)>,
    orders: Option<Orders>,
}

fn obey(remote: &Remote, order: Order) -> Answer {
    let obeyed = match order {
        Order::Play => remote.play(),
        Order::Pause => remote.pause(),
        Order::Toggle => remote.toggle(),
        Order::Seek { seconds } => remote.seek(seconds),
    };
    let Err(refused) = obeyed else {
        return Answer::Done;
    };
    log::warn!("the native engine refused the system's order: {refused}");
    match refused {
        Refused::Closed => Answer::NoContent,
        Refused::Unmounted => Answer::NothingPlaying,
        Refused::Unknown
        | Refused::MicrophoneClosed
        | Refused::MicrophoneNotReady
        | Refused::MicrophoneMoved
        | Refused::Full
        | Refused::Takes
        | Refused::Volume => Answer::Failed,
    }
}

impl Face {
    fn draw(&self) {
        let Some((now, at)) = self.now else {
            return;
        };
        let rate = if now.playing { now.speed } else { 0.0 };
        let elapsed = now.seconds + at.elapsed().as_secs_f64() * rate;
        media_player::show(&Shown {
            title: self.named.as_ref().map(|named| named.title.as_str()),
            artist: ARTIST,
            cover: self.named.as_ref().and_then(|named| named.cover.as_ref()),
            duration: now.duration,
            elapsed: elapsed.min(now.duration).max(0.0),
            rate,
            #[cfg(target_os = "macos")]
            playing: now.playing,
        });
    }

    fn show(&mut self, now: NowPlaying, at: Instant) {
        self.now = Some((now, at));
        self.draw();
        if self.orders.is_none()
            && let Some(remote) = self.remote.clone()
        {
            self.orders = Some(Orders::follow(move |order| obey(&remote, order)));
        }
    }

    fn clear(&mut self) {
        self.now = None;
        self.orders = None;
        media_player::clear();
    }
}

#[derive(Default)]
pub struct SystemCard {
    face: Arc<Mutex<Face>>,
    song: Arc<AtomicU64>,
}

impl SystemCard {
    fn change(&self, change: impl FnOnce(&mut Face) + Send + 'static) {
        let held = Arc::clone(&self.face);
        on_main(move || match held.lock() {
            Ok(mut face) => change(&mut face),
            Err(_) => log::error!("the system's card no longer follows the song"),
        });
    }

    pub fn follow(&self, remote: Remote) {
        self.change(move |face| face.remote = Some(remote));
    }

    pub fn forget(&self) {
        self.song.fetch_add(1, Ordering::AcqRel);
        self.change(|face| {
            face.remote = None;
            face.named = None;
        });
    }

    #[must_use]
    pub fn expect_song(&self) -> Song {
        let song = self.song.fetch_add(1, Ordering::AcqRel) + 1;
        self.change(|face| face.named = None);
        Song(song)
    }

    pub fn name(&self, song: Song, label: Label) {
        let named = Named {
            cover: [label.cover, label.fallback]
                .iter()
                .flatten()
                .find_map(|bytes| Cover::read(bytes)),
            title: label.title,
        };
        let latest = Arc::clone(&self.song);
        self.change(move |face| {
            if latest.load(Ordering::Acquire) == song.0 {
                face.named = Some(named);
                face.draw();
            }
        });
    }
}

impl Card for SystemCard {
    fn show(&self, now: &NowPlaying) {
        let at = Instant::now();
        let shown = *now;
        self.change(move |face| face.show(shown, at));
    }

    fn clear(&self) {
        self.change(Face::clear);
    }
}
