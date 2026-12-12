use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::SeqCst},
    },
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::player::{PlayerCommandKind, PlayerEventKind};
use musetric_native_engine::take::{Cut, Gap, TakeReport};

use crate::fake::{CODE, OUTPUT_LAG, STAGE, Shelf, Studio, held, wait_for};

struct Session<const N: usize> {
    studio: Studio<N>,
    latency_frames: f64,
    shelf: Arc<Shelf>,
}

fn record<const N: usize>() -> Session<N> {
    let studio = Studio::<N>::open();
    let opened = studio.listen().expect("the microphone opens");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(2_000);
    Session {
        studio,
        latency_frames: opened.latency_frames,
        shelf,
    }
}

fn cut_by(cut: Cut) -> TakeReport {
    TakeReport {
        cut: Some(cut),
        gaps: Vec::new(),
    }
}

impl<const N: usize> Session<N> {
    fn stopped_at(&self) -> Option<f64> {
        let acks = self.studio.events(PlayerEventKind::Ack);
        let last = acks.last().filter(|ack| ack[2] < 1.0)?;
        Some(last[4])
    }

    fn stops(&self) -> bool {
        self.stopped_at().is_some()
    }

    fn sung_to(&self) -> f64 {
        let chunks = held(&self.shelf.chunks);
        chunks.last().map_or(0.0, |last| {
            f64::from(last.start_frame) + f64::from(last.offset) + last.samples.len() as f64
        })
    }

    fn voice(&self) -> Vec<f64> {
        let chunks = held(&self.shelf.chunks);
        let samples = chunks.iter().flat_map(|chunk| &chunk.samples);
        samples
            .map(|sample| f64::from(*sample) / f64::from(CODE))
            .collect()
    }
}

#[test]
fn keeps_a_take_in_its_store_and_not_on_the_page() {
    let Session { studio, shelf, .. } = record::<12>();
    assert!(!shelf.is_finished());
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    assert_eq!(shelf.report(), TakeReport::default());
    wait_for("the end on the page", || {
        studio.events(PlayerEventKind::RecordingFlushed).pop()
    });
    for kind in [
        PlayerEventKind::RecordingStarted,
        PlayerEventKind::RecordingChunk,
    ] {
        assert!(studio.events(kind).is_empty(), "the page hears no sound");
    }
    let measured = studio.native.measured().expect("the engine answers");
    assert_eq!(measured.take_frames, shelf.frames() as u64);
}

#[test]
fn ends_each_take_before_the_next_begins() {
    let session = record::<13>();
    let next = Arc::new(Shelf::default());
    let started = session.studio.start(session.latency_frames, &next);
    started.expect("the next take starts");
    assert_eq!(session.shelf.report(), TakeReport::default());
    next.wait_for_frames(1_000);
    assert!(!next.is_finished());
}

#[test]
fn stops_for_a_store_that_falls_behind() {
    let session = record::<14>();
    session.shelf.unstored.store(480_000, SeqCst);
    thread::sleep(Duration::from_millis(400));
    assert!(!session.shelf.is_finished(), "ten seconds may wait");
    session.shelf.unstored.store(480_001, SeqCst);
    assert_eq!(session.shelf.report(), cut_by(Cut::Store));
    wait_for("the song to stop", || session.stops().then_some(()));
}

#[test]
fn stops_for_a_store_that_shut() {
    let session = record::<15>();
    session.shelf.shut.store(true, SeqCst);
    assert_eq!(session.shelf.report(), cut_by(Cut::Host));
    wait_for("the song to stop", || session.stops().then_some(()));
}

#[test]
fn keeps_the_take_of_an_engine_that_closes() {
    let Session { studio, shelf, .. } = record::<16>();
    let last = STAGE[16].captured() as f64;
    drop(studio);
    assert!(shelf.is_finished(), "the engine waits for its take");
    assert_eq!(shelf.report(), cut_by(Cut::Closing));
    let kept = shelf.last_captured();
    assert!(kept >= last - 200.0, "sung to {last}, kept to {kept}");
}

#[test]
fn keeps_the_take_of_an_engine_that_failed() {
    let Session { studio, shelf, .. } = record::<17>();
    let failed = studio.native.measure(None, true);
    failed.expect("the fault is sent");
    assert_eq!(shelf.report(), cut_by(Cut::Engine));
}

#[test]
fn stops_for_an_output_that_became_slower_than_the_round_trip() {
    let session = record::<18>();
    STAGE[18].slower.store(2_300, SeqCst);
    thread::sleep(Duration::from_millis(800));
    assert!(!session.shelf.is_finished(), "the margin holds it");
    STAGE[18].slower.store(6_400, SeqCst);
    assert_eq!(session.shelf.report().cut, Some(Cut::Output));
    assert_eq!(
        session.studio.loss(),
        "the output became slower than the round trip of the take"
    );
    let stopped = wait_for("the song to stop", || session.stopped_at());
    let heard = stopped - OUTPUT_LAG as f64;
    let sung = session.sung_to();
    assert!(sung >= heard - 128.0, "heard to {heard}, sung to {sung}");
}

#[test]
fn stops_with_the_song_for_an_output_that_is_lost_and_keeps_the_microphone() {
    let session = record::<57>();
    STAGE[57].lose_output();
    assert_eq!(session.shelf.report().cut, Some(Cut::Output));
    let stopped = wait_for("the song to stop", || session.stopped_at());
    let sung = session.sung_to();
    assert!(
        sung >= stopped - 128.0,
        "stopped at {stopped}, sung to {sung}"
    );
    let lost = session.studio.lost.recv_timeout(Duration::from_millis(500));
    assert!(lost.is_err(), "the microphone stays open");
}

#[test]
fn stops_for_a_page_that_is_silent_for_ten_seconds() {
    let opened = Instant::now();
    let session = record::<19>();
    let begun = Instant::now();
    let report = loop {
        if session.shelf.is_finished() {
            break session.shelf.report();
        }
        assert!(begun.elapsed() < Duration::from_secs(13));
        thread::sleep(Duration::from_millis(10));
    };
    assert_eq!(report, cut_by(Cut::Page));
    assert!(opened.elapsed() >= Duration::from_secs(10));
    wait_for("the song to stop", || session.stops().then_some(()));
    wait_for("the microphone to close", || {
        STAGE[19].log().contains(&"microphone closed").then_some(())
    });
    assert!(session.studio.lost.try_recv().is_err(), "it is not lost");
}

#[test]
fn records_on_while_the_page_answers() {
    let session = record::<20>();
    let over = AtomicBool::new(false);
    thread::scope(|scope| {
        scope.spawn(|| {
            while !over.load(SeqCst) {
                let asked = session.studio.page.asked.load(SeqCst);
                session.studio.native.answer(asked);
                thread::sleep(Duration::from_millis(50));
            }
        });
        thread::sleep(Duration::from_millis(11_500));
        over.store(true, SeqCst);
    });
    assert!(!session.shelf.is_finished());
}

#[test]
fn closes_a_microphone_that_an_absent_page_left_open() {
    let studio = Studio::<21>::open();
    let opened = Instant::now();
    studio.listen().expect("the microphone opens");
    thread::sleep(Duration::from_secs(5));
    wait_for("the microphone to close", || {
        STAGE[21].log().contains(&"microphone closed").then_some(())
    });
    assert!(opened.elapsed() >= Duration::from_secs(10));
}

#[test]
fn names_the_place_of_the_frames_a_device_lost() {
    let session = record::<22>();
    STAGE[22].skipped.store(4_800, SeqCst);
    let written = session.shelf.frames();
    session.shelf.wait_for_frames(12_000);
    let flush = session.studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    let TakeReport { cut, gaps } = session.shelf.report();
    assert_eq!(cut, None);
    let [gap] = gaps[..] else {
        panic!("one place, not {gaps:?}");
    };
    assert_eq!((gap.start_frame, gap.frames), (0, 4_800));
    let from = written as u32;
    assert!(
        (from..from + 9_600).contains(&gap.offset),
        "lost from {from}, told at {}",
        gap.offset
    );
}

#[test]
fn names_the_place_of_the_frames_that_came_too_late() {
    let session = record::<23>();
    STAGE[23].deaf.store(true, SeqCst);
    let held_from = STAGE[23].captured();
    wait_for("an input held back", || {
        (STAGE[23].captured() > held_from + 9_600).then_some(())
    });
    STAGE[23].deaf.store(false, SeqCst);
    session.shelf.wait_for_frames(4_000);
    let flush = session.studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    let TakeReport { cut, gaps } = session.shelf.report();
    assert_eq!(cut, None);
    let [Gap { offset, frames, .. }] = gaps[..] else {
        panic!("one place, not {gaps:?}");
    };
    let chunks = held(&session.shelf.chunks);
    let after = chunks
        .iter()
        .find(|chunk| chunk.offset > offset)
        .expect("the take goes on after the gap");
    assert_eq!(u64::from(after.offset - offset), frames);
    let before: usize = chunks
        .iter()
        .take_while(|chunk| chunk.offset < offset)
        .map(|chunk| chunk.samples.len())
        .sum();
    assert_eq!(
        before, offset as usize,
        "the gap begins where the sound ends"
    );
}

#[test]
fn tells_only_the_silence_that_the_take_holds() {
    let session = record::<56>();
    STAGE[56].skipped.store(228, SeqCst);
    session.shelf.wait_for_frames(60_000);
    STAGE[56].skipped.store(4_800, SeqCst);
    session.shelf.wait_for_frames(12_000);
    let flush = session.studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    let report = session.shelf.report();
    let silent: Vec<u64> = report.gaps.iter().map(|gap| gap.silent_frames).collect();
    assert_eq!(silent, [0, 4_288], "{report:?}");
    let seconds = report.lost_seconds();
    assert!((seconds - 4_288.0 / 48_000.0).abs() < 1e-9, "{seconds} s");
}

#[test]
fn asks_for_no_store_without_a_microphone() {
    let studio = Studio::<28>::open();
    let start = f64::from(PlayerCommandKind::StartRecording as u8);
    assert_eq!(
        studio
            .native
            .start_take(&[start, 1.0, 1.0, 4_800.0, 0.0, 0.0, 0.0], || {
                Err("a store is asked for".to_owned())
            }),
        Err("no microphone is open".to_owned())
    );
}

#[test]
fn keeps_the_take_after_one_that_the_engine_refused() {
    let Session {
        studio,
        latency_frames,
        shelf,
    } = record::<27>();
    STAGE[27].standing.store(true, SeqCst);
    while studio.send(PlayerCommandKind::FlushRecording, &[]).is_ok() {}
    let refused = Arc::new(Shelf::default());
    assert!(studio.start(latency_frames, &refused).is_err());
    assert_eq!(refused.report(), cut_by(Cut::Engine));
    assert_eq!(*held(&studio.page.failures), Vec::<String>::new());
    STAGE[27].standing.store(false, SeqCst);

    let next = wait_for("the next take", || studio.record(latency_frames).ok());
    next.wait_for_frames(2_000);

    assert_eq!(refused.frames(), 0);
    let ending = studio.send(PlayerCommandKind::FlushRecording, &[]);
    ending.expect("the next take ends");
    assert_eq!(next.report(), TakeReport::default());
    assert_eq!(shelf.report(), TakeReport::default());
}

#[test]
fn starts_no_take_without_a_store() {
    let studio = Studio::<24>::open();
    let opened = studio.listen().expect("the microphone opens");
    let record = [1.0, 1.0, opened.latency_frames, 0.0, 0.0, 0.0];
    assert_eq!(
        studio.send(PlayerCommandKind::StartRecording, &record),
        Err("a take starts with a place that keeps it".to_owned())
    );
    let mut words = vec![f64::from(PlayerCommandKind::StartRecording as u8)];
    words.extend_from_slice(&record);
    assert_eq!(
        studio
            .native
            .start_take(&words, || Err("the host is closed".to_owned())),
        Err("the host is closed".to_owned())
    );
    assert_eq!(
        studio.native.start_take(
            &[f64::from(PlayerCommandKind::FlushRecording as u8)],
            || Err("no store is asked for".to_owned())
        ),
        Err("the words do not start a take".to_owned())
    );
}

#[test]
fn raises_the_voice_by_the_gain_of_the_recording() {
    let session = record::<25>();
    let gain = session.studio.native.set_input_gain(0.5);
    gain.expect("the gain is sent");
    session.shelf.wait_for_frames(6_000);
    let voice = session.voice();
    let whole = voice[1_000] - voice[999];
    let last = voice.len() - 1;
    let half = voice[last] - voice[last - 1];
    assert!((whole - 1.0).abs() < 0.2, "a frame was {whole}");
    assert!((half - 0.5).abs() < 0.2, "half of a frame is {half}");
    let steps = voice.windows(2).map(|pair| (pair[0] - pair[1]) / pair[0]);
    let steepest = steps.skip(1).fold(0.0, f64::max);
    assert!(steepest < 0.01, "it falls by {steepest} at once");
}
