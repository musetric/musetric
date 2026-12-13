use std::{
    sync::{Arc, atomic::Ordering::SeqCst},
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::{join::FADE, player::PlayerEventKind};
use musetric_native_engine::{
    capture::Losses,
    input::{InputRequest, OpenedInput, Phone},
    take::Cut,
};

use crate::fake::{
    BURST, CODE, MARGIN, MICROPHONE, OUTPUT_LAG, Plug, STAGE, Shelf, Studio, UNPLUGGED, frame_at,
    held, wait_for,
};

fn first_heard<const N: usize>(studio: &Studio<N>) -> f64 {
    let lines = studio.events(PlayerEventKind::Playhead);
    let line = lines
        .iter()
        .rev()
        .find(|line| line[6] > 0.0)
        .expect("the song rolls");
    let clock = held(&studio.page.clock).expect("the speaker tells its place");
    let first_sound = frame_at(clock.nanos) - clock.frame;
    let silent = first_sound - OUTPUT_LAG as f64;
    let bursts = (silent / BURST as f64).round();
    assert!(
        bursts >= 1.0 && (silent - bursts * BURST as f64).abs() < 0.5,
        "the speaker played {silent} frames before the engine's first, not whole silent bursts"
    );
    first_sound + line[4] - line[2]
}

fn expect_in_place<const N: usize>(studio: &Studio<N>, shelf: &Shelf) {
    let song = first_heard(studio);
    let faded = u32::try_from(FADE).expect("a fade is short");
    for chunk in held(&shelf.chunks).iter() {
        let unfaded = faded.saturating_sub(chunk.offset);
        let Some(sample) = chunk.samples.get(unfaded as usize) else {
            continue;
        };
        let laid = f64::from(chunk.start_frame) + f64::from(chunk.offset + unfaded);
        let heard = song + laid;
        let captured = f64::from(*sample) / f64::from(CODE);
        assert!(
            (captured - heard).abs() < 10.0,
            "sung at {heard}, laid from {captured}"
        );
    }
}

#[test]
fn lays_a_take_by_the_positions_of_both_streams() {
    let studio = Studio::<0>::open();
    let opened = studio.listen().expect("the microphone opens");
    assert_eq!(opened.granted.device_id, "7");
    let expected = (OUTPUT_LAG + MARGIN) as f64;
    assert!(
        (opened.latency_frames - expected).abs() < 1.0,
        "the round trip is {} frames",
        opened.latency_frames
    );
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(6_000);
    expect_in_place(&studio, &shelf);
    let counts = studio.native.microphone().counts().expect("it counts");
    assert_eq!(counts.losses, Losses::default());
    assert!(held(&studio.page.failures).is_empty());
}

#[test]
fn goes_on_with_a_microphone_that_numbers_its_frames_anew() {
    let studio = Studio::<31>::open();
    let opened = studio.listen().expect("the microphone opens");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(2_000);
    STAGE[31].turn();
    let lost = studio.lost.recv_timeout(Duration::from_millis(3_500));
    assert!(lost.is_err(), "{lost:?}");
    expect_in_place(&studio, &shelf);
}

#[test]
fn keeps_the_sound_of_a_lost_microphone_to_its_last_frames() {
    let studio = Studio::<1>::open();
    let opened = studio.listen().expect("the microphone opens");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(1_000);
    STAGE[1].standing.store(true, SeqCst);
    let last = STAGE[1].unplug();
    held(&STAGE[1].failure)
        .as_ref()
        .expect("the microphone is open")
        .report(UNPLUGGED);
    thread::sleep(Duration::from_millis(300));
    STAGE[1].standing.store(false, SeqCst);
    let reason = studio.loss();
    assert_eq!(reason, format!("the microphone is gone with {UNPLUGGED}"));
    assert_eq!(
        STAGE[1].log(),
        [
            "microphone opened",
            "reader freed",
            "microphone closed",
            "told"
        ]
    );
    assert_eq!(shelf.report().cut, Some(Cut::Microphone(reason)));
    let kept = shelf.last_captured();
    assert!(
        (last as f64 - kept).abs() < 10.0,
        "sung to {last}, kept to {kept}"
    );
    let again = studio.record(opened.latency_frames).map(|_| ());
    assert_eq!(again, Err("no microphone is open".to_owned()));
}

#[test]
fn ends_a_take_at_once_when_the_system_takes_the_microphone() {
    let studio = Studio::<55>::open();
    studio.native.microphone().lose("nothing is open");
    let opened = studio.listen().expect("the microphone opens");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(1_000);
    let sung = STAGE[55].unplug();
    let asked = Instant::now();
    studio.native.microphone().lose("the Mac goes to sleep");
    let lost = studio.lost.recv_timeout(Duration::from_secs(2));
    assert_eq!(lost.as_deref(), Ok("the Mac goes to sleep"));
    assert!(asked.elapsed() < Duration::from_millis(1_500));
    assert_eq!(
        shelf.report().cut,
        Some(Cut::Microphone("the Mac goes to sleep".to_owned()))
    );
    let kept = shelf.last_captured();
    assert!(
        (sung as f64 - kept).abs() < 10.0,
        "sung to {sung}, kept to {kept}"
    );
    let again = studio.record(opened.latency_frames).map(|_| ());
    assert_eq!(again, Err("no microphone is open".to_owned()));
}

#[test]
fn tells_of_a_microphone_that_stands_still() {
    let studio = Studio::<2>::open();
    studio.listen().expect("the microphone opens");
    STAGE[2].unplug();
    let reason = studio.loss();
    assert_eq!(reason, "ear gave no sound for 3 s");
}

#[test]
fn tells_at_once_of_a_position_that_stands_under_a_sound() {
    let studio = Studio::<26>::open();
    studio.listen().expect("the microphone opens");
    STAGE[26].unplaced.store(true, SeqCst);
    let lost = studio.lost.recv_timeout(Duration::from_millis(4_500));
    assert_eq!(lost.as_deref(), Ok("ear gave no sound for 3 s"));
}

#[test]
fn refuses_a_microphone_that_does_not_open() {
    let studio = Studio::<3>::open();
    STAGE[3].refused.store(true, SeqCst);
    assert_eq!(studio.listen(), Err("the microphone is taken".to_owned()));
    assert_eq!(
        studio.record(0.0).map(|_| ()),
        Err("no microphone is open".to_owned()),
        "nothing records without a microphone"
    );
    STAGE[3].refused.store(false, SeqCst);
    studio.listen().expect("the next try opens it");
}

fn expect_given_up<const N: usize>() {
    let studio = Studio::<N>::open();
    let asked = Instant::now();
    assert_eq!(studio.listen(), Err("ear gave no sound for 3 s".to_owned()));
    assert!(asked.elapsed() < Duration::from_secs(5));
    assert_eq!(
        STAGE[N].log(),
        ["microphone opened", "reader freed", "microphone closed"]
    );
}

#[test]
fn gives_up_on_a_microphone_without_a_position() {
    STAGE[4].unplaced.store(true, SeqCst);
    expect_given_up::<4>();
}

#[test]
fn gives_up_on_a_microphone_without_a_sound() {
    STAGE[11].deaf.store(true, SeqCst);
    expect_given_up::<11>();
}

#[test]
fn refuses_a_take_beside_an_output_without_a_position() {
    STAGE[5].silent_output.store(true, SeqCst);
    let studio = Studio::<5>::open();
    assert_eq!(
        studio.listen(),
        Err("the output gives no position, and a take would have no place in the song".to_owned())
    );
    assert!(!STAGE[5].log().contains(&"microphone opened"));
}

#[test]
fn closes_at_once_while_it_opens() {
    let studio = Studio::<6>::open();
    STAGE[6].unplaced.store(true, SeqCst);
    let microphone = studio.native.microphone();
    let opened_by = Arc::clone(&microphone);
    let request = studio.request();
    let opening = thread::spawn(move || opened_by.open::<Plug<6>>(request));
    wait_for("the microphone", || {
        STAGE[6].log().contains(&"microphone opened").then_some(())
    });
    let asked = Instant::now();
    microphone.close(MICROPHONE).expect("it closes");
    assert!(asked.elapsed() < Duration::from_secs(1));
    assert_eq!(
        opening.join().expect("the opening ends"),
        Err("the microphone was closed while it opened".to_owned())
    );
    assert_eq!(STAGE[6].log().last(), Some(&"microphone closed"));
    assert!(studio.lost.try_recv().is_err(), "a closed one is not lost");
}

#[test]
fn closes_one_microphone_before_it_opens_the_next() {
    let studio = Studio::<7>::open();
    studio.listen().expect("the first opens");
    studio.listen().expect("the second opens");
    assert_eq!(
        STAGE[7].log(),
        [
            "microphone opened",
            "reader freed",
            "microphone closed",
            "microphone opened"
        ]
    );
}

#[test]
fn closes_only_the_microphone_of_the_number_it_is_given() {
    let studio = Studio::<52>::open();
    let microphone = studio.native.microphone();
    studio.listen().expect("the first opens");
    microphone
        .open::<Plug<52>>(InputRequest {
            number: MICROPHONE + 1,
            ..studio.request()
        })
        .expect("the second opens");
    microphone.close(MICROPHONE).expect("it closes");
    assert!(microphone.is_open(), "the second is still heard");
    microphone.close(MICROPHONE + 1).expect("it closes");
    assert!(!microphone.is_open());
    assert_eq!(
        STAGE[52].log(),
        [
            "microphone opened",
            "reader freed",
            "microphone closed",
            "microphone opened",
            "reader freed",
            "microphone closed"
        ]
    );
}

#[test]
fn opens_the_next_microphone_once_the_one_closed_is_back() {
    let studio = Studio::<29>::open();
    studio.listen().expect("the first opens");
    STAGE[29].standing.store(true, SeqCst);
    let microphone = studio.native.microphone();
    let closed_by = Arc::clone(&microphone);
    let closing = thread::spawn(move || closed_by.close(MICROPHONE));
    thread::sleep(Duration::from_millis(100));
    let opened_by = Arc::clone(&microphone);
    let request = studio.request();
    let opening = thread::spawn(move || opened_by.open::<Plug<29>>(request));
    thread::sleep(Duration::from_millis(100));
    STAGE[29].standing.store(false, SeqCst);
    closing
        .join()
        .expect("the closing ends")
        .expect("it closes");
    opening
        .join()
        .expect("the opening ends")
        .expect("the next opens");
    let devices: Vec<_> = STAGE[29]
        .log()
        .into_iter()
        .filter(|step| step.starts_with("microphone"))
        .collect();
    assert_eq!(
        devices,
        [
            "microphone opened",
            "microphone closed",
            "microphone opened"
        ]
    );
}

#[test]
fn closes_the_microphone_before_the_speaker() {
    let studio = Studio::<8>::open();
    studio.listen().expect("the microphone opens");
    drop(studio.native);
    assert_eq!(
        STAGE[8].log(),
        [
            "microphone opened",
            "reader freed",
            "microphone closed",
            "speaker closed"
        ]
    );
    assert!(studio.lost.try_recv().is_err(), "a closed one is not lost");
}

fn listen_on_a_phone<const N: usize>(studio: &Studio<N>, built_in: &str) -> OpenedInput {
    let request = InputRequest {
        phone: Some(Phone {
            model: "any phone".to_owned(),
            built_in_ids: vec![built_in.to_owned()],
        }),
        ..studio.request()
    };
    let microphone = studio.native.microphone();
    microphone
        .open::<Plug<N>>(request)
        .expect("the microphone opens")
}

fn raised_by_a_phone<const N: usize>(built_in: &str) -> f64 {
    let studio = Studio::<N>::open();
    let opened = listen_on_a_phone(&studio, built_in);
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(1_000);
    shelf.last_captured() / STAGE[N].captured() as f64
}

#[test]
fn processes_the_microphone_built_into_a_phone() {
    assert!(raised_by_a_phone::<10>("7") > 10.0, "its gain is applied");
}

#[test]
fn leaves_a_headset_of_a_phone_as_it_is() {
    assert!(raised_by_a_phone::<9>("1") <= 1.0, "no gain is applied");
}

#[test]
fn taps_the_newest_input_only_while_the_page_asks() {
    let studio = Studio::<77>::open();
    let _opened = studio.listen().expect("the microphone opens");
    studio.native.tap_input(true).expect("the engine runs");
    let (sung, stamped) = wait_for("a chunk before the margin of the take", || {
        let now = STAGE[77].captured() as f64;
        let newest = studio.newest_tapped_input()?;
        let sung = |sample: f32| f64::from(sample / CODE);
        (now - sung(*newest.samples.last()?) < (MARGIN / 2) as f64)
            .then_some((sung(newest.samples[0]), newest.stamped))
    });
    assert!(
        (sung - stamped).abs() < 10.0,
        "sung at {sung}, stamped with {stamped}"
    );
    studio.native.tap_input(false).expect("the engine runs");
    studio.expect_no_tapped_input();
}

fn difference(take: &[(f64, f32)], preview: &[f32], shift: f64) -> f64 {
    let (mut apart, mut whole) = (0.0, 0.0);
    for (at, sample) in take {
        let place = at + shift;
        let from = usize::try_from(place as i64).expect("the preview began before the take");
        let pair = &preview[from..][..2];
        let drawn = f64::from(pair[0]) + f64::from(pair[1] - pair[0]) * place.fract();
        apart += (f64::from(*sample) - drawn).powi(2);
        whole += f64::from(*sample).powi(2);
    }
    (apart / whole).sqrt()
}

#[test]
fn taps_the_input_of_a_phone_as_its_take_hears_it() {
    let studio = Studio::<98>::open();
    STAGE[98].sung.store(true, SeqCst);
    let opened = listen_on_a_phone(&studio, "7");
    studio.native.tap_input(true).expect("the engine runs");
    let shelf = studio.record(opened.latency_frames).expect("a take starts");
    shelf.wait_for_frames(72_000);
    let (tapped_from, preview) = studio.tapped_input();
    let song = first_heard(&studio) - tapped_from;
    let mut take = Vec::new();
    for chunk in held(&shelf.chunks).iter() {
        let laid = song + f64::from(chunk.start_frame) + f64::from(chunk.offset);
        let samples = chunk.samples.iter().enumerate();
        take.extend(samples.map(|(at, sample)| (laid + at as f64, *sample)));
    }
    let settled = &take[24_000..];
    let loudest = settled.iter().map(|(_, sample)| sample.abs());
    assert!(loudest.fold(0.0, f32::max) > 0.2, "the phone raises it");
    let shifts = (-200..=200).map(|step| f64::from(step) * 0.1);
    let apart = shifts.map(|shift| difference(settled, &preview, shift));
    let least = apart.fold(f64::INFINITY, f64::min);
    assert!(least < 0.02, "{least} of the take is not in its preview");
}
