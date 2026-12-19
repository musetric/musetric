use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering::SeqCst},
    },
    thread,
    time::Duration,
};

use musetric_dsp::{
    join::FADE,
    player::{PlayerCommandKind, PlayerEventKind},
    render::STEM_COUNT,
};
use musetric_native_engine::{
    loop_tries::{LoopTries, LoopTry, LoopTryPage},
    native::{Piece, StemLayout, Take},
    pages::Sound,
    take::{Cut, TakeReport},
};

use crate::fake::{CODE, STAGE, Studio, held, wait_for};

const NEAR: f64 = 4_800.0;
const FAR: f64 = 4_000_000.0;
const FRAMES: usize = 9_600;

#[derive(Default)]
struct Told {
    shown: AtomicUsize,
    end: Mutex<Option<(Option<LoopTry>, TakeReport)>>,
}

impl Told {
    fn end(&self) -> (Option<LoopTry>, TakeReport) {
        wait_for("the end of the try", || held(&self.end).clone())
    }
}

struct Shown(Arc<Told>);

impl LoopTryPage for Shown {
    fn show(&self, _: u32, _: u32, samples: &[f32]) {
        self.0.shown.fetch_add(samples.len(), SeqCst);
    }

    fn ended(self: Box<Self>, sung: Option<&LoopTry>, report: TakeReport) {
        let before = held(&self.0.end).replace((sung.cloned(), report));
        assert!(before.is_none(), "a try ends once");
    }
}

struct Session<const N: usize> {
    studio: Studio<N>,
    tries: Arc<LoopTries>,
    told: Arc<Told>,
}

fn sing<const N: usize>(from: f64) -> Session<N> {
    let studio = Studio::<N>::open();
    let latency_frames = studio.listen().expect("the input opens").latency_frames;
    let range = [1.0, 1.0, from, from + FRAMES as f64, 0.0, 0.0, 0.0];
    let ranged = studio.send(PlayerCommandKind::SetRange, &range);
    ranged.expect("the loop is set");
    studio.play(latency_frames).expect("the song plays");
    let tries = Arc::new(LoopTries::default());
    let told = Arc::new(Told::default());
    let page = Box::new(Shown(Arc::clone(&told)));
    let store = tries.record("first".to_owned(), page);
    let started = studio.sing(latency_frames, 1.0, store);
    started.expect("the try starts");
    Session {
        studio,
        tries,
        told,
    }
}

impl<const N: usize> Session<N> {
    fn finish(&self) {
        let flush = self.studio.send(PlayerCommandKind::FlushRecording, &[]);
        flush.expect("the try ends");
    }
}

#[test]
fn holds_a_whole_pass_of_the_loop_and_plays_it() {
    let session = sing::<37>(NEAR);
    let ended = wait_for("the end of the pass", || {
        session
            .studio
            .events(PlayerEventKind::RecordingPassEnded)
            .pop()
    });
    assert!(ended[1] > 0.0, "the pass is whole");
    let started = session.studio.events(PlayerEventKind::RecordingPassStarted);
    assert_eq!(started.len(), 1);
    session.finish();
    let (sung, report) = session.told.end();
    assert_eq!(report, TakeReport::default());
    let LoopTry {
        start_frame,
        samples,
    } = sung.expect("the try has a sound");
    assert_eq!((start_frame, samples.len()), (4_800, FRAMES));
    assert_eq!(session.told.shown.load(SeqCst), FRAMES);
    let rise = (samples[FRAMES - 1 - FADE] - samples[FADE]) / CODE;
    let unfaded = f32::from(u16::try_from(FRAMES - 1 - 2 * FADE).expect("a pass is short"));
    assert!((rise - unfaded).abs() < 2.0, "it rose by {rise} frames");
    let found = session.tries.find("first").expect("the try is held");
    assert!(Arc::ptr_eq(&found.samples, &samples));

    session.tries.keep(&[]);
    assert_eq!(session.tries.find("first"), None);
    let layout = StemLayout {
        frame_count: 9_600,
        page_starts: vec![0, 4_800],
    };
    let take = Take {
        track: STEM_COUNT,
        sound: Sound::Held(Arc::clone(&samples)),
        layout,
        piece: Piece {
            song_start: NEAR,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            track: STEM_COUNT,
            frame_count: FRAMES,
        },
        sounding: true,
    };
    let silent = STAGE[37].loudest_since(0);
    assert!(silent <= 0.0, "nothing played before, not {silent}");
    let before = STAGE[37].played_frames();
    let laid = session.studio.native.set_takes(&[take], 4);
    laid.expect("the try is laid");
    let played = wait_for("the sound of the try", || {
        thread::sleep(Duration::from_millis(50));
        let loudest = STAGE[37].loudest_since(before);
        (loudest > samples[7_200]).then_some(loudest)
    });
    let loudest = samples.iter().copied().fold(0.0, f32::max) * 1.01;
    assert!(played <= loudest, "{played} is louder than it was sung");
    assert!(held(&session.studio.page.failures).is_empty());
}

#[test]
fn plays_a_take_whose_track_comes_after_a_gap() {
    let studio = Studio::<30>::open();
    let latency_frames = studio.listen().expect("the input opens").latency_frames;
    let range = [1.0, 1.0, NEAR, NEAR + FRAMES as f64, 0.0, 0.0, 0.0];
    let ranged = studio.send(PlayerCommandKind::SetRange, &range);
    ranged.expect("the loop is set");
    studio.play(latency_frames).expect("the song plays");
    let track = STEM_COUNT + 2;
    let take = Take {
        track,
        sound: Sound::Held(vec![0.25; FRAMES].into()),
        layout: StemLayout {
            frame_count: 9_600,
            page_starts: vec![0, 4_800],
        },
        piece: Piece {
            song_start: NEAR,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            track,
            frame_count: FRAMES,
        },
        sounding: true,
    };
    let before = STAGE[30].played_frames();
    let laid = studio.native.set_takes(&[take], 4);
    laid.expect("the take is laid");
    wait_for("the sound of the take", || {
        thread::sleep(Duration::from_millis(50));
        (STAGE[30].loudest_since(before) > 0.2).then_some(())
    });
    assert!(held(&studio.page.failures).is_empty());
}

#[test]
fn holds_nothing_of_a_try_that_was_not_sung() {
    let session = sing::<38>(FAR);
    session.finish();
    assert_eq!(session.told.end(), (None, TakeReport::default()));
    assert_eq!(session.tries.find("first"), None);
}

#[test]
fn says_why_a_try_was_cut() {
    let session = sing::<39>(NEAR);
    wait_for("the pass", || {
        (session.told.shown.load(SeqCst) > 1_000).then_some(())
    });
    let failed = session.studio.native.measure(None, true);
    failed.expect("the fault is sent");
    let (sung, TakeReport { cut, .. }) = session.told.end();
    assert_eq!(cut, Some(Cut::Engine));
    let kept = sung.expect("what was sung is held");
    assert!(kept.samples.len() > 1_000);
}
