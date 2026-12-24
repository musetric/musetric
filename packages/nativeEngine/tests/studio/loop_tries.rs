use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering::SeqCst},
    },
    thread,
    time::Duration,
};

use musetric_dsp::{
    CHANNELS,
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

use crate::fake::{
    BUILT_IN_SPEAKER, CODE, STAGE, Studio, TAKEN_OVER, held, move_the_output_by, wait_for,
};

const NEAR: f64 = 4_800.0;
const FRAMES: usize = 9_600;

#[derive(Default)]
pub(crate) struct Told {
    shown: AtomicUsize,
    end: Mutex<Option<(Option<LoopTry>, TakeReport)>>,
}

impl Told {
    pub(crate) fn end(&self) -> (Option<LoopTry>, TakeReport) {
        wait_for("the end of the try", || held(&self.end).clone())
    }
}

pub(crate) struct Shown(pub(crate) Arc<Told>);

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
    sing_in(studio, latency_frames, from)
}

fn sing_in<const N: usize>(studio: Studio<N>, latency_frames: f64, from: f64) -> Session<N> {
    let range = [1.0, 1.0, from, from + FRAMES as f64, 0.0, 0.0, 0.0];
    let ranged = studio.send(PlayerCommandKind::SetRange, &range);
    ranged.expect("the loop is set");
    studio.play(latency_frames).expect("the song plays");
    let tries = Arc::new(LoopTries::default());
    let told = Arc::new(Told::default());
    let page = Box::new(Shown(Arc::clone(&told)));
    let store = tries.record("first".to_owned(), page);
    let started = studio.sing(latency_frames, [0.0, 1.0], store);
    started.expect("the try starts");
    Session {
        studio,
        tries,
        told,
    }
}

impl<const N: usize> Session<N> {
    fn wait_for_the_pass(&self) -> Vec<f64> {
        wait_for("the end of the pass", || {
            self.studio
                .events(PlayerEventKind::RecordingPassEnded)
                .pop()
        })
    }

    fn finish(&self) {
        let flush = self.studio.send(PlayerCommandKind::FlushRecording, &[]);
        flush.expect("the try ends");
    }
}

#[test]
fn holds_a_whole_pass_of_the_loop_and_plays_it() {
    let session = sing::<37>(NEAR);
    let ended = session.wait_for_the_pass();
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
    assert_eq!(session.tries.take_played("first"), None);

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
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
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
fn holds_the_song_beside_a_pass_sung_on_the_devices_own_speaker() {
    let studio = Studio::<9>::open();
    move_the_output_by::<9>(TAKEN_OVER, BUILT_IN_SPEAKER);
    let latency_frames = studio.listen_to_the_built_in().latency_frames;
    let session = sing_in(studio, latency_frames, NEAR);
    session.wait_for_the_pass();
    session.finish();
    let (sung, _) = session.told.end();
    assert_eq!(sung.expect("the try has a sound").samples.len(), FRAMES);
    let played = session.tries.take_played("first");
    let frames = played.map(|samples| samples.len() / CHANNELS);
    assert_eq!(frames, Some(FRAMES));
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
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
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
