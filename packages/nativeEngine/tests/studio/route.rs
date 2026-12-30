use std::{
    num::NonZeroI32,
    sync::{Arc, atomic::Ordering::SeqCst},
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::player::{PlayerCommandKind, PlayerEventKind};
use musetric_native_engine::{
    calibration::Notice,
    route::{Became, RouteChange, RouteDevice},
    take::Cut,
};

use crate::fake::{
    BUILT_IN_SPEAKER, GONE, HEADPHONES, MICROPHONE, STAGE, Shelf, Studio, TAKEN_OVER, UNPLUGGED,
    held, move_the_output_by, wait_for, wait_for_opening,
};

const ROOM: i64 = 432;
const HALF_A_SECOND: i64 = 24_000;
const ROUND_GAP: f64 = 0.0;
const ROUND_LEAD: f64 = 4_800.0;
const LONGER_THAN_CLICKS_APART: Duration = Duration::from_millis(1_200);
const LONGER_THAN_A_REST: Duration = Duration::from_millis(500);

const OUTPUT_GONE: RouteChange = RouteChange {
    device: RouteDevice::Output,
    became: Became::Gone,
};
const OUTPUT_TAKEN_OVER: RouteChange = RouteChange {
    device: RouteDevice::Output,
    became: Became::TakenOver,
};
const MICROPHONE_GONE: RouteChange = RouteChange {
    device: RouteDevice::Microphone,
    became: Became::Gone,
};

fn change<const N: usize>(told: RouteChange) {
    match told {
        OUTPUT_GONE => move_the_output_by::<N>(GONE, BUILT_IN_SPEAKER),
        OUTPUT_TAKEN_OVER => move_the_output_by::<N>(TAKEN_OVER, BUILT_IN_SPEAKER),
        _ => {
            let failure = held(&STAGE[N].failure).clone();
            failure.expect("the microphone is open").report(GONE);
        }
    }
}

fn wait_told<const N: usize>(studio: &Studio<N>) -> Vec<RouteChange> {
    wait_for("the change to be told", || {
        (!held(&studio.page.route).is_empty()).then_some(())
    });
    thread::sleep(Duration::from_millis(100));
    held(&studio.page.route).clone()
}

fn wait_told_both<const N: usize>(studio: &Studio<N>) -> Vec<RouteChange> {
    wait_for("both changes to be told", || {
        (held(&studio.page.route).len() > 1).then_some(())
    });
    wait_told(studio)
}

fn wait_sound<const N: usize>() {
    wait_for("the first click", || {
        (STAGE[N].loudest_since(0) > 0.0).then_some(())
    });
}

fn listen<const N: usize>() -> Studio<N> {
    let studio = Studio::<N>::open();
    STAGE[N].echo.store(ROOM, SeqCst);
    studio.listen().expect("the microphone opens");
    studio
}

fn falls_silent<const N: usize>(studio: &Studio<N>, told: RouteChange) {
    let notices = held(&studio.page.notices).len();
    change::<N>(told);
    assert_eq!(wait_told(studio), [told]);
    let quiet_from = STAGE[N].played_frames();
    thread::sleep(LONGER_THAN_CLICKS_APART);
    assert!(
        STAGE[N].loudest_since(quiet_from) <= 0.0,
        "a click sounds after {told:?}"
    );
    let ends = held(&studio.page.notices)[notices..]
        .iter()
        .filter(|notice| matches!(notice, Notice::Done { .. } | Notice::Failed { .. }))
        .count();
    assert_eq!(ends, 0, "{told:?} is told once, and by nothing else");
}

fn cut_a_calibration<const N: usize>(told: RouteChange) {
    let studio = listen::<N>();
    studio.answering(|| {
        studio.native.calibrate(0.0).expect("the microphone hears");
        wait_sound::<N>();
        falls_silent(&studio, told);
    });
}

fn cut_a_calibration_that_begins<const N: usize>(told: RouteChange) {
    let studio = listen::<N>();
    studio.answering(|| {
        studio.native.calibrate(0.0).expect("the microphone hears");
        falls_silent(&studio, told);
    });
}

fn cut_the_check_clicks<const N: usize>(told: RouteChange) {
    let studio = listen::<N>();
    studio.answering(|| {
        let round = studio.native.start_round(ROUND_GAP, ROUND_LEAD, false);
        round.expect("the clicks play");
        wait_sound::<N>();
        falls_silent(&studio, told);
    });
}

fn cut_the_voice<const N: usize>(told: RouteChange) {
    let studio = listen::<N>();
    studio.answering(|| {
        let started = studio.native.start_voice_level();
        started.expect("the measure begins");
        change::<N>(told);
        assert_eq!(wait_told(&studio), [told]);
        let finish = studio.native.finish_voice_level();
        let answer = finish.expect("the engine runs").wait(&1_usize);
        let unasked = answer.expect_err("nothing is measured");
        assert!(unasked.contains("not being measured"), "{unasked}");
    });
}

fn cut_a_take<const N: usize>(told: RouteChange) -> (Studio<N>, Arc<Shelf>) {
    let studio = Studio::<N>::open();
    let opened = studio.listen().expect("the microphone opens");
    let shelf = studio.answering(|| {
        let recording = studio.record(opened.latency_frames);
        let kept = recording.expect("the take starts");
        kept.wait_for_frames(24_000);
        change::<N>(told);
        assert_eq!(wait_told(&studio), [told]);
        kept.report();
        kept
    });
    (studio, shelf)
}

fn begin_a_calibration<const N: usize>(studio: &Studio<N>) {
    let heard = STAGE[N].played_frames();
    studio.native.calibrate(0.0).expect("the microphone hears");
    wait_for("the first click", || {
        (STAGE[N].loudest_since(heard) > 0.0).then_some(())
    });
}

fn count_ends<const N: usize>(studio: &Studio<N>) -> usize {
    let notices = held(&studio.page.notices);
    notices
        .iter()
        .filter(|notice| matches!(notice, Notice::Done { .. } | Notice::Failed { .. }))
        .count()
}

fn plug_back_in_a_calibration<const N: usize>() {
    let studio = listen::<N>();
    studio.answering(|| {
        begin_a_calibration(&studio);
        move_the_output_by::<N>(GONE, BUILT_IN_SPEAKER);
        assert_eq!(wait_told(&studio), [OUTPUT_GONE]);
        begin_a_calibration(&studio);
        move_the_output_by::<N>(UNPLUGGED, HEADPHONES);
        assert_eq!(wait_told_both(&studio), [OUTPUT_GONE, OUTPUT_TAKEN_OVER]);
        let quiet_from = STAGE[N].played_frames();
        thread::sleep(LONGER_THAN_CLICKS_APART);
        assert!(STAGE[N].loudest_since(quiet_from) <= 0.0);
        assert_eq!(count_ends(&studio), 0, "the change is told by nothing else");
    });
}

fn stand_in_a_calibration<const N: usize>() {
    let studio = listen::<N>();
    studio.answering(|| {
        begin_a_calibration(&studio);
        move_the_output_by::<N>(UNPLUGGED, HEADPHONES);
        wait_for("the end of the calibration", || {
            (count_ends(&studio) > 0).then_some(())
        });
        assert!(held(&studio.page.route).is_empty());
    });
}

fn change_before_a_calibration<const N: usize>(first: i64, changes: &[(NonZeroI32, i64)]) {
    STAGE[N].output_device.store(first, SeqCst);
    let studio = listen::<N>();
    studio.answering(|| {
        thread::sleep(LONGER_THAN_A_REST);
        assert!(
            !STAGE[N].log().contains(&"speaker closed"),
            "the microphone keeps a silent output open"
        );
        for (code, device) in changes {
            move_the_output_by::<N>(*code, *device);
        }
        let known = held(&studio.page.route).clone();
        begin_a_calibration(&studio);
        let clicked = STAGE[N].played_frames();
        thread::sleep(LONGER_THAN_CLICKS_APART);
        assert!(STAGE[N].loudest_since(clicked) > 0.0, "the clicks go on");
        assert_eq!(*held(&studio.page.route), known);
        assert_eq!(count_ends(&studio), 0);
    });
}

fn change_while_a_calibration_waits_for_its_output<const N: usize>() {
    let studio = listen::<N>();
    studio.answering(|| {
        let openings = held(&STAGE[N].openings).len();
        STAGE[N].opening_held.store(true, SeqCst);
        STAGE[N].lose_output_by(UNPLUGGED);
        wait_for_opening::<N>(openings + 1);
        studio.native.calibrate(0.0).expect("the microphone hears");
        STAGE[N].output_device.store(BUILT_IN_SPEAKER, SeqCst);
        STAGE[N].opening_held.store(false, SeqCst);
        assert_eq!(wait_told(&studio), [OUTPUT_TAKEN_OVER]);
        let quiet_from = STAGE[N].played_frames();
        thread::sleep(LONGER_THAN_CLICKS_APART);
        assert!(STAGE[N].loudest_since(quiet_from) <= 0.0);
        assert_eq!(count_ends(&studio), 0, "the change is told by nothing else");
    });
}

fn is_stopped<const N: usize>(studio: &Studio<N>) -> bool {
    let acks = studio.events(PlayerEventKind::Ack);
    acks.last().is_some_and(|ack| ack[2] < 1.0)
}

fn change_under_a_song<const N: usize>(told: RouteChange) -> bool {
    let studio = Studio::<N>::open();
    let opened = studio.listen().expect("the microphone opens");
    studio.answering(|| {
        studio.play(opened.latency_frames).expect("the song plays");
        thread::sleep(Duration::from_millis(200));
        change::<N>(told);
        assert_eq!(wait_told(&studio), [told]);
        is_stopped(&studio)
    })
}

fn stop_by_the_system<const N: usize>(studio: &Studio<N>) {
    let lost = studio.native.remote().lose_output();
    lost.expect("the engine runs");
}

fn play_a_while<const N: usize>() -> Studio<N> {
    let studio = listen::<N>();
    studio.answering(|| {
        studio.play(0.0).expect("the song plays");
        thread::sleep(Duration::from_millis(200));
    });
    studio
}

fn press_play_again<const N: usize>(studio: &Studio<N>) {
    wait_for("the song to stop", || is_stopped(studio).then_some(()));
    studio.press_play(0.0, 1.0).expect("the song plays again");
}

fn pull_after_a_take_over<const N: usize>(plays: bool) -> Vec<RouteChange> {
    let studio = listen::<N>();
    studio.answering(|| {
        studio.mount().expect("the song is mounted");
        if plays {
            studio.press_play(0.0, 0.0).expect("the song plays");
            thread::sleep(Duration::from_millis(200));
        }
        change::<N>(OUTPUT_TAKEN_OVER);
        stop_by_the_system(&studio);
        wait_told(&studio)
    })
}

#[test]
fn cuts_a_calibration_whatever_device_changed() {
    cut_a_calibration::<127>(OUTPUT_GONE);
    cut_a_calibration::<128>(OUTPUT_TAKEN_OVER);
    cut_a_calibration::<129>(MICROPHONE_GONE);
}

#[test]
fn cuts_a_calibration_whose_first_click_has_not_sounded() {
    cut_a_calibration_that_begins::<151>(OUTPUT_TAKEN_OVER);
    cut_a_calibration_that_begins::<152>(MICROPHONE_GONE);
}

#[test]
fn cuts_the_check_clicks_whatever_device_changed() {
    cut_the_check_clicks::<130>(OUTPUT_GONE);
    cut_the_check_clicks::<131>(OUTPUT_TAKEN_OVER);
    cut_the_check_clicks::<132>(MICROPHONE_GONE);
}

#[test]
fn measures_no_voice_over_a_changed_device() {
    cut_the_voice::<133>(OUTPUT_GONE);
    cut_the_voice::<134>(OUTPUT_TAKEN_OVER);
    cut_the_voice::<135>(MICROPHONE_GONE);
}

#[test]
fn keeps_a_take_up_to_any_changed_device_and_stops_the_song() {
    let (gone, kept) = cut_a_take::<136>(OUTPUT_GONE);
    assert_eq!(kept.report().cut, Some(Cut::Output));
    assert!(is_stopped(&gone));
    let (taken_over, shelf) = cut_a_take::<137>(OUTPUT_TAKEN_OVER);
    assert_eq!(shelf.report().cut, Some(Cut::Output));
    assert!(is_stopped(&taken_over));
    let (_, unheard) = cut_a_take::<138>(MICROPHONE_GONE);
    assert!(matches!(unheard.report().cut, Some(Cut::Microphone(_))));
}

fn change_under_a_take_that_waits_for_its_output<const N: usize>(studio: &Studio<N>) {
    let opened = studio.listen().expect("the microphone opens");
    let recording = studio.record(opened.latency_frames);
    let shelf = recording.expect("the take starts");
    shelf.wait_for_frames(2_000);
    STAGE[N].output_device.store(BUILT_IN_SPEAKER, SeqCst);
    STAGE[N].opening_held.store(true, SeqCst);
    STAGE[N].frames_to_close.store(HALF_A_SECOND, SeqCst);
    STAGE[N].lose_output_by(UNPLUGGED);
    thread::sleep(Duration::from_millis(1_200));
    let ended_early = shelf.is_finished();
    STAGE[N].opening_held.store(false, SeqCst);
    assert_eq!(wait_told(studio), [OUTPUT_TAKEN_OVER]);
    assert!(!ended_early, "the take waits for the output");
    assert_eq!(shelf.report().cut, Some(Cut::Output));
}

#[test]
fn tells_a_change_of_a_take_that_still_waits_for_an_output_slow_to_open() {
    change_under_a_take_that_waits_for_its_output(&Studio::<167>::open());
}

#[test]
fn tells_a_change_of_a_take_whose_output_had_just_opened_after_a_rest() {
    let studio = listen::<197>();
    let closed = studio.native.microphone().close(MICROPHONE);
    closed.expect("the microphone closes");
    wait_for("the rest of the output", || {
        STAGE[197].log().contains(&"speaker closed").then_some(())
    });
    change_under_a_take_that_waits_for_its_output(&studio);
}

#[test]
fn tells_a_change_of_a_take_whose_output_had_just_opened_after_a_loss() {
    let studio = Studio::<198>::open();
    wait_for("the first clock of the output", || {
        *held(&studio.page.clock)
    });
    move_the_output_by::<198>(UNPLUGGED, HEADPHONES);
    change_under_a_take_that_waits_for_its_output(&studio);
}

#[test]
fn tells_a_change_of_a_take_before_its_end_when_the_next_output_tells_its_place_late() {
    let studio = Studio::<199>::open();
    let opened = studio.listen().expect("the microphone opens");
    let recording = studio.record(opened.latency_frames);
    let shelf = recording.expect("the take starts");
    shelf.wait_for_frames(2_000);
    let openings = held(&STAGE[199].openings).len();
    STAGE[199].output_device.store(BUILT_IN_SPEAKER, SeqCst);
    STAGE[199].frames_to_close.store(HALF_A_SECOND, SeqCst);
    STAGE[199].silent_output.store(true, SeqCst);
    STAGE[199].lose_output_by(UNPLUGGED);
    wait_for_opening::<199>(openings + 1);
    let late = Instant::now() + Duration::from_millis(400);
    let mut ended_untold = false;
    while Instant::now() < late {
        thread::sleep(Duration::from_millis(1));
        ended_untold |= shelf.is_finished() && held(&studio.page.route).is_empty();
    }
    STAGE[199].silent_output.store(false, SeqCst);
    assert_eq!(wait_told(&studio), [OUTPUT_TAKEN_OVER]);
    assert!(!ended_untold, "the take waits for the name of the output");
    assert_eq!(shelf.report().cut, Some(Cut::Output));
}

#[test]
fn meets_a_stop_at_once_under_a_cut_take_and_tells_no_change_when_no_output_opens() {
    let studio = Studio::<200>::open();
    let opened = studio.listen().expect("the microphone opens");
    let recording = studio.record(opened.latency_frames);
    let shelf = recording.expect("the take starts");
    shelf.wait_for_frames(2_000);
    let openings = held(&STAGE[200].openings).len();
    STAGE[200].frames_to_close.store(HALF_A_SECOND, SeqCst);
    STAGE[200].opening_refused.store(true, SeqCst);
    STAGE[200].lose_output_by(UNPLUGGED);
    wait_for("an opening that fails", || {
        (held(&STAGE[200].openings).len() > openings).then_some(())
    });
    let stop = studio.send(PlayerCommandKind::Stop, &[2.0, 1.0, 0.0]);
    stop.expect("the stop is sent");
    wait_for("the answer to the stop", || {
        let acks = studio.events(PlayerEventKind::Ack);
        acks.iter().any(|ack| ack[1] >= 2.0).then_some(())
    });
    thread::sleep(Duration::from_millis(100));
    assert!(
        !shelf.is_finished(),
        "the answer waits for the end of the take"
    );
    assert_eq!(shelf.report().cut, Some(Cut::Output));
    assert!(shelf.frames() >= 2_000, "the take is kept");
    assert!(held(&studio.page.route).is_empty(), "nothing took over");
}

#[test]
fn stops_a_song_only_for_an_output_that_is_gone() {
    assert!(change_under_a_song::<139>(OUTPUT_GONE));
    assert!(!change_under_a_song::<140>(OUTPUT_TAKEN_OVER));
    assert!(!change_under_a_song::<141>(MICROPHONE_GONE));
}

#[test]
fn tells_an_output_that_took_over_unsaid_by_the_one_that_opened() {
    let studio = listen::<142>();
    studio.answering(|| {
        studio.play(0.0).expect("the song plays");
        thread::sleep(Duration::from_millis(500));
        move_the_output_by::<142>(UNPLUGGED, BUILT_IN_SPEAKER);
        assert_eq!(wait_told(&studio), [OUTPUT_TAKEN_OVER]);
        move_the_output_by::<142>(UNPLUGGED, BUILT_IN_SPEAKER);
        assert_eq!(wait_told(&studio), [OUTPUT_TAKEN_OVER]);
    });
}

#[test]
fn tells_an_output_that_the_microphone_comes_back_to_unsaid() {
    plug_back_in_a_calibration::<153>();
    plug_back_in_a_calibration::<154>();
}

#[test]
fn tells_no_change_of_an_output_that_stood_still_and_opened_again() {
    stand_in_a_calibration::<155>();
    stand_in_a_calibration::<156>();
}

#[test]
fn begins_a_calibration_on_an_output_that_changed_before_its_press() {
    let out_and_back_in = [(GONE, BUILT_IN_SPEAKER), (UNPLUGGED, HEADPHONES)];
    change_before_a_calibration::<157>(HEADPHONES, &out_and_back_in);
    change_before_a_calibration::<158>(HEADPHONES, &out_and_back_in);
    let only_in = [(UNPLUGGED, HEADPHONES)];
    change_before_a_calibration::<159>(BUILT_IN_SPEAKER, &only_in);
    change_before_a_calibration::<160>(BUILT_IN_SPEAKER, &only_in);
}

#[test]
fn tells_an_output_that_changed_while_a_pressed_calibration_waited_for_it() {
    change_while_a_calibration_waits_for_its_output::<161>();
    change_while_a_calibration_waits_for_its_output::<162>();
}

#[test]
fn tells_an_output_that_the_system_calls_gone_though_no_song_is_open() {
    let studio = listen::<143>();
    studio.answering(|| {
        studio.native.calibrate(0.0).expect("the microphone hears");
        wait_sound::<143>();
        let lost = studio.native.remote().lose_output();
        lost.expect("the engine runs");
        assert_eq!(wait_told(&studio), [OUTPUT_GONE]);
        let quiet_from = STAGE[143].played_frames();
        thread::sleep(LONGER_THAN_CLICKS_APART);
        assert!(STAGE[143].loudest_since(quiet_from) <= 0.0);
    });
}

#[test]
fn plays_on_when_play_was_pressed_between_the_system_and_the_stream_of_one_pull() {
    let studio = play_a_while::<144>();
    studio.answering(|| {
        stop_by_the_system(&studio);
        press_play_again(&studio);
        change::<144>(OUTPUT_GONE);
        assert_eq!(wait_told(&studio), [OUTPUT_GONE, OUTPUT_TAKEN_OVER]);
        assert!(!is_stopped(&studio));
    });
}

#[test]
fn plays_on_when_play_was_pressed_between_the_stream_and_the_system_of_one_pull() {
    let studio = play_a_while::<145>();
    studio.answering(|| {
        change::<145>(OUTPUT_GONE);
        press_play_again(&studio);
        stop_by_the_system(&studio);
        assert_eq!(wait_told(&studio), [OUTPUT_GONE]);
        assert!(!is_stopped(&studio));
    });
}

#[test]
fn stops_a_song_that_went_on_when_the_system_then_tells_its_output_gone() {
    let told = pull_after_a_take_over::<146>(true);
    assert_eq!(told, [OUTPUT_TAKEN_OVER, OUTPUT_GONE]);
    let at_rest = pull_after_a_take_over::<147>(false);
    assert_eq!(at_rest, [OUTPUT_TAKEN_OVER]);
}

fn play_while_the_next_output_opens<const N: usize>(code: NonZeroI32, told: RouteChange) {
    let studio = Studio::<N>::open();
    let opened = studio.listen().expect("the microphone opens");
    let stage = &STAGE[N];
    studio.answering(|| {
        let recording = studio.record(opened.latency_frames);
        let shelf = recording.expect("the take starts");
        shelf.wait_for_frames(24_000);
        stage.opening_held.store(true, SeqCst);
        stage.output_device.store(BUILT_IN_SPEAKER, SeqCst);
        stage.lose_output_by(code);
        assert_eq!(wait_told(&studio), [told]);
        let ordered = studio.native.remote().play();
        ordered.expect("the song is mounted");
        stage.opening_held.store(false, SeqCst);
        assert_eq!(shelf.report().cut, Some(Cut::Output));
        wait_for("the song", || (!is_stopped(&studio)).then_some(()));
        thread::sleep(LONGER_THAN_A_REST);
        assert!(!is_stopped(&studio), "the song plays on after {told:?}");
    });
}

#[test]
fn plays_for_the_system_that_asked_while_the_next_output_opened_under_a_cut_take() {
    play_while_the_next_output_opens::<78>(TAKEN_OVER, OUTPUT_TAKEN_OVER);
    play_while_the_next_output_opens::<79>(GONE, OUTPUT_GONE);
}

#[test]
fn cuts_a_take_once_when_a_headset_takes_both_devices() {
    let (output_first, by_output) = cut_a_take::<148>(OUTPUT_TAKEN_OVER);
    output_first.answering(|| {
        change::<148>(MICROPHONE_GONE);
        let told = wait_told_both(&output_first);
        assert_eq!(told, [OUTPUT_TAKEN_OVER, MICROPHONE_GONE]);
    });
    assert_eq!(by_output.report().cut, Some(Cut::Output));
    let (microphone_first, by_microphone) = cut_a_take::<149>(MICROPHONE_GONE);
    microphone_first.answering(|| {
        change::<149>(OUTPUT_TAKEN_OVER);
        let told = wait_told_both(&microphone_first);
        assert_eq!(told, [MICROPHONE_GONE, OUTPUT_TAKEN_OVER]);
    });
    let cut = by_microphone.report().cut;
    assert!(matches!(cut, Some(Cut::Microphone(_))));
}

#[test]
fn leaves_a_song_at_rest_as_it_is_when_its_output_is_pulled() {
    let studio = listen::<150>();
    studio.answering(|| {
        studio.mount().expect("the song is mounted");
        thread::sleep(Duration::from_millis(100));
        let acks = studio.events(PlayerEventKind::Ack).len();
        stop_by_the_system(&studio);
        assert_eq!(wait_told(&studio), [OUTPUT_GONE]);
        assert_eq!(studio.events(PlayerEventKind::Ack).len(), acks);
        studio.press_play(0.0, 0.0).expect("the song plays");
        wait_for("the song", || (!is_stopped(&studio)).then_some(()));
    });
}
