use std::{
    num::NonZeroI32,
    ops::Range,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::SeqCst},
    },
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::{
    join::FADE,
    page_mix::FADE_FRAMES,
    player::{PlayerCommandKind, PlayerEventKind},
};
use musetric_native_engine::take::{Cut, Gap, TakeReport};

use crate::fake::{
    BUILT_IN_SPEAKER, BURST, CODE, Chunk, GONE, MICROPHONE, OUTPUT_LAG, Plug, Rounds, STAGE, Shelf,
    Studio, TAKEN_OVER, UNPLUGGED, expect_in_place, expect_sung_in_place, first_heard, frame_at,
    heard_song, held, laid_frames, nanos_at, wait_for,
};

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
        ..TakeReport::default()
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

    fn ends_with_the_song(&self) {
        assert_eq!(self.shelf.report().cut, Some(Cut::Output));
        let stopped = wait_for("the song to stop", || self.stopped_at());
        let sung = self.sung_to();
        assert!(
            sung >= stopped - 128.0,
            "stopped at {stopped}, sung to {sung}"
        );
    }

    fn keeps_what_the_microphone_gave(&self, given: f64) {
        let sung = self.sung_to();
        assert!(
            (given..given + 128.0).contains(&sung),
            "the microphone gave the song up to {given}, sung to {sung}"
        );
        let stopped = wait_for("the song to stop", || self.stopped_at());
        assert!(sung <= stopped, "stopped at {stopped}, sung to {sung}");
    }

    fn ends_with_one_fade(&self, song: f64) {
        let laid = laid_frames(&held(&self.shelf.chunks), song);
        let length = laid.last().map_or(0, |last| last.0 + 1);
        let mut fall = Vec::new();
        for (at, captured, heard) in laid {
            if at + FADE >= length {
                fall.push(captured / heard);
            } else {
                assert!(
                    at < FADE || (captured - heard).abs() < 10.0,
                    "the take fades at {at} of {length}: sung at {heard}, laid from {captured}"
                );
            }
        }
        assert_eq!(fall.len(), FADE, "the take ends with a whole fade");
        let rises = fall.windows(2).any(|pair| pair[1] > pair[0] + 1e-3);
        assert!(
            !rises && fall[0] > 0.99 && fall[FADE / 2] < 0.9,
            "the take ends with one fall: {fall:?}"
        );
    }

    fn counts_up_with_no_fall(&self) {
        let laid = laid_frames(&held(&self.shelf.chunks), 0.0);
        let length = laid.last().map_or(0, |last| last.0 + 1);
        for pair in laid.windows(2) {
            let [(at, before, _), (next, after, _)] = pair else {
                continue;
            };
            if *at < FADE || next + FADE >= length || next - at != 1 {
                continue;
            }
            assert!(
                after - before > -1.0,
                "the count the fake microphone sang falls from {before} to {after} at {next} of a take of {length}, where a join only slows it: the capture ran dry there"
            );
        }
    }

    fn stops_with_the_song_and_keeps_the_microphone(&self) {
        self.ends_with_the_song();
        let lost = self.studio.lost.recv_timeout(Duration::from_millis(500));
        assert!(lost.is_err(), "the microphone stays open");
        self.counts_up_with_no_fall();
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
    let song = first_heard(&session.studio);
    STAGE[57].lose_output();
    session.stops_with_the_song_and_keeps_the_microphone();
    expect_sung_in_place(song, &session.shelf);
}

#[test]
fn keeps_a_take_cut_by_a_lost_output_where_it_was_sung_when_another_opens_at_once() {
    let session = record::<109>();
    let song = first_heard(&session.studio);
    STAGE[109].standing.store(true, SeqCst);
    STAGE[109].lose_output();
    wait_for("the output to open again", || {
        (!held(&session.studio.page.reports).is_empty()).then_some(())
    });
    STAGE[109].standing.store(false, SeqCst);
    session.stops_with_the_song_and_keeps_the_microphone();
    expect_sung_in_place(song, &session.shelf);
}

#[test]
fn places_a_take_recorded_after_its_output_opened_again_where_the_new_one_plays() {
    let studio = Studio::<110>::open();
    let heard = studio.listen().expect("the microphone opens");
    studio.mount().expect("the song is mounted");
    thread::sleep(Duration::from_millis(100));
    STAGE[110].standing.store(true, SeqCst);
    STAGE[110].lose_output();
    wait_for("the output to open again", || {
        (!held(&studio.page.reports).is_empty()).then_some(())
    });
    STAGE[110].standing.store(false, SeqCst);
    thread::sleep(Duration::from_millis(100));
    let shelf = record_soon(&studio, heard.latency_frames);
    shelf.wait_for_frames(48_000);
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    assert_eq!(shelf.report(), TakeReport::default());
    expect_sung_in_place(heard_song(&studio), &shelf);
}

#[test]
fn keeps_a_take_to_the_cursor_when_its_output_is_lost_and_none_opens_again() {
    let session = record::<105>();
    let song = first_heard(&session.studio);
    STAGE[105].opening_refused.store(true, SeqCst);
    STAGE[105].lose_output();
    session.ends_with_the_song();
    expect_in_place(song, &session.shelf);
}

#[test]
fn keeps_all_that_the_microphone_gave_when_it_stops_with_a_lost_output() {
    let session = record::<106>();
    let heard = first_heard(&session.studio);
    STAGE[106].opening_refused.store(true, SeqCst);
    let last = STAGE[106].unplug();
    STAGE[106].lose_output();
    assert_eq!(session.shelf.report().cut, Some(Cut::Output));
    let given = last as f64 - heard;
    let sung = session.sung_to();
    assert!(
        sung >= given - 128.0,
        "the microphone gave the song up to {given}, sung to {sung}"
    );
    expect_in_place(heard, &session.shelf);
}

#[test]
fn fades_out_a_cut_take_whose_microphone_stopped_before_it_drained() {
    let session = record::<112>();
    let song = first_heard(&session.studio);
    STAGE[112].opening_refused.store(true, SeqCst);
    STAGE[112].unplug();
    STAGE[112].lose_output();
    assert_eq!(session.shelf.report().cut, Some(Cut::Output));
    session.ends_with_one_fade(song);
}

#[test]
fn keeps_all_that_the_microphone_gave_while_the_output_opens_again_for_over_a_second() {
    let session = record::<107>();
    let heard = first_heard(&session.studio);
    STAGE[107].clock_runs_while_held.store(true, SeqCst);
    STAGE[107].opening_held.store(true, SeqCst);
    let last = STAGE[107].unplug();
    STAGE[107].lose_output();
    let opening = thread::spawn(|| {
        thread::sleep(Duration::from_millis(1_100));
        STAGE[107].opening_held.store(false, SeqCst);
    });
    assert_eq!(session.shelf.report().cut, Some(Cut::Output));
    session.keeps_what_the_microphone_gave(last as f64 - heard);
    expect_in_place(heard, &session.shelf);
    opening.join().expect("the opening goes on");
}

#[test]
fn closes_a_take_at_the_limit_with_one_fade_and_adds_nothing_once_the_output_opens_again() {
    let session = record::<108>();
    let heard = first_heard(&session.studio);
    STAGE[108].clock_runs_while_held.store(true, SeqCst);
    STAGE[108].opening_held.store(true, SeqCst);
    let last = STAGE[108].unplug();
    STAGE[108].lose_output();
    assert_eq!(session.shelf.report().cut, Some(Cut::Output));
    let kept = (session.shelf.frames(), session.sung_to());
    let played = STAGE[108].played_frames();
    STAGE[108].opening_held.store(false, SeqCst);
    wait_for("the output to play again", || {
        (STAGE[108].played_frames() >= played + 24_000).then_some(())
    });
    let now = (session.shelf.frames(), session.sung_to());
    assert_eq!(now, kept, "nothing is added to the take");
    session.keeps_what_the_microphone_gave(last as f64 - heard);
    session.ends_with_one_fade(heard);
}

fn wait_for_opening<const N: usize>(count: usize) {
    wait_for("the next opening", || {
        (held(&STAGE[N].openings).len() == count).then_some(())
    });
}

fn lose_the_output_at_rest<const N: usize>(code: NonZeroI32) -> (Studio<N>, f64) {
    let studio = Studio::<N>::open();
    let heard = studio.listen().expect("the microphone opens");
    studio.mount().expect("the song is mounted");
    STAGE[N].lose_output_by(code);
    wait_for_opening::<N>(2);
    (studio, heard.latency_frames)
}

fn plays_soon<const N: usize>(studio: &Studio<N>) -> bool {
    thread::sleep(Duration::from_millis(300));
    let acks = studio.events(PlayerEventKind::Ack);
    acks.last().is_some_and(|ack| ack[2] >= 1.0)
}

fn hear_of_pauses<const N: usize>(studio: &Studio<N>, count: f64) -> f64 {
    wait_for("the count of the pauses", || {
        let acks = studio.events(PlayerEventKind::Ack);
        let last = acks.last().map(|ack| ack[8]);
        last.filter(|pauses| pauses.total_cmp(&count).is_eq())
    })
}

#[test]
fn taps_the_input_of_the_take_after_one_cut_by_a_lost_output() {
    let Session {
        studio,
        latency_frames,
        shelf: cut,
    } = record::<78>();
    studio.native.tap_input(true).expect("the engine runs");
    let since = |frame: f64| {
        let newest = studio.newest_tapped_input()?;
        (newest.stamped > frame).then_some(())
    };
    wait_for("a chunk of the take", || since(0.0));
    STAGE[78].lose_output();
    assert_eq!(cut.report().cut, Some(Cut::Output));
    wait_for_opening::<78>(2);
    let opening = held(&STAGE[78].openings)[1] as f64;
    wait_for("a chunk over the next output", || since(opening));

    studio.native.tap_input(false).expect("the engine runs");
    studio.expect_no_tapped_input();

    studio.native.tap_input(true).expect("the engine runs");
    let closed = STAGE[78].captured() as f64;
    let next = Arc::new(Shelf::default());
    let started = studio.start(latency_frames, &next);
    started.expect("the next take starts");
    let acks = studio.events(PlayerEventKind::Ack);
    let pauses = acks.last().expect("the page hears of the song")[8];
    let pressed = studio.press_play(latency_frames, pauses);
    pressed.expect("the play is sent");
    next.wait_for_frames(1_000);
    wait_for("a chunk of the next take", || since(closed));
}

fn record_over_a_loss_at_rest<const N: usize>(code: NonZeroI32) -> bool {
    let (studio, latency_frames) = lose_the_output_at_rest::<N>(code);
    let shelf = Arc::new(Shelf::default());
    let started = studio.start(latency_frames, &shelf);
    started.expect("a take starts");
    let pressed = studio.press_play(latency_frames, 0.0);
    pressed.expect("the play is sent");
    plays_soon(&studio)
}

#[test]
fn plays_nothing_for_a_record_pressed_before_the_output_vanished_at_rest() {
    assert!(!record_over_a_loss_at_rest::<63>(GONE), "the song plays");
}

#[test]
fn plays_for_a_record_pressed_before_a_loss_of_unknown_kind_at_rest() {
    assert!(record_over_a_loss_at_rest::<64>(UNPLUGGED), "nothing plays");
}

#[test]
fn plays_nothing_for_a_play_pressed_before_the_output_vanished_at_rest() {
    let (studio, latency_frames) = lose_the_output_at_rest::<65>(GONE);
    let pressed = studio.press_play(latency_frames, 0.0);
    pressed.expect("the play is sent");
    assert!(!plays_soon(&studio), "the song plays");
}

#[test]
fn tells_of_no_stop_when_the_output_vanishes_at_rest_and_plays_at_the_next_press() {
    let studio = Studio::<66>::open();
    let heard = studio.listen().expect("the microphone opens");
    studio.play(heard.latency_frames).expect("the play is sent");
    assert!(plays_soon(&studio), "nothing plays");
    let stopped = studio.send(PlayerCommandKind::Stop, &[2.0, 1.0, 4_800.0]);
    stopped.expect("the stop is sent");
    assert!(!plays_soon(&studio), "the song goes on");
    let acks = studio.events(PlayerEventKind::Ack);
    let stood = acks.last().expect("the page hears of the stop");

    STAGE[66].lose_output_by(GONE);
    wait_for_opening::<66>(2);
    let pauses = hear_of_pauses(&studio, 1.0);
    let told = studio.events(PlayerEventKind::Ack);
    for ack in &told[acks.len()..] {
        assert_eq!(ack[..6], stood[..6], "the song stays as it was");
    }
    let report = wait_for("the report", || held(&studio.page.reports).first().cloned());
    assert!(report.contains("and the output opened again"), "{report}");
    assert!(!report.contains("stopped"), "{report}");
    assert!(held(&studio.page.closures).is_empty());
    assert!(held(&studio.page.failures).is_empty());
    assert!(studio.lost.try_recv().is_err(), "the microphone stays open");

    let pressed = studio.press_play(heard.latency_frames, pauses);
    pressed.expect("the play is sent");
    assert!(plays_soon(&studio), "nothing plays");
    assert_eq!(held(&STAGE[66].openings).len(), 2, "the output was open");
}

#[test]
fn counts_the_silence_that_an_output_plays_while_the_song_passes_a_loss() {
    let studio = Studio::<99>::open();
    let heard = studio.listen().expect("the microphone opens");
    studio.play(heard.latency_frames).expect("the play is sent");
    assert!(plays_soon(&studio), "nothing plays");
    let place = || held(&studio.page.clock).expect("the speaker tells its place");
    let before = place();
    STAGE[99].plays_meanwhile.store(true, SeqCst);
    STAGE[99].lose_output();
    wait_for("the report", || held(&studio.page.reports).first().cloned());
    assert!(plays_soon(&studio), "nothing plays");
    let after = place();
    let passed = frame_at(after.nanos) - frame_at(before.nanos);
    let step = after.frame - before.frame - passed;
    assert!(
        step.abs() < 2.0 * BURST as f64,
        "the song's clock steps by {step} frames"
    );
}

#[test]
fn plays_a_song_that_is_mounted_after_the_output_vanished() {
    let studio = Studio::<67>::open();
    let heard = studio.listen().expect("the microphone opens");
    STAGE[67].lose_output_by(GONE);
    wait_for_opening::<67>(2);
    studio.mount().expect("the song is mounted");
    let pauses = hear_of_pauses(&studio, 1.0);
    let pressed = studio.press_play(heard.latency_frames, pauses);
    pressed.expect("the play is sent");
    assert!(plays_soon(&studio), "nothing plays");
}

fn lose_the_next_opening<const N: usize>(codes: &[NonZeroI32]) -> (Studio<N>, f64) {
    let studio = Studio::<N>::open();
    let heard = studio.listen().expect("the microphone opens");
    let stage = &STAGE[N];
    held(&stage.opening_losses).extend(codes);
    stage.opening_held.store(true, SeqCst);
    stage.lose_output();
    wait_for_opening::<N>(2);
    (studio, heard.latency_frames)
}

fn end_with_the_song_for<const N: usize>(codes: &[NonZeroI32]) {
    let (studio, latency_frames) = lose_the_next_opening::<N>(codes);
    let shelf = studio.record(latency_frames).expect("a take starts");
    STAGE[N].opening_held.store(false, SeqCst);
    assert_eq!(shelf.report().cut, Some(Cut::Output));
    let acks = studio.events(PlayerEventKind::Ack);
    let last = acks.last().expect("the page hears of the song");
    assert!(last[2] < 1.0, "the song stopped");
}

#[test]
fn ends_with_the_song_when_the_output_vanishes_while_it_opens_for_the_take() {
    end_with_the_song_for::<58>(&[GONE]);
}

#[test]
fn ends_with_the_song_when_another_output_takes_over_while_one_opens_for_the_take() {
    end_with_the_song_for::<60>(&[TAKEN_OVER, UNPLUGGED]);
}

#[test]
fn stops_once_when_the_system_pauses_the_player_for_the_output_that_vanishes() {
    let (studio, latency_frames) = lose_the_next_opening::<62>(&[GONE]);
    let shelf = studio.record(latency_frames).expect("a take starts");
    let remote = studio.native.remote();
    remote.pause_for_the_system();
    STAGE[62].opening_held.store(false, SeqCst);
    assert_eq!(shelf.report(), cut_by(Cut::Output));
    remote.pause_for_the_system();
    thread::sleep(Duration::from_millis(300));
    let acks = studio.events(PlayerEventKind::Ack);
    let turns = acks.windows(2).filter(|pair| pair[1][2] < pair[0][2]);
    assert_eq!(turns.count(), 1, "{acks:?}");
    assert!(studio.lost.try_recv().is_err(), "the microphone stays open");
}

#[test]
fn goes_on_through_a_loss_of_unknown_kind_while_the_output_opens_for_the_take() {
    let (studio, latency_frames) = lose_the_next_opening::<61>(&[UNPLUGGED]);
    let shelf = studio.record(latency_frames).expect("a take starts");
    STAGE[61].opening_held.store(false, SeqCst);
    shelf.wait_for_frames(4_000);
    assert!(!shelf.is_finished(), "the take goes on");
}

#[test]
fn plays_nothing_for_a_record_whose_take_ended_before_its_play_came() {
    let (studio, latency_frames) = lose_the_next_opening::<59>(&[GONE]);
    let shelf = Arc::new(Shelf::default());
    let started = studio.start(latency_frames, &shelf);
    started.expect("a take starts");
    STAGE[59].opening_held.store(false, SeqCst);
    assert_eq!(shelf.report().cut, Some(Cut::Output));
    studio.play(latency_frames).expect("the play is sent");
    thread::sleep(Duration::from_millis(500));
    let acks = studio.events(PlayerEventKind::Ack);
    assert!(acks.iter().all(|ack| ack[2] < 1.0), "the song never played");
}

#[test]
fn stops_with_the_song_for_another_output_chosen_and_keeps_the_microphone() {
    let session = record::<73>();
    let song = first_heard(&session.studio);
    let answered = session
        .studio
        .native
        .choose_output(Some("headset".to_owned()))
        .expect("the choice is sent");
    assert_eq!(
        answered.recv_timeout(Duration::from_secs(2)),
        Ok(Ok(())),
        "the chosen output opens"
    );
    session.stops_with_the_song_and_keeps_the_microphone();
    expect_sung_in_place(song, &session.shelf);
}

fn move_the_output_by<const N: usize>(code: NonZeroI32, device: i64) {
    STAGE[N].output_device.store(device, SeqCst);
    let count = held(&STAGE[N].openings).len();
    STAGE[N].lose_output_by(code);
    wait_for_opening::<N>(count + 1);
    thread::sleep(Duration::from_millis(100));
}

fn record_soon<const N: usize>(studio: &Studio<N>, latency_frames: f64) -> Arc<Shelf> {
    let shelf = Arc::new(Shelf::default());
    let started = studio.start(latency_frames, &shelf);
    started.expect("the engine answers for the take");
    let pressed = studio.press_play(latency_frames, 0.0);
    pressed.expect("the play is sent");
    shelf
}

#[derive(Debug, PartialEq, Eq)]
enum Went {
    On,
    Refused(TakeReport),
    Cut(TakeReport),
}

fn record_after_the_output_moved<const N: usize>(code: NonZeroI32, device: i64) -> Went {
    let studio = Studio::<N>::open();
    let heard = studio.listen().expect("the microphone opens");
    studio.mount().expect("the song is mounted");
    move_the_output_by::<N>(code, device);
    let shelf = record_soon(&studio, heard.latency_frames);
    if plays_soon(&studio) {
        shelf.wait_for_frames(4_000);
    }
    if !shelf.is_finished() {
        return Went::On;
    }
    let report = shelf.report();
    if shelf.frames() == 0 {
        Went::Refused(report)
    } else {
        Went::Cut(report)
    }
}

#[test]
fn refuses_a_take_once_another_output_plays_than_its_microphone_opened_with() {
    let refused = Went::Refused(cut_by(Cut::Output));
    assert_eq!(record_after_the_output_moved::<80>(TAKEN_OVER, 4), refused);
    assert_eq!(record_after_the_output_moved::<81>(UNPLUGGED, 4), refused);
}

fn song_reaches_microphone_of<const N: usize>(output: i64, phones_own: bool) -> bool {
    let studio = Studio::<N>::open();
    move_the_output_by::<N>(TAKEN_OVER, output);
    let opened = if phones_own {
        studio.listen_on_a_phone("7")
    } else {
        studio.listen().expect("the microphone opens")
    };
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(2_000);
    let told = *held(&STAGE[N].song_reaches_microphone);
    told.expect("the store is asked for")
}

#[test]
fn tells_the_store_of_the_song_only_through_a_phones_own_speaker_and_microphone() {
    assert!(
        song_reaches_microphone_of::<115>(BUILT_IN_SPEAKER, true),
        "the phone's own microphone hears its own speaker"
    );
    assert!(
        !song_reaches_microphone_of::<116>(3, true),
        "headphones keep the song from the microphone"
    );
    assert!(
        !song_reaches_microphone_of::<117>(BUILT_IN_SPEAKER, false),
        "a microphone of its own is not the phone's"
    );
}

#[test]
fn takes_a_record_after_the_same_output_opened_again() {
    assert_eq!(record_after_the_output_moved::<82>(TAKEN_OVER, 3), Went::On);
    assert_eq!(record_after_the_output_moved::<83>(UNPLUGGED, 3), Went::On);
}

fn end_a_take_as_another_output_opens<const N: usize>(codes: &[NonZeroI32]) {
    let (studio, latency_frames) = lose_the_next_opening::<N>(codes);
    studio.mount().expect("the song is mounted");
    let shelf = record_soon(&studio, latency_frames);
    STAGE[N].output_device.store(4, SeqCst);
    STAGE[N].opening_held.store(false, SeqCst);
    assert_eq!(shelf.report(), cut_by(Cut::Output));
    assert_eq!(shelf.frames(), 0, "nothing is kept");
    assert!(!plays_soon(&studio), "the song plays");
}

#[test]
fn ends_a_take_that_starts_while_another_output_opens() {
    end_a_take_as_another_output_opens::<84>(&[]);
}

#[test]
fn ends_a_take_that_starts_while_an_opening_fails_before_the_system_tells_of_another_output() {
    end_a_take_as_another_output_opens::<88>(&[UNPLUGGED]);
    assert_eq!(
        held(&STAGE[88].openings).len(),
        3,
        "the next opening sounds"
    );
}

#[test]
fn takes_a_record_with_the_microphone_opened_again_after_the_output_moved() {
    let studio = Studio::<85>::open();
    studio.listen().expect("the microphone opens");
    studio.mount().expect("the song is mounted");
    move_the_output_by::<85>(TAKEN_OVER, 4);
    let again = studio.listen().expect("the microphone opens again");
    let shelf = record_soon(&studio, again.latency_frames);
    shelf.wait_for_frames(4_000);
    assert!(!shelf.is_finished(), "the take goes on");
}

#[test]
fn takes_a_record_whose_microphone_opened_the_output_on_another_route() {
    let studio = Studio::<86>::open();
    studio.mount().expect("the song is mounted");
    STAGE[86].reopens_output.store(true, SeqCst);
    STAGE[86].output_device.store(4, SeqCst);
    STAGE[86].opening_refused.store(true, SeqCst);
    let heard = studio.listen().expect("the microphone opens");
    let shelf = record_soon(&studio, heard.latency_frames);
    STAGE[86].opening_refused.store(false, SeqCst);
    goes_on(&shelf);
}

fn goes_on(shelf: &Shelf) {
    shelf.wait_for_frames(4_000);
    assert!(!shelf.is_finished(), "the take goes on");
}

fn count_notes<const N: usize>(wanted: &str) -> usize {
    let log = STAGE[N].log();
    log.iter().filter(|note| **note == wanted).count()
}

fn listen_as_a_rest_ends_on<const N: usize>(studio: &Studio<N>, device: i64) -> f64 {
    let stage = &STAGE[N];
    let opened = count_notes::<N>("microphone opened");
    let openings = held(&stage.openings).len();
    stage.output_device.store(device, SeqCst);
    stage.opening_held.store(true, SeqCst);
    let microphone = studio.native.microphone();
    let request = studio.request();
    let listening = thread::spawn(move || microphone.open::<Plug<N>>(request));
    wait_for_opening::<N>(openings + 1);
    thread::sleep(Duration::from_millis(300));
    let opened_early = count_notes::<N>("microphone opened") > opened;
    stage.opening_held.store(false, SeqCst);
    let heard = listening.join().expect("the microphone's thread ends");
    assert!(!opened_early, "the microphone waits for the output");
    heard.expect("the microphone opens").latency_frames
}

fn record_as_a_rest_ends_on<const N: usize>(studio: &Studio<N>, device: i64) -> Arc<Shelf> {
    record_soon(studio, listen_as_a_rest_ends_on(studio, device))
}

fn wait_for_rest<const N: usize>(count: usize) {
    wait_for("the rest of the output", || {
        (count_notes::<N>("speaker closed") == count).then_some(())
    });
}

#[test]
fn takes_a_record_after_a_rest_that_ends_on_another_output() {
    let studio = Studio::<89>::open();
    studio.mount().expect("the song is mounted");
    wait_for_rest::<89>(1);
    goes_on(&record_as_a_rest_ends_on(&studio, 4));
}

#[test]
fn waits_for_the_output_with_a_microphone_opened_while_the_output_goes_to_rest() {
    let studio = Studio::<113>::open();
    STAGE[113].stalls_after_closing.store(true, SeqCst);
    studio.mount().expect("the song is mounted");
    wait_for_rest::<113>(1);
    goes_on(&record_as_a_rest_ends_on(&studio, 4));
}

#[test]
fn takes_a_record_before_any_play_and_after_a_stop_where_the_output_rests_at_once() {
    let studio = Studio::<90>::open();
    studio.mount().expect("the song is mounted");
    assert!(held(&STAGE[90].openings).is_empty(), "nothing plays yet");
    let shelf = record_as_a_rest_ends_on(&studio, 4);
    goes_on(&shelf);
    let stopped = studio.send(PlayerCommandKind::Stop, &[2.0, 1.0, 0.0]);
    stopped.expect("the stop is sent");
    let closed = studio.native.microphone().close(MICROPHONE);
    closed.expect("the microphone closes");
    wait_for_rest::<90>(1);
    goes_on(&record_as_a_rest_ends_on(&studio, 5));
}

fn wait_for_still_openings<const N: usize>() {
    wait_for("an output that waits for the next Play", || {
        let before = held(&STAGE[N].openings).len();
        thread::sleep(Duration::from_millis(200));
        (held(&STAGE[N].openings).len() == before).then_some(())
    });
}

#[test]
fn takes_a_record_after_the_system_took_the_sound_of_a_take_where_the_output_rests_at_once() {
    let studio = Studio::<102>::open();
    studio.mount().expect("the song is mounted");
    let shelf = record_as_a_rest_ends_on(&studio, 3);
    shelf.wait_for_frames(1_000);
    STAGE[102].opening_refused.store(true, SeqCst);
    STAGE[102].lose_output();
    assert_eq!(shelf.report().cut, Some(Cut::Output));
    let closed = studio.native.microphone().close(MICROPHONE);
    closed.expect("the microphone closes");
    wait_for_still_openings::<102>();
    STAGE[102].opening_refused.store(false, SeqCst);
    let latency_frames = listen_as_a_rest_ends_on(&studio, 3);
    let next = Arc::new(Shelf::default());
    let started = studio.start(latency_frames, &next);
    started.expect("the engine answers for the take");
    let acks = studio.events(PlayerEventKind::Ack);
    let pauses = acks.last().expect("the page hears of the song")[8];
    let pressed = studio.press_play(latency_frames, pauses);
    pressed.expect("the play is sent");
    goes_on(&next);
}

fn refuse_outputs<const N: usize>() {
    let stage = &STAGE[N];
    stage.opening_refused.store(true, SeqCst);
    stage.lose_output_by(TAKEN_OVER);
    wait_for("openings that fail", || {
        (held(&stage.openings).len() > 2).then_some(())
    });
}

fn listen_while_no_output_opens<const N: usize>(studio: &Studio<N>) -> f64 {
    refuse_outputs::<N>();
    let asked = Rounds::start();
    let heard = studio.listen().expect("the microphone opens");
    let waited = asked.passed();
    assert!(waited < 50, "answered after {waited} rounds");
    heard.latency_frames
}

#[test]
fn takes_a_record_whose_microphone_opened_while_no_output_did() {
    let studio = Studio::<91>::open();
    studio.mount().expect("the song is mounted");
    let latency_frames = listen_while_no_output_opens(&studio);
    let shelf = record_soon(&studio, latency_frames);
    STAGE[91].output_device.store(4, SeqCst);
    STAGE[91].opening_refused.store(false, SeqCst);
    goes_on(&shelf);
}

#[test]
fn refuses_a_take_once_the_output_left_the_first_device_its_microphone_met() {
    let studio = Studio::<92>::open();
    studio.mount().expect("the song is mounted");
    refuse_outputs::<92>();
    let microphone = studio.native.microphone();
    let request = studio.request();
    let listening = thread::spawn(move || microphone.open::<Plug<92>>(request));
    wait_for("a look at the microphone", || {
        (STAGE[92].looks.load(SeqCst) > 0).then_some(())
    });
    STAGE[92].output_device.store(4, SeqCst);
    STAGE[92].opening_refused.store(false, SeqCst);
    wait_for("the next output", || {
        (!held(&studio.page.reports).is_empty()).then_some(())
    });
    let heard = listening.join().expect("the microphone's thread ends");
    let latency_frames = heard.expect("the microphone opens").latency_frames;
    move_the_output_by::<92>(TAKEN_OVER, 5);
    let shelf = record_soon(&studio, latency_frames);
    assert_eq!(shelf.report(), cut_by(Cut::Output));
}

#[test]
fn takes_a_record_where_the_output_tells_no_device() {
    STAGE[87].nameless_output.store(true, SeqCst);
    assert_eq!(record_after_the_output_moved::<87>(TAKEN_OVER, 4), Went::On);
}

#[test]
fn stops_with_the_song_when_the_system_says_its_output_is_gone() {
    let session = record::<74>();
    let remote = session.studio.native.remote();
    remote.lose_output().expect("the order is taken");
    session.stops_with_the_song_and_keeps_the_microphone();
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
    let TakeReport { cut, gaps, .. } = session.shelf.report();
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
    let TakeReport { cut, gaps, .. } = session.shelf.report();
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
fn fades_a_take_out_before_frames_that_come_too_late_and_in_after_them() {
    let session = record::<111>();
    STAGE[111].deaf.store(true, SeqCst);
    let held_from = STAGE[111].captured();
    wait_for("an input held back", || {
        (STAGE[111].captured() > held_from + 9_600).then_some(())
    });
    STAGE[111].deaf.store(false, SeqCst);
    session.shelf.wait_for_frames(4_000);
    let flush = session.studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    let [Gap { offset, frames, .. }] = session.shelf.report().gaps[..] else {
        panic!("one gap");
    };
    let laid = laid_frames(&held(&session.shelf.chunks), 0.0);
    let gap = offset as usize;
    let back = gap + frames as usize;
    let before = levels_against_the_sung_count(&laid, gap - FADE..gap, gap - FADE - 64..gap - FADE);
    let after =
        levels_against_the_sung_count(&laid, back..back + FADE, back + FADE..back + FADE + 64);
    assert!(
        falls_from_full_to_silence(&before),
        "the take falls to silence before the gap at {gap}: {before:?}"
    );
    let rising: Vec<f64> = after.iter().rev().copied().collect();
    assert!(
        falls_from_full_to_silence(&rising),
        "the take rises from silence after the gap at {back}: {after:?}"
    );
}

fn levels_against_the_sung_count(
    laid: &[(usize, f64, f64)],
    span: Range<usize>,
    whole: Range<usize>,
) -> Vec<f64> {
    let count = |frame: usize| laid.iter().find(|each| each.0 == frame).map(|each| each.1);
    let shifts: Vec<f64> = whole
        .filter_map(|frame| count(frame).map(|sung| sung - frame as f64))
        .collect();
    assert!(!shifts.is_empty(), "the take is whole beside the fade");
    let shift = shifts.iter().sum::<f64>() / shifts.len() as f64;
    span.map(|frame| count(frame).map_or(f64::NAN, |sung| sung / (frame as f64 + shift)))
        .collect()
}

fn falls_from_full_to_silence(levels: &[f64]) -> bool {
    let falls = levels.windows(2).all(|pair| pair[1] <= pair[0] + 1e-3);
    falls
        && levels.first().is_some_and(|first| *first > 0.99)
        && levels.last().is_some_and(|last| *last < 0.01)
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
            .start_take(&[start, 1.0, 1.0, 4_800.0, 0.0, 0.0, 0.0], |_| {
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
            .start_take(&words, |_| Err("the host is closed".to_owned())),
        Err("the host is closed".to_owned())
    );
    assert_eq!(
        studio.native.start_take(
            &[f64::from(PlayerCommandKind::FlushRecording as u8)],
            |_| Err("no store is asked for".to_owned())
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

fn clicks() -> (Vec<i32>, Vec<u8>) {
    let beats = (0..2_000).map(|beat| beat * 2_400 + 300).collect();
    let downbeats = (0..2_000).map(|beat| u8::from(beat % 4 == 0)).collect();
    (beats, downbeats)
}

fn runs_of(chunks: &[Chunk], channels: usize) -> Vec<(u32, Vec<f32>)> {
    let mut runs: Vec<(u32, Vec<f32>)> = Vec::new();
    for chunk in chunks {
        if chunk.offset == 0 {
            runs.push((chunk.start_frame, Vec::new()));
        }
        let (start_frame, samples) = runs.last_mut().expect("a run begins at its offset 0");
        assert_eq!(*start_frame, chunk.start_frame, "a chunk goes on its run");
        assert_eq!(samples.len(), chunk.offset as usize, "a run has no hole");
        samples.extend(chunk.samples.iter().step_by(channels));
    }
    runs
}

#[test]
fn keeps_beside_a_take_on_the_speaker_the_song_it_played_with_a_change_of_its_volume() {
    let studio = Studio::<118>::open();
    move_the_output_by::<118>(TAKEN_OVER, BUILT_IN_SPEAKER);
    let opened = studio.listen_on_a_phone("7");
    let loud = studio.native.set_metronome(clicks(), true, 0.6);
    loud.expect("the clicks sound");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(24_000);
    let soft = studio.native.set_metronome(clicks(), true, 0.15);
    soft.expect("the clicks soften during the take");
    shelf.wait_for_frames(24_000);
    let stop = studio.send(PlayerCommandKind::Stop, &[2.0, 1.0, 0.0]);
    stop.expect("the stop is sent");
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    shelf.report();
    let taken = runs_of(&held(&shelf.chunks), 1);
    let kept = runs_of(&held(&shelf.played), 2);
    let places = |runs: &[(u32, Vec<f32>)]| -> Vec<(u32, usize)> {
        runs.iter()
            .map(|(from, samples)| (*from, samples.len()))
            .collect()
    };
    assert_eq!(
        places(&kept),
        places(&taken),
        "the song lies where the take lies"
    );
    let played = STAGE[118].played_since(0);
    let (_, song) = kept
        .iter()
        .max_by_key(|(_, samples)| samples.len())
        .expect("a run");
    let inner = &song[FADE..song.len() - FADE];
    assert!(inner.len() > 40_000, "the run keeps {} frames", inner.len());
    let found = played
        .windows(inner.len())
        .position(|window| window == inner);
    assert!(found.is_some(), "the kept song is what the speaker played");
    let (before, after) = inner.split_at(inner.len() / 4);
    let loudest = |samples: &[f32]| samples.iter().copied().fold(0.0, f32::max);
    assert!(
        loudest(before) > 2.0 * loudest(&after[after.len() / 2..]),
        "the softer clicks are kept softer"
    );
}

const TURNED_GAIN: f32 = 0.5;
const TURN_LEAD: usize = 624;
const TURN_RAMP: usize = 192;

#[test]
fn keeps_beside_a_take_on_the_speaker_the_song_as_the_system_volume_turned_it() {
    let studio = Studio::<119>::open();
    move_the_output_by::<119>(TAKEN_OVER, BUILT_IN_SPEAKER);
    let opened = studio.listen_on_a_phone("7");
    let clicks_on = studio.native.set_metronome(clicks(), true, 0.6);
    clicks_on.expect("the clicks sound");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(24_000);
    let now = STAGE[119].written_frames();
    let levels = vec![(BUILT_IN_SPEAKER.to_string(), TURNED_GAIN)];
    let turned = studio.native.hear_system_volume(nanos_at(now), levels);
    turned.expect("the engine follows the system's volume");
    shelf.wait_for_frames(24_000);
    let stop = studio.send(PlayerCommandKind::Stop, &[2.0, 1.0, 0.0]);
    stop.expect("the stop is sent");
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    shelf.report();
    let runs = runs_of(&held(&shelf.played), 2);
    let played = STAGE[119].played_since(0);
    let (_, song) = runs
        .iter()
        .max_by_key(|(_, samples)| samples.len())
        .expect("a run");
    let inner = &song[FADE..song.len() - FADE];
    let head = &inner[..4_000];
    let place = played
        .windows(head.len())
        .position(|window| window == head)
        .expect("the kept song is what the speaker played before the turn");
    let changed = inner
        .iter()
        .zip(&played[place..])
        .position(|(kept, sounded)| kept.to_bits() != sounded.to_bits())
        .expect("the kept song turns");
    let sounds_at = usize::try_from(now).expect("a frame is whole") + TURN_LEAD;
    assert!(
        (place + changed).abs_diff(sounds_at + 1) <= 2,
        "the turn is kept at {}, where the speaker sounded it at {sounds_at}",
        place + changed
    );
    let settled = changed + TURN_RAMP;
    let after = inner[settled..]
        .iter()
        .zip(&played[place + settled..])
        .filter(|(_, sounded)| sounded.abs() > 0.0);
    let mut compared = 0;
    for (kept, sounded) in after {
        assert_eq!(
            *kept,
            sounded * TURNED_GAIN,
            "the song after the turn is kept turned"
        );
        compared += 1;
    }
    assert!(
        compared > 1_000,
        "{compared} frames compared after the turn"
    );
}

const SPEAKER_GAIN: f32 = 0.25;
const OTHER_GAIN: f32 = 0.9;

#[test]
fn keeps_beside_a_take_on_the_speaker_the_song_at_the_volume_of_the_speaker() {
    let studio = Studio::<120>::open();
    let levels = vec![
        ("0".to_owned(), OTHER_GAIN),
        (BUILT_IN_SPEAKER.to_string(), SPEAKER_GAIN),
    ];
    let heard = studio
        .native
        .hear_system_volume(nanos_at(STAGE[120].written_frames()), levels);
    heard.expect("the engine hears the system's volume on every output");
    move_the_output_by::<120>(TAKEN_OVER, BUILT_IN_SPEAKER);
    let opened = studio.listen_on_a_phone("7");
    let clicks_on = studio.native.set_metronome(clicks(), true, 0.6);
    clicks_on.expect("the clicks sound");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(48_000);
    let stop = studio.send(PlayerCommandKind::Stop, &[2.0, 1.0, 0.0]);
    stop.expect("the stop is sent");
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    shelf.report();
    let runs = runs_of(&held(&shelf.played), 2);
    let played = STAGE[120].played_since(0);
    let (_, song) = runs
        .iter()
        .max_by_key(|(_, samples)| samples.len())
        .expect("a run");
    let inner = &song[FADE..song.len() - FADE];
    assert!(inner.len() > 40_000, "the run keeps {} frames", inner.len());
    assert!(
        inner.iter().any(|sample| sample.abs() > 0.0),
        "the run holds the song"
    );
    let found = played.windows(inner.len()).position(|window| {
        window
            .iter()
            .zip(inner)
            .all(|(sounded, kept)| (sounded * SPEAKER_GAIN).to_bits() == kept.to_bits())
    });
    assert!(
        found.is_some(),
        "the kept song is the speaker's at its volume"
    );
}

#[test]
fn tells_the_store_where_the_singer_tapped_the_stop() {
    let session = record::<76>();
    session.shelf.wait_for_frames(12_000);
    let stop = session
        .studio
        .send(PlayerCommandKind::Stop, &[2.0, 1.0, 0.0]);
    stop.expect("the stop is sent");
    wait_for("the song to stop", || session.stopped_at());
    let flush = session.studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    let report = session.shelf.report();
    let tap = report
        .tap
        .expect("the store hears where the stop was tapped");
    let tapped = f64::from(tap.start_frame) + f64::from(tap.offset);
    let before = session.sung_to() - tapped;
    let heard_on = OUTPUT_LAG as f64 + FADE_FRAMES as f64;
    assert!(
        (before - heard_on).abs() <= 128.0,
        "tapped {before} frames before the end, heard on for {heard_on}"
    );
}
