use std::{
    num::NonZeroI32,
    sync::{Arc, atomic::Ordering::SeqCst, mpsc},
    thread,
    time::Duration,
};

use musetric_dsp::player::{PlayerCommandKind, PlayerEventKind};
use musetric_native_engine::take::Cut;

use crate::{
    fake::{
        BUILT_IN_SPEAKER, GONE, MICROPHONE, STAGE, Shelf, Studio, TAKEN_OVER, held,
        move_the_output_by, wait_for,
    },
    monitoring::{Mouth, SPEAKER, WIRED, hears, openings, put_on, request, wait_for_sound},
};

const LONGER_THAN_THE_CUT: Duration = Duration::from_millis(400);
const LONGER_THAN_A_REST: Duration = Duration::from_millis(500);

fn is_stopped<const N: usize>(studio: &Studio<N>) -> bool {
    let acks = studio.events(PlayerEventKind::Ack);
    acks.last().is_some_and(|ack| ack[2] < 1.0)
}

fn play_to<const N: usize>(device: &str) -> Studio<N> {
    STAGE[N].one_unit.store(true, SeqCst);
    put_on::<N>(device);
    Studio::open()
}

fn sing<const N: usize>(studio: &Studio<N>) -> Arc<Shelf> {
    let opened = studio.listen().expect("the microphone opens");
    let recording = studio.record(opened.latency_frames);
    let shelf = recording.expect("the take starts");
    expect_heard::<N>(&shelf);
    shelf
}

fn expect_heard<const N: usize>(shelf: &Shelf) {
    shelf.wait_for_frames(24_000);
    assert!(hears::<N>(), "the output plays without the take");
}

fn play_through_a_change<const N: usize>(
    studio: &Studio<N>,
    (code, device): (NonZeroI32, &str),
    before_the_opening: impl FnOnce(),
) {
    let before = openings::<N>();
    STAGE[N].opening_held.store(true, SeqCst);
    put_on::<N>(device);
    STAGE[N].lose_output_by(code);
    wait_for("the change", || {
        (!held(&studio.page.route).is_empty()).then_some(())
    });
    thread::sleep(LONGER_THAN_THE_CUT);
    let ordered = studio.native.remote().play();
    ordered.expect("the song is mounted");
    before_the_opening();
    STAGE[N].opening_held.store(false, SeqCst);
    wait_for("the song", || (!is_stopped(studio)).then_some(()));
    thread::sleep(LONGER_THAN_A_REST);
    assert!(!is_stopped(studio), "the song plays on");
    assert_eq!(openings::<N>() - before, 1, "the openings after the change");
}

#[test]
fn leaves_the_microphone_off_for_a_song_that_plays_on_after_a_pull_in_a_take() {
    let studio = play_to::<201>(WIRED);
    studio.answering(|| {
        let shelf = sing(&studio);
        play_through_a_change(&studio, (GONE, SPEAKER), || ());
        assert_eq!(shelf.report().cut, Some(Cut::Output));
        assert!(!hears::<201>(), "the speaker plays with the microphone");
    });
}

#[test]
fn leaves_the_microphone_off_after_a_take_that_ended_before_the_next_output_opened() {
    let studio = play_to::<202>(WIRED);
    studio.answering(|| {
        let shelf = sing(&studio);
        play_through_a_change(&studio, (GONE, SPEAKER), || {
            assert_eq!(shelf.report().cut, Some(Cut::Output));
        });
        assert!(!hears::<202>(), "the speaker plays with the microphone");
    });
}

#[test]
fn leaves_the_microphone_off_after_a_pull_between_the_end_of_a_take_and_its_microphone() {
    let studio = play_to::<203>(WIRED);
    studio.answering(|| {
        let shelf = sing(&studio);
        let stop = studio.send(PlayerCommandKind::Stop, &[2.0, 1.0, 0.0]);
        stop.expect("the stop is sent");
        let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
        flush.expect("the take ends");
        assert_eq!(shelf.report().cut, None);
        play_through_a_change(&studio, (GONE, SPEAKER), || ());
        assert!(!hears::<203>(), "the speaker plays with the microphone");
    });
}

#[test]
fn leaves_the_microphone_off_after_a_plug_in_a_take_without_the_voice() {
    let studio = play_to::<204>(SPEAKER);
    studio.answering(|| {
        sing(&studio);
        play_through_a_change(&studio, (TAKEN_OVER, WIRED), || ());
        assert!(!hears::<204>(), "the headphones play with the microphone");
    });
}

#[test]
fn hears_the_voice_with_one_opening_after_a_plug_in_a_take() {
    let studio = play_to::<205>(SPEAKER);
    studio.answering(|| {
        let (lost, gone) = mpsc::channel();
        let (changed, _told) = mpsc::channel();
        let asked = request(2_000.0, lost, changed);
        let opened = studio.native.monitoring().open::<Mouth<205>>(asked);
        opened.expect("the voice waits for headphones");
        sing(&studio);
        play_through_a_change(&studio, (TAKEN_OVER, WIRED), || ());
        wait_for_sound::<205>();
        assert!(hears::<205>(), "the headphones play without the voice");
        assert!(gone.try_recv().is_err(), "the voice was told as lost");
    });
}

#[test]
fn hears_the_next_take_after_a_pull_in_one() {
    let studio = play_to::<206>(WIRED);
    studio.answering(|| {
        let shelf = sing(&studio);
        play_through_a_change(&studio, (GONE, SPEAKER), || ());
        shelf.report();
        let closed = studio.native.microphone().close(MICROPHONE);
        closed.expect("the microphone closes");
        let opened = studio.listen().expect("the next microphone opens");
        let next = Arc::new(Shelf::default());
        let started = studio.start(opened.latency_frames, &next);
        started.expect("the next take starts");
        expect_heard::<206>(&next);
    });
}

#[test]
fn plays_on_when_the_microphone_of_a_past_take_ends_by_itself() {
    let studio = play_to::<207>(WIRED);
    studio.answering(|| {
        sing(&studio);
        play_through_a_change(&studio, (GONE, SPEAKER), || ());
        let changes = held(&studio.page.route).len();
        let told = studio.lost.recv_timeout(Duration::from_secs(10));
        let reason = told.expect("the end of the microphone is told");
        assert!(reason.contains("gave no sound"), "{reason}");
        thread::sleep(LONGER_THAN_A_REST);
        assert!(!is_stopped(&studio), "the song plays on");
        let told_after = held(&studio.page.route).len();
        assert_eq!(told_after, changes, "the page hears of another change");
    });
}

#[test]
fn hears_a_microphone_without_a_take_after_a_pull() {
    let studio = play_to::<208>(WIRED);
    studio.listen().expect("the microphone opens");
    assert!(hears::<208>(), "the output opens without the microphone");
    move_the_output_by::<208>(GONE, BUILT_IN_SPEAKER);
    assert!(
        hears::<208>(),
        "the next output opens without the microphone"
    );
}
