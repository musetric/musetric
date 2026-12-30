use std::{
    sync::{Arc, atomic::Ordering::SeqCst, mpsc},
    thread,
    time::Duration,
};

use musetric_native_engine::{
    calibration::{Notice, Outcome, Verdict},
    input::InputRequest,
    voice_level::VoiceHeard,
};

use crate::{
    covered::cover_until,
    fake::{
        BUILT_IN_SPEAKER, MARGIN, OUTPUT_LAG, Plug, STAGE, Shelf, Studio, TAKEN_OVER, held,
        move_the_output_by, wait_for, wait_for_the_microphone_to_follow_the_output, wait_in_song,
    },
};

const ROOM: i64 = 432;
const SLOWER: i64 = 8_000;
const BARELY_IN_TIME: i64 = 6_200;
const SOMEWHAT_SLOWER: i64 = 2_300;
const SEARCH_LEAD: f64 = 2_400.0;
const HALF_MILLISECOND: f64 = 24.0;
const SLOW_PAGE: Duration = Duration::from_millis(200);
const CALIBRATION: usize = 480_000;
const MOVE: usize = 144_000;

fn wait_as_page<const N: usize, T>(
    studio: &Studio<N>,
    frames: usize,
    what: &str,
    find: impl Fn() -> Option<T>,
) -> T {
    wait_in_song(&STAGE[N], frames, what, || {
        studio.native.answer(studio.page.asked.load(SeqCst));
        find()
    })
}

fn wait_for_end<const N: usize>(studio: &Studio<N>) -> Notice {
    wait_as_page(studio, CALIBRATION, "the end of the calibration", || {
        let notices = held(&studio.page.notices);
        let end = notices
            .iter()
            .find(|notice| matches!(notice, Notice::Done { .. } | Notice::Failed { .. }));
        end.cloned()
    })
}

fn measure_clear_clicks<const N: usize>(studio: &Studio<N>, click_count: usize) -> f64 {
    let Notice::Done {
        verdicts, outcome, ..
    } = wait_for_end(studio)
    else {
        panic!("the calibration failed");
    };
    assert_eq!(verdicts, vec![Verdict::Clear; click_count]);
    let Outcome::Measured { latency, .. } = outcome else {
        panic!("the clicks were not measured: {outcome:?}");
    };
    latency
}

#[test]
fn measures_how_far_behind_the_song_the_microphone_hears_it() {
    let studio = Studio::<32>::open();
    STAGE[32].echo.store(ROOM, SeqCst);
    let opened = studio.listen().expect("the microphone opens");
    studio.native.set_input_gain(0.0).expect("the engine runs");

    let plan = studio
        .native
        .calibrate(opened.latency_frames - SEARCH_LEAD)
        .expect("the microphone hears");

    let latency = measure_clear_clicks(&studio, plan.click_count);
    let room = latency - opened.latency_frames;
    let rise = room - ROOM as f64;
    assert!((0.0..HALF_MILLISECOND).contains(&rise), "{rise}");
    let heard = held(&studio.page.notices)
        .iter()
        .find_map(|notice| match notice {
            Notice::Heard {
                click_index: 0,
                peak,
                ..
            } => Some(peak.onset_frame - peak.click_frame),
            _ => None,
        });
    let after_the_search = heard.expect("the first click is heard");
    assert!((after_the_search - SEARCH_LEAD - room).abs() < 1.0);
    let loudest = STAGE[32].loudest_since(0);
    assert!((0.5..=1.0).contains(&loudest), "a click of {loudest}");
    let quiet_from = STAGE[32].played_frames();
    thread::sleep(Duration::from_millis(300));
    assert!(STAGE[32].loudest_since(quiet_from) <= 0.0);
    studio
        .native
        .measure(None, true)
        .expect("the fault is sent");
    wait_for("the failure of the engine", || {
        (!held(&studio.page.failures).is_empty()).then_some(())
    });
    thread::sleep(Duration::from_millis(100));
    assert!(matches!(
        held(&studio.page.notices).last(),
        Some(Notice::Done { .. })
    ));
}

#[test]
fn touches_no_calibration_under_a_cover() {
    let studio = Studio::<184>::open();
    STAGE[184].echo.store(ROOM, SeqCst);
    let opened = studio.listen().expect("the microphone opens");
    studio.native.set_input_gain(0.0).expect("the engine runs");
    let plan = studio
        .native
        .calibrate(opened.latency_frames - SEARCH_LEAD)
        .expect("the microphone hears");
    studio.answering(|| {
        cover_until(&studio, || {
            let notices = held(&studio.page.notices);
            matches!(notices.last(), Some(Notice::Done { .. })).then_some(())
        });
    });
    measure_clear_clicks(&studio, plan.click_count);
}

#[test]
fn keeps_a_microphone_without_a_take_beside_an_output_that_became_slower() {
    let studio = Studio::<40>::open();
    STAGE[40].echo.store(ROOM, SeqCst);
    studio.listen().expect("the microphone opens");
    studio.native.set_input_gain(0.0).expect("the engine runs");

    STAGE[40].slower.store(SLOWER, SeqCst);

    let latency_frames = wait_as_page(&studio, MOVE, "the move of the round trip", || {
        studio.moved.try_recv().ok()
    });
    let lost = studio.lost.try_recv();
    assert!(lost.is_err(), "{lost:?}");
    let expected = (OUTPUT_LAG + SLOWER + MARGIN) as f64;
    assert!((latency_frames - expected).abs() < 1.0, "{latency_frames}");
    let plan = studio
        .native
        .calibrate(latency_frames - SEARCH_LEAD)
        .expect("the microphone hears");
    let latency = measure_clear_clicks(&studio, plan.click_count);
    let rise = latency - latency_frames - ROOM as f64;
    assert!((0.0..HALF_MILLISECOND).contains(&rise), "{rise}");
    assert_eq!(
        *held(&studio.page.heard_through),
        Some(latency_frames),
        "the calibration tells the round trip through which it heard"
    );
    let unkept = Arc::new(Shelf::default());
    assert_eq!(
        studio.start(latency_frames.round(), &unkept),
        Err("the microphone hears farther behind the song than when it opened".to_owned()),
        "a take is timed by the round trip of the page"
    );
}

#[test]
fn gives_a_microphone_its_margin_again_beside_an_output_that_opened_again() {
    let studio = Studio::<17>::open();
    STAGE[17].echo.store(ROOM, SeqCst);
    studio.listen().expect("the microphone opens");
    studio.native.set_input_gain(0.0).expect("the engine runs");

    STAGE[17].slower.store(BARELY_IN_TIME, SeqCst);
    move_the_output_by::<17>(TAKEN_OVER, BUILT_IN_SPEAKER);

    let latency_frames = wait_as_page(&studio, MOVE, "the move of the round trip", || {
        studio.moved.try_recv().ok()
    });
    let expected = (OUTPUT_LAG + BARELY_IN_TIME + MARGIN) as f64;
    assert!((latency_frames - expected).abs() < 1.0, "{latency_frames}");
    let plan = studio
        .native
        .calibrate(latency_frames - SEARCH_LEAD)
        .expect("the microphone hears");
    let latency = measure_clear_clicks(&studio, plan.click_count);
    let rise = latency - latency_frames - ROOM as f64;
    assert!((0.0..HALF_MILLISECOND).contains(&rise), "{rise}");
}

#[test]
fn keeps_the_round_trip_of_a_microphone_whose_margin_an_output_that_opened_again_leaves() {
    let studio = Studio::<21>::open();
    let opened = studio.listen().expect("the microphone opens");

    STAGE[21].slower.store(SOMEWHAT_SLOWER, SeqCst);
    move_the_output_by::<21>(TAKEN_OVER, BUILT_IN_SPEAKER);
    wait_for_the_microphone_to_follow_the_output(&studio);

    assert!(studio.moved.try_recv().is_err(), "the round trip moved");
    let shelf = Arc::new(Shelf::default());
    assert_eq!(studio.start(opened.latency_frames.round(), &shelf), Ok(()));
}

#[test]
fn answers_with_a_round_trip_that_moved_while_the_microphone_opened() {
    let studio = Studio::<42>::open();
    STAGE[42].deaf.store(true, SeqCst);
    let microphone = studio.native.microphone();
    let request = studio.request();
    let opening = thread::spawn(move || microphone.open::<Plug<42>>(request));
    wait_for("the microphone", || {
        STAGE[42].log().contains(&"microphone opened").then_some(())
    });

    STAGE[42].slower.store(SLOWER, SeqCst);
    thread::sleep(Duration::from_millis(1_000));
    STAGE[42].deaf.store(false, SeqCst);

    let opened = opening.join().expect("the opening ends");
    let latency_frames = opened.expect("the microphone opens").latency_frames;
    let expected = (OUTPUT_LAG + SLOWER + MARGIN) as f64;
    assert!((latency_frames - expected).abs() < 1.0, "{latency_frames}");
    assert!(
        studio.moved.try_recv().is_err(),
        "the answer tells the move"
    );
    let unkept = Arc::new(Shelf::default());
    assert_eq!(studio.start(latency_frames.round(), &unkept), Ok(()));
}

#[test]
fn fails_a_calibration_whose_round_trip_moved() {
    let studio = Studio::<41>::open();
    STAGE[41].echo.store(ROOM, SeqCst);
    let page = Arc::clone(&studio.page);
    let (telling, told) = mpsc::channel();
    let request = InputRequest {
        moved: Box::new(move |_| {
            thread::sleep(SLOW_PAGE);
            let notices = held(&page.notices);
            let failed = notices
                .iter()
                .any(|notice| matches!(notice, Notice::Failed { .. }));
            telling.send(failed).ok();
        }),
        ..studio.request()
    };
    let microphone = studio.native.microphone();
    let opened = microphone
        .open::<Plug<41>>(request)
        .expect("the microphone opens");
    studio.native.set_input_gain(0.0).expect("the engine runs");
    studio
        .native
        .calibrate(opened.latency_frames - SEARCH_LEAD)
        .expect("the microphone hears");
    wait_as_page(&studio, CALIBRATION, "the third click", || {
        let notices = held(&studio.page.notices);
        let heard = notices
            .iter()
            .any(|notice| matches!(notice, Notice::Heard { click_index: 2, .. }));
        heard.then_some(())
    });

    STAGE[41].slower.store(SLOWER, SeqCst);

    let failed = wait_as_page(&studio, MOVE, "the move of the round trip", || {
        told.try_recv().ok()
    });
    assert!(!failed, "the page hears of the failure before the move");
    let reason = "the microphone hears farther behind the song than when the calibration began";
    assert_eq!(wait_for_end(&studio), Notice::Failed { reason });
}

#[test]
fn fails_a_calibration_whose_engine_failed() {
    let studio = Studio::<36>::open();
    studio.listen().expect("the microphone opens");
    studio.native.calibrate(0.0).expect("the microphone hears");
    wait_for("the first notice", || {
        (!held(&studio.page.notices).is_empty()).then_some(())
    });

    studio
        .native
        .measure(None, true)
        .expect("the fault is sent");

    let reason = "the native engine's audio thread failed";
    assert_eq!(wait_for_end(&studio), Notice::Failed { reason });
}

#[test]
fn plays_no_click_after_a_calibration_is_stopped() {
    let studio = Studio::<33>::open();
    STAGE[33].echo.store(ROOM, SeqCst);
    studio.listen().expect("the microphone opens");
    studio.native.calibrate(0.0).expect("the microphone hears");
    wait_for("the first click", || {
        (STAGE[33].loudest_since(0) > 0.0).then_some(())
    });

    studio.native.stop_calibration().expect("the engine runs");

    thread::sleep(Duration::from_millis(100));
    let told = held(&studio.page.notices).len();
    let quiet_from = STAGE[33].played_frames();
    thread::sleep(Duration::from_millis(1200));
    assert!(STAGE[33].loudest_since(quiet_from) <= 0.0);
    assert_eq!(held(&studio.page.notices).len(), told);
}

#[test]
fn measures_the_voice_level_on_the_microphone_of_a_take_without_monitoring() {
    let studio = Studio::<114>::open();
    studio
        .native
        .start_voice_level()
        .expect_err("no microphone is open");
    studio.listen().expect("the microphone opens");
    studio
        .native
        .start_voice_level()
        .expect("the measure begins");
    let room = STAGE[114].captured();
    wait_for("the room", || {
        (STAGE[114].captured() >= room + 24_000).then_some(())
    });
    studio
        .native
        .sing_voice_level()
        .expect("the singing begins");
    let singing = STAGE[114].captured();
    wait_for("the singing", || {
        (STAGE[114].captured() >= singing + 48_000).then_some(())
    });
    let heard = studio
        .native
        .finish_voice_level()
        .expect("the engine runs")
        .wait(&1_usize)
        .expect("the voice is measured");
    assert!(heard.singing_seconds >= 0.9, "{heard:?}");
    assert!(heard.floor_db.is_finite(), "{heard:?}");
    let unasked = studio
        .native
        .finish_voice_level()
        .expect("the engine runs")
        .wait(&1_usize)
        .expect_err("the measure ended");
    assert!(unasked.contains("not being measured"), "{unasked}");
}

fn uneven_clicks() -> (Vec<i32>, Vec<u8>) {
    let beats = (0..2_000)
        .map(|beat| beat * 2_400 + beat * 7_919 % 1_700)
        .collect();
    let downbeats = (0..2_000).map(|beat| u8::from(beat % 4 == 0)).collect();
    (beats, downbeats)
}

fn measure_the_voice<const N: usize>(studio: &Studio<N>) -> VoiceHeard {
    studio
        .native
        .start_voice_level()
        .expect("the measure begins");
    let room = STAGE[N].captured();
    wait_for("the room", || {
        (STAGE[N].captured() >= room + 72_000).then_some(())
    });
    STAGE[N].singer.store(true, SeqCst);
    studio
        .native
        .sing_voice_level()
        .expect("the singing begins");
    let singing = STAGE[N].captured();
    wait_for("the singing", || {
        (STAGE[N].captured() >= singing + 96_000).then_some(())
    });
    let heard = studio
        .native
        .finish_voice_level()
        .expect("the engine runs")
        .wait(&1_usize)
        .expect("the voice is measured");
    STAGE[N].singer.store(false, SeqCst);
    heard
}

fn sung_on_the_speaker<const N: usize>() -> (VoiceHeard, VoiceHeard, f32) {
    let studio = Studio::<N>::open();
    move_the_output_by::<N>(TAKEN_OVER, BUILT_IN_SPEAKER);
    STAGE[N].echo.store(ROOM, SeqCst);
    STAGE[N].coupling.store(1.0_f32.to_bits(), SeqCst);
    let opened = studio.listen_on_a_phone("7");
    studio.play(opened.latency_frames).expect("the song plays");
    studio.answering(|| {
        let alone = measure_the_voice(&studio);
        let clicked = STAGE[N].played_frames();
        let clicks = studio.native.set_metronome(uneven_clicks(), true, 0.1);
        clicks.expect("the clicks sound");
        let taken = measure_the_voice(&studio);
        (alone, taken, STAGE[N].loudest_since(clicked))
    })
}

fn loudness(heard: &VoiceHeard) -> f64 {
    heard.loudness_db.expect("the voice is sung")
}

#[test]
fn measures_the_voice_on_the_speaker_as_if_the_song_were_silent() {
    let (alone, taken, loudest_click) = sung_on_the_speaker::<121>();
    let clicks_db = 20.0 * libm::log10(f64::from(loudest_click));
    assert!(
        clicks_db - loudness(&alone) > 3.0,
        "the clicks reach the microphone above the voice: {clicks_db} dB, {alone:?}"
    );
    assert!(
        (loudness(&taken) - loudness(&alone)).abs() < 0.5,
        "the song is taken out: {alone:?} {taken:?}"
    );
}
