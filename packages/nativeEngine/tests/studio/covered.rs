use std::{
    sync::{atomic::Ordering::SeqCst, mpsc},
    thread,
    time::Duration,
};

use musetric_dsp::player::{PlayerCommandKind, PlayerEventKind};
use musetric_native_engine::{
    monitoring::{Monitoring, MonitoringRequest, OpenedMonitoring, OutputKind, Refusal},
    take::TakeReport,
};

use crate::{
    fake::{OUTPUT_LAG, STAGE, Studio, UNPLUGGED, held, wait_for, wait_in_song},
    monitoring::{
        Heard, Mouth, SOME_ROUTE_READS, SPEAKER, WIRED, hears, kind_of, mouths, openings, put_on,
        request, rests, wait_for_sound,
    },
};

const BLINKS: [Duration; 3] = [
    Duration::from_millis(5),
    Duration::from_millis(30),
    Duration::from_millis(70),
];
const TAKEN: usize = 96_000;
const LONGEST: usize = 960_000;
const LONGER_THAN_A_BLINK: Duration = Duration::from_millis(300);
const COVERED: Duration = Duration::from_millis(60);
const SHORTER_THAN_PATIENCE: Duration = Duration::from_secs(2);
const LONGER_THAN_PATIENCE: Duration = Duration::from_secs(4);

pub(crate) struct Voice {
    gone: mpsc::Receiver<String>,
    told: mpsc::Receiver<Heard>,
}

impl Voice {
    fn is_kept(&self) {
        let lost = self.gone.try_recv();
        assert!(lost.is_err(), "the voice was told as lost: {lost:?}");
    }

    fn tells(&self, expected: &[Refusal]) {
        let muted: Vec<_> = self.told.try_iter().filter_map(Result::err).collect();
        assert_eq!(muted, expected);
    }
}

fn ask_for_the_voice<const N: usize>(monitoring: &Monitoring) -> Voice {
    let (lost, gone) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let asked = MonitoringRequest {
        current: Some(Box::new(|| {
            kind_of(&STAGE[N].output_device.load(SeqCst).to_string())
        })),
        ..request(2_000.0, lost, changed)
    };
    let opened = monitoring.open::<Mouth<N>>(asked);
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Heard { .. })),
        "{opened:?}"
    );
    Voice { gone, told }
}

fn put_headphones_on<const N: usize>() -> Studio<N> {
    STAGE[N].one_unit.store(true, SeqCst);
    put_on::<N>(WIRED);
    let studio = Studio::open();
    studio.mount().expect("the song is mounted");
    studio
}

fn hear_oneself<const N: usize>() -> (Studio<N>, Voice) {
    let studio = put_headphones_on();
    let voice = ask_for_the_voice::<N>(&studio.native.monitoring());
    wait_for_sound::<N>();
    outputs::<N>(1, 0);
    (studio, voice)
}

fn outputs<const N: usize>(opened: usize, rested: usize) {
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(
        (openings::<N>(), rests::<N>()),
        (opened, rested),
        "the openings and the rests of the output"
    );
}

fn wait_for_rest<const N: usize>(count: usize) {
    wait_for("the rest of the output", || {
        (rests::<N>() == count).then_some(())
    });
}

fn press_play<const N: usize>(studio: &Studio<N>) {
    let pressed = studio.press_play(OUTPUT_LAG as f64, 0.0);
    pressed.expect("the song plays");
}

fn wait_for_the_song<const N: usize>(studio: &Studio<N>) {
    wait_for("the playing song", || {
        let acks = studio.events(PlayerEventKind::Ack);
        acks.last().is_some_and(|ack| ack[2] > 0.0).then_some(())
    });
}

fn blink<const N: usize>(studio: &Studio<N>) {
    for front in BLINKS {
        studio.native.monitoring().cover_app(true);
        thread::sleep(COVERED);
        studio.native.monitoring().cover_app(false);
        thread::sleep(front);
    }
}

pub(crate) fn cover_until<const N: usize, T>(
    studio: &Studio<N>,
    ends: impl Fn() -> Option<T>,
) -> T {
    let voice = ask_for_the_voice::<N>(&studio.native.monitoring());
    wait_for_sound::<N>();
    let before = (openings::<N>(), rests::<N>(), mouths::<N>());
    let ended = wait_in_song(&STAGE[N], LONGEST, "the end under a cover", || {
        blink(studio);
        studio.native.monitoring().cover_app(true);
        thread::sleep(SOME_ROUTE_READS);
        studio.native.monitoring().cover_app(false);
        ends()
    });
    thread::sleep(SOME_ROUTE_READS);
    let after = (openings::<N>(), rests::<N>(), mouths::<N>());
    assert_eq!(after, before, "a cover touched the output or the voice");
    voice.is_kept();
    voice.tells(&[]);
    ended
}

#[test]
fn lets_the_output_rest_under_a_cover_and_opens_it_once_after() {
    let (studio, voice) = hear_oneself::<175>();
    studio.native.monitoring().cover_app(true);
    wait_for_rest::<175>(1);
    wait_for("the closed voice", || {
        (mouths::<175>() == (1, 1)).then_some(())
    });
    blink(&studio);
    studio.native.monitoring().cover_app(true);
    outputs::<175>(1, 1);
    voice.tells(&[]);
    studio.native.monitoring().cover_app(false);
    wait_for_sound::<175>();
    outputs::<175>(2, 1);
    assert_eq!(mouths::<175>(), (2, 1));
    voice.is_kept();
    voice.tells(&[]);
}

#[test]
fn plays_at_once_after_a_short_cover_with_one_opening() {
    let (studio, voice) = hear_oneself::<176>();
    studio.native.monitoring().cover_app(true);
    wait_for_rest::<176>(1);
    studio.native.monitoring().cover_app(false);
    press_play(&studio);
    wait_for_sound::<176>();
    outputs::<176>(2, 1);
    assert!(hears::<176>(), "the song opened without the microphone");
    voice.is_kept();
}

#[test]
fn keeps_the_voice_in_a_playing_song_and_follows_the_player_of_the_system() {
    let (studio, voice) = hear_oneself::<177>();
    press_play(&studio);
    wait_for_the_song(&studio);
    studio.native.monitoring().cover_app(true);
    outputs::<177>(1, 0);
    wait_for_sound::<177>();
    let remote = studio.native.remote();
    remote.pause().expect("the pause is sent");
    wait_for_rest::<177>(1);
    outputs::<177>(1, 1);
    remote.play().expect("the play is sent");
    wait_for_sound::<177>();
    studio.native.monitoring().cover_app(false);
    outputs::<177>(2, 1);
    assert_eq!(mouths::<177>(), (2, 1));
    voice.is_kept();
    voice.tells(&[]);
}

#[test]
fn comes_back_with_a_play_that_meets_the_voice_as_it_goes() {
    let (studio, voice) = hear_oneself::<190>();
    let remote = studio.native.remote();
    for after in (0..48).step_by(4) {
        studio.native.monitoring().cover_app(true);
        thread::sleep(Duration::from_millis(after));
        remote.play().expect("the play is sent");
        thread::sleep(COVERED);
        wait_for_sound::<190>();
        studio.native.monitoring().cover_app(false);
        thread::sleep(LONGER_THAN_A_BLINK);
        remote.pause().expect("the pause is sent");
    }
    voice.is_kept();
}

fn wait_for_the_opening<const N: usize>(count: usize) {
    wait_for("the opening of the output", || {
        (openings::<N>() == count).then_some(())
    });
}

#[test]
fn closes_no_output_that_a_play_is_opening() {
    let (studio, voice) = hear_oneself::<178>();
    studio.native.monitoring().cover_app(true);
    wait_for_rest::<178>(1);
    STAGE[178].opening_held.store(true, SeqCst);
    studio.native.monitoring().cover_app(false);
    press_play(&studio);
    wait_for_the_opening::<178>(2);
    studio.native.monitoring().cover_app(true);
    thread::sleep(COVERED);
    STAGE[178].opening_held.store(false, SeqCst);
    wait_for_sound::<178>();
    outputs::<178>(2, 1);
    voice.is_kept();
}

#[test]
fn closes_no_output_that_a_voice_just_asked_for_is_opening() {
    let studio = put_headphones_on::<179>();
    STAGE[179].opening_held.store(true, SeqCst);
    let monitoring = studio.native.monitoring();
    thread::scope(|scope| {
        let opening = scope.spawn(|| ask_for_the_voice::<179>(&monitoring));
        wait_for_the_opening::<179>(1);
        monitoring.cover_app(true);
        thread::sleep(COVERED);
        monitoring.cover_app(false);
        STAGE[179].opening_held.store(false, SeqCst);
        wait_for_sound::<179>();
        outputs::<179>(1, 0);
        opening.join().expect("the voice opens").is_kept();
    });
}

#[test]
fn opens_a_voice_asked_for_under_a_cover_after_it() {
    let studio = put_headphones_on::<186>();
    let monitoring = studio.native.monitoring();
    monitoring.cover_app(true);
    thread::scope(|scope| {
        let opening = scope.spawn(|| ask_for_the_voice::<186>(&monitoring));
        thread::sleep(LONGER_THAN_PATIENCE);
        outputs::<186>(0, 0);
        monitoring.cover_app(false);
        wait_for_sound::<186>();
        outputs::<186>(1, 0);
        opening.join().expect("the voice opens").is_kept();
    });
}

#[test]
fn plays_without_the_microphone_once_the_headphones_are_pulled_under_a_cover() {
    let (studio, voice) = hear_oneself::<180>();
    studio.native.monitoring().cover_app(true);
    wait_for_rest::<180>(1);
    put_on::<180>(SPEAKER);
    outputs::<180>(1, 1);
    voice.tells(&[Refusal::Output(OutputKind::Speaker)]);
    studio.native.monitoring().cover_app(false);
    outputs::<180>(1, 1);
    press_play(&studio);
    wait_for_the_opening::<180>(2);
    outputs::<180>(2, 1);
    assert!(!hears::<180>(), "the speaker opened with the microphone");
    assert_eq!(mouths::<180>(), (1, 1));
    let paused = studio.native.remote().pause();
    paused.expect("the pause is sent");
    wait_for_rest::<180>(2);
    put_on::<180>(WIRED);
    wait_for_sound::<180>();
    outputs::<180>(3, 2);
    voice.is_kept();
    voice.tells(&[]);
}

#[test]
fn takes_a_leave_and_a_return_in_any_order_and_twice() {
    let (studio, voice) = hear_oneself::<181>();
    let monitoring = studio.native.monitoring();
    monitoring.cover_app(true);
    monitoring.leave_app(true);
    monitoring.leave_app(true);
    wait_for_rest::<181>(1);
    outputs::<181>(1, 1);
    voice.tells(&[Refusal::Left]);
    monitoring.leave_app(false);
    blink(&studio);
    monitoring.cover_app(true);
    outputs::<181>(1, 1);
    monitoring.leave_app(false);
    monitoring.cover_app(false);
    wait_for_sound::<181>();
    outputs::<181>(2, 1);
    monitoring.leave_app(true);
    monitoring.cover_app(true);
    wait_for_rest::<181>(2);
    outputs::<181>(2, 2);
    voice.tells(&[Refusal::Left]);
    monitoring.cover_app(false);
    outputs::<181>(2, 2);
    monitoring.leave_app(false);
    thread::sleep(COVERED);
    press_play(&studio);
    wait_for_sound::<181>();
    outputs::<181>(3, 2);
    voice.is_kept();
    voice.tells(&[]);
}

#[test]
fn leaves_and_comes_back_in_a_playing_song_with_no_opening() {
    let (studio, voice) = hear_oneself::<182>();
    let monitoring = studio.native.monitoring();
    press_play(&studio);
    wait_for_the_song(&studio);
    monitoring.cover_app(true);
    monitoring.leave_app(true);
    wait_for("the closed voice", || {
        (mouths::<182>() == (1, 1)).then_some(())
    });
    outputs::<182>(1, 0);
    monitoring.leave_app(false);
    thread::sleep(COVERED);
    monitoring.cover_app(false);
    wait_for_sound::<182>();
    outputs::<182>(1, 0);
    voice.is_kept();
}

#[test]
fn takes_the_microphone_for_a_song_begun_in_the_background_only_in_front() {
    let (studio, voice) = hear_oneself::<189>();
    let monitoring = studio.native.monitoring();
    monitoring.cover_app(true);
    monitoring.leave_app(true);
    wait_for_rest::<189>(1);
    let played = studio.native.remote().play();
    played.expect("the play is sent");
    outputs::<189>(2, 1);
    monitoring.leave_app(false);
    outputs::<189>(2, 1);
    assert!(!hears::<189>(), "a covered app took the microphone");
    monitoring.cover_app(false);
    wait_for_sound::<189>();
    outputs::<189>(3, 2);
    voice.is_kept();
}

#[test]
fn records_after_a_prompt_that_covered_the_app_with_one_opening() {
    let (studio, voice) = hear_oneself::<188>();
    studio.native.monitoring().cover_app(true);
    wait_for_rest::<188>(1);
    let latency_frames = studio.listen().expect("the input opens").latency_frames;
    studio.native.monitoring().cover_app(false);
    let shelf = studio.record(latency_frames).expect("a take starts");
    shelf.wait_for_frames(TAKEN);
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    assert_eq!(shelf.report(), TakeReport::default());
    outputs::<188>(2, 1);
    voice.is_kept();
}

#[test]
fn touches_no_take_under_a_cover() {
    let studio = Studio::<183>::open();
    let latency_frames = studio.listen().expect("the input opens").latency_frames;
    let shelf = studio.record(latency_frames).expect("a take starts");
    cover_until(&studio, || (shelf.frames() > TAKEN).then_some(()));
    assert!(!shelf.is_finished(), "the take ended early");
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    assert_eq!(shelf.report(), TakeReport::default());
}

#[test]
fn keeps_a_voice_whose_microphone_failed_as_the_output_went_to_rest() {
    let (studio, voice) = hear_oneself::<187>();
    for round in 1..=3 {
        studio.native.monitoring().cover_app(true);
        if let Some(failure) = held(&STAGE[187].fast_failure).as_ref() {
            failure.report(UNPLUGGED);
        }
        wait_for("a rest under the cover", || {
            (rests::<187>() >= round).then_some(())
        });
        thread::sleep(SOME_ROUTE_READS);
        studio.native.monitoring().cover_app(false);
        let from = STAGE[187].played_frames();
        thread::sleep(SHORTER_THAN_PATIENCE);
        let sounding = STAGE[187].played_since(from);
        assert!(
            sounding.iter().any(|sample| *sample != 0.0),
            "the voice did not come back in round {round}"
        );
    }
    voice.is_kept();
}
