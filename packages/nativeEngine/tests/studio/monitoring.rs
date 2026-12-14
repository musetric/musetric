use std::{
    num::NonZeroI32,
    sync::{Arc, atomic::Ordering::SeqCst, mpsc},
    thread,
    time::Duration,
};

use musetric_dsp::player::PlayerCommandKind;
use musetric_native_engine::{
    capture::{Read, Reader, Run},
    input::GrantedInput,
    monitoring::{
        FastInput, InputFigures, InputMode, MonitoringRequest, OpenedMonitoring, OutputKind,
        Refusal,
    },
    output::Failure,
};

use crate::fake::{
    OUTPUT_LAG, Rounds, STAGE, Shelf, Stage, Studio, UNPLUGGED, held, wait_for, wait_in_song,
};

const FAST_BURST: i64 = 96;
const FAST_LATENCY: f64 = 192.0;
const NUMBER: f64 = FAST_LATENCY + FAST_BURST as f64 + OUTPUT_LAG as f64;
const TIMED_BURST: i64 = 480;
const TIMED_LATENCY: f64 = 960.0;
const TIMED_NUMBER: f64 = TIMED_LATENCY + TIMED_BURST as f64 + OUTPUT_LAG as f64;
const HEADPHONES: &str = "3";
const SPEAKER: &str = "4";
const INTERFACE: &str = "8";
const LOOP: i64 = 480;
const EARBUDS: f32 = 0.003_16;
const LOUD_ROOM: f32 = 0.001_41;
const DEFAULT_LEVEL: f32 = 8.0;
const PHONE_LEVEL: f32 = 28.0;
const LONGER_THAN_A_PAUSE: Duration = Duration::from_secs(4);
const PROBES_FRAMES: usize = 960_000;
const SETTLING_FRAMES: usize = 4_800;

const STALLED_FRAMES: i64 = 3_120;

struct Lips<const N: usize> {
    next: i64,
    mouth: i64,
}

impl<const N: usize> Reader for Lips<N> {
    fn read(&mut self, samples: &mut [f32]) -> Read {
        self.next += STAGE[N].skipped.swap(0, SeqCst);
        let from = self.next;
        let held = STAGE[N].held_mouth.load(SeqCst) == self.mouth;
        let frames = if held { 0 } else { STAGE[N].captured() - from };
        let count = samples
            .iter_mut()
            .zip(0..frames)
            .map(|(sample, offset)| *sample = STAGE[N].sound(from + offset))
            .count();
        self.next += count as i64;
        Read {
            run: Run::first(48_000),
            frame: from,
            count,
        }
    }
}

impl<const N: usize> Drop for Lips<N> {
    fn drop(&mut self) {
        STAGE[N].note("lips freed");
    }
}

struct Mouth<const N: usize> {
    granted: GrantedInput,
    behind: bool,
    mode: InputMode,
    number: i64,
}

impl<const N: usize> FastInput for Mouth<N> {
    type Reader = Lips<N>;

    fn figures(_: Option<&str>) -> Result<Option<InputFigures>, Refusal> {
        held(&STAGE[N].figures).clone().transpose()
    }

    fn open(
        device_id: Option<&str>,
        mode: InputMode,
        failure: Failure,
    ) -> Result<(Self, Lips<N>), String> {
        if STAGE[N].fast_refused.load(SeqCst) {
            return Err("the fast microphone is taken".to_owned());
        }
        STAGE[N].note(match mode {
            InputMode::LowLatency => "mouth opened",
            InputMode::Timed => "timed mouth opened",
        });
        *held(&STAGE[N].fast_failure) = Some(failure);
        let behind = STAGE[N].behind_opens.fetch_sub(1, SeqCst) > 0;
        let (path, burst) = match mode {
            InputMode::LowLatency => ("mouth", FAST_BURST),
            InputMode::Timed => ("timed mouth", TIMED_BURST),
        };
        let number = STAGE[N].mouths.fetch_add(1, SeqCst) + 1;
        let mouth = Self {
            number,
            granted: GrantedInput {
                path: path.to_owned(),
                device_id: device_id.unwrap_or("default").to_owned(),
                sample_rate: 48_000,
                burst_frames: burst as i32,
                capacity_frames: 3_072,
            },
            behind,
            mode,
        };
        let lips = Lips {
            next: STAGE[N].captured(),
            mouth: number,
        };
        Ok((mouth, lips))
    }

    fn describe_failure(code: NonZeroI32) -> String {
        format!("the fast microphone is gone with {code}")
    }

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    fn behind_frames(&self) -> i64 {
        assert!(
            !STAGE[N].fast_panics.load(SeqCst),
            "the fast microphone broke"
        );
        if self.behind {
            return 3_072;
        }
        if STAGE[N].held_mouth.load(SeqCst) == self.number {
            return STALLED_FRAMES;
        }
        STAGE[N].fast_behind.load(SeqCst)
    }

    fn latency_frames(&self) -> Option<f64> {
        if STAGE[N].untimed.load(SeqCst) {
            return None;
        }
        match self.mode {
            InputMode::LowLatency => (!STAGE[N].fast_untimed.load(SeqCst)).then_some(FAST_LATENCY),
            InputMode::Timed => Some(TIMED_LATENCY),
        }
    }
}

impl<const N: usize> Drop for Mouth<N> {
    fn drop(&mut self) {
        STAGE[N].note("mouth closed");
    }
}

fn kind_of(device_id: &str) -> Option<OutputKind> {
    match device_id {
        HEADPHONES => Some(OutputKind::UsbHeadset),
        INTERFACE => Some(OutputKind::Usb),
        SPEAKER => Some(OutputKind::Speaker),
        "5" => Some(OutputKind::Bluetooth),
        "6" => Some(OutputKind::Wired),
        "7" => panic!("the plugin of the routes broke"),
        _ => None,
    }
}

type Heard = Result<f64, Refusal>;

fn request(
    most_frames: f64,
    lost: mpsc::Sender<String>,
    changed: mpsc::Sender<Heard>,
) -> MonitoringRequest {
    MonitoringRequest {
        device_id: None,
        phone: None,
        route: Box::new(kind_of),
        most_frames,
        output_correction_frames: None,
        lost: Box::new(move |reason| {
            lost.send(reason.to_owned()).ok();
        }),
        changed: Box::new(move |state| {
            let heard = state
                .muted
                .clone()
                .map_or_else(|| Ok(state.latency_frames.unwrap_or_default()), Err);
            changed.send(heard).ok();
        }),
    }
}

fn monitor<const N: usize>(
    studio: &Studio<N>,
    most_frames: f64,
) -> Result<OpenedMonitoring, Refusal> {
    let (lost, _) = mpsc::channel();
    let (changed, _) = mpsc::channel();
    studio
        .native
        .monitoring()
        .open::<Mouth<N>>(request(most_frames, lost, changed))
}

fn sounds<const N: usize>(from: usize) -> bool {
    STAGE[N]
        .played_since(from)
        .iter()
        .any(|sample| *sample != 0.0)
}

fn wait_for_sound<const N: usize>() {
    let from = STAGE[N].played_frames();
    wait_for("the voice", || sounds::<N>(from).then_some(()));
}

fn mouths<const N: usize>() -> (usize, usize) {
    let log = STAGE[N].log();
    let count = |note: &str| log.iter().filter(|line| **line == note).count();
    (count("mouth opened"), count("mouth closed"))
}

fn reopen_output<const N: usize>(studio: &Studio<N>, device: &str) -> usize {
    let before = held(&STAGE[N].openings).len();
    STAGE[N]
        .output_device
        .store(device.parse().expect("a number"), SeqCst);
    STAGE[N].lose_output();
    wait_for("the new output", || {
        let started = studio.native.started()?;
        (started.granted.device_id.as_deref() == Some(device)).then_some(())
    });
    held(&STAGE[N].openings)[before]
}

#[test]
fn plays_the_voice_in_headphones_and_tells_its_delay() {
    let studio = Studio::<43>::open();
    let Ok(OpenedMonitoring::Heard {
        granted,
        latency_frames,
    }) = monitor(&studio, 2_000.0)
    else {
        panic!("monitoring is not heard");
    };
    assert_eq!(granted.path, "mouth");
    assert!(
        (latency_frames - NUMBER).abs() < 1.0,
        "the voice comes {latency_frames} frames late"
    );
    wait_for_sound::<43>();
    let state = studio.native.monitoring().state().expect("it tells");
    assert_eq!(state.muted, None);
    assert_eq!(state.reopenings, 0);
    studio.native.monitoring().close().expect("it closes");
    let log = STAGE[43].log();
    assert!(log.contains(&"mouth closed"), "{log:?}");
    wait_for("the freed reader", || {
        STAGE[43].log().contains(&"lips freed").then_some(())
    });
}

#[test]
fn waits_for_headphones_to_open_the_voice() {
    let studio = Studio::<44>::open();
    reopen_output(&studio, SPEAKER);
    let (lost, gone) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let opened = studio
        .native
        .monitoring()
        .open::<Mouth<44>>(request(2_000.0, lost, changed));
    assert_eq!(
        opened,
        Ok(OpenedMonitoring::Muted(Refusal::Output(
            OutputKind::Speaker
        )))
    );
    for device in ["5", "9"] {
        reopen_output(&studio, device);
    }
    let unknown = wait_for("the output of no known kind", || {
        let now = told.try_iter().last()?;
        matches!(now, Err(Refusal::UnknownOutput(_))).then_some(now)
    });
    assert_eq!(
        unknown,
        Err(Refusal::UnknownOutput(
            "the output 9 is of no known kind".to_owned()
        ))
    );
    assert!(!STAGE[44].log().contains(&"mouth opened"));
    reopen_output(&studio, "6");
    wait_for_sound::<44>();
    let heard = told.recv_timeout(Duration::from_secs(5));
    assert!(
        matches!(heard, Ok(Ok(found)) if (found - NUMBER).abs() < 1.0),
        "{heard:?}"
    );
    studio.native.monitoring().close().expect("it closes");
    reopen_output(&studio, SPEAKER);
    let (lost_again, gone_again) = mpsc::channel();
    studio
        .native
        .monitoring()
        .open::<Mouth<44>>(request(2_000.0, lost_again, mpsc::channel().0))
        .expect("monitoring waits");
    STAGE[44].fast_refused.store(true, SeqCst);
    reopen_output(&studio, HEADPHONES);
    let reason = gone_again
        .recv_timeout(Duration::from_secs(5))
        .expect("the loss is told");
    assert!(reason.contains("taken"), "{reason}");
    assert!(gone.try_recv().is_err(), "a closed voice told a loss");
}

#[test]
fn refuses_a_voice_later_than_its_rule() {
    let studio = Studio::<45>::open();
    let refused = monitor(&studio, 1_000.0).expect_err("monitoring is refused");
    assert!(
        refused
            .to_string()
            .contains("36.0 ms late, more than 20.8 ms"),
        "{refused}"
    );
    let mut corrected = request(2_000.0, mpsc::channel().0, mpsc::channel().0);
    corrected.output_correction_frames = Some(480.0);
    let late = studio
        .native
        .monitoring()
        .open::<Mouth<45>>(corrected)
        .expect_err("monitoring is refused");
    assert!(
        late.to_string().contains("46.0 ms late, more than 41.7 ms"),
        "{late}"
    );
    STAGE[45].untimed.store(true, SeqCst);
    let untimed = monitor(&studio, 2_000.0).expect_err("monitoring is refused");
    assert_eq!(untimed, Refusal::Untimed);
    let log = STAGE[45].log();
    let count = |note: &str| log.iter().filter(|line| **line == note).count();
    assert_eq!(
        (
            count("mouth opened"),
            count("timed mouth opened"),
            count("mouth closed")
        ),
        (3, 1, 4)
    );
    assert!(!sounds::<45>(0), "a refused voice played");
}

const fn figures(latency_frames: f64) -> InputFigures {
    InputFigures {
        sample_rate: 48_000,
        burst_frames: FAST_BURST as i32,
        latency_frames,
    }
}

#[test]
fn opens_no_microphone_that_would_be_late() {
    let studio = Studio::<102>::open();
    *held(&STAGE[102].figures) = Some(Ok(figures(FAST_LATENCY)));
    let refused = monitor(&studio, NUMBER - 2.0).expect_err("monitoring is refused");
    assert!(
        matches!(refused, Refusal::Late { latency_frames, .. } if (latency_frames - NUMBER).abs() < 1.0),
        "{refused}"
    );
    let mut corrected = request(NUMBER + 2.0, mpsc::channel().0, mpsc::channel().0);
    corrected.output_correction_frames = Some(480.0);
    let late = studio
        .native
        .monitoring()
        .open::<Mouth<102>>(corrected)
        .expect_err("monitoring is refused");
    assert!(
        matches!(late, Refusal::Late { latency_frames, .. } if (latency_frames - NUMBER - 480.0).abs() < 1.0),
        "{late}"
    );
    assert_eq!(mouths::<102>(), (0, 0), "a late microphone was opened");
    let opened = monitor(&studio, NUMBER + 2.0).expect("monitoring opens");
    assert!(
        matches!(opened, OpenedMonitoring::Heard { latency_frames, .. } if (latency_frames - NUMBER).abs() < 1.0),
        "{opened:?}"
    );
    wait_for_sound::<102>();
}

#[test]
fn opens_no_microphone_whose_figures_are_missing_or_of_another_rate() {
    let studio = Studio::<103>::open();
    *held(&STAGE[103].figures) = Some(Err(Refusal::Untimed));
    let untimed = monitor(&studio, 2_000.0).expect_err("monitoring is refused");
    assert_eq!(untimed, Refusal::Untimed);
    *held(&STAGE[103].figures) = Some(Ok(InputFigures {
        sample_rate: 44_100,
        ..figures(FAST_LATENCY)
    }));
    let refused = monitor(&studio, 2_000.0).expect_err("monitoring is refused");
    assert!(
        matches!(&refused, Refusal::Failed(reason) if reason.contains("44100 Hz")),
        "{refused}"
    );
    assert_eq!(mouths::<103>(), (0, 0), "a refused microphone was opened");
}

#[test]
fn opens_no_late_microphone_in_place_of_a_lost_one() {
    let studio = Studio::<104>::open();
    *held(&STAGE[104].figures) = Some(Ok(figures(FAST_LATENCY)));
    let (lost, told) = mpsc::channel();
    studio
        .native
        .monitoring()
        .open::<Mouth<104>>(request(2_000.0, lost, mpsc::channel().0))
        .expect("monitoring opens");
    wait_for_sound::<104>();
    *held(&STAGE[104].figures) = Some(Ok(figures(1_489.0)));
    if let Some(failure) = held(&STAGE[104].fast_failure).as_ref() {
        failure.report(UNPLUGGED);
    }
    let reason = told
        .recv_timeout(Duration::from_secs(5))
        .expect("the loss is told");
    assert!(reason.contains("more than 41.7 ms"), "{reason}");
    assert_eq!(mouths::<104>(), (1, 1), "a late microphone was opened");
}

#[test]
fn opens_again_a_microphone_that_stands_behind() {
    let studio = Studio::<46>::open();
    STAGE[46].behind_opens.store(1, SeqCst);
    monitor(&studio, 2_000.0).expect("the second opening holds");
    STAGE[46].fast_behind.store(450, SeqCst);
    thread::sleep(Duration::from_millis(400));
    let steady = studio.native.monitoring().state().expect("it tells");
    assert_eq!(
        steady.reopenings, 0,
        "a call of the output and 4 bursts behind is no lag"
    );
    STAGE[46].fast_behind.store(10_000, SeqCst);
    wait_for("a reopening", || {
        let state = studio.native.monitoring().state().ok()?;
        (state.reopenings > 0).then_some(())
    });
    STAGE[46].fast_behind.store(0, SeqCst);
    wait_for_sound::<46>();
    STAGE[46].behind_opens.store(3, SeqCst);
    let refused = monitor(&studio, 2_000.0).expect_err("monitoring is refused");
    assert_eq!(
        refused
            .to_string()
            .matches("stood 3072 frames behind")
            .count(),
        3,
        "{refused}"
    );
}

#[test]
fn opens_again_a_late_microphone_beside_an_output_that_tells_its_frames_seldom() {
    let studio = Studio::<75>::open();
    monitor(&studio, 2_000.0).expect("monitoring opens");
    STAGE[75].standing.store(true, SeqCst);
    thread::sleep(Duration::from_millis(120));
    STAGE[75].fast_behind.store(10_000, SeqCst);
    thread::sleep(Duration::from_millis(230));
    let still = studio.native.monitoring().state().expect("it tells");
    assert_eq!(still.reopenings, 0, "no frame was due: {still:?}");
    STAGE[75].turn_bursts.store(40, SeqCst);
    STAGE[75].standing.store(false, SeqCst);
    wait_for("a reopening", || {
        let state = studio.native.monitoring().state().ok()?;
        (state.reopenings > 0).then_some(())
    });
}

#[test]
fn mutes_a_new_output_until_its_route_is_known() {
    let studio = Studio::<47>::open();
    let (lost, _) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    studio
        .native
        .monitoring()
        .open::<Mouth<47>>(request(2_000.0, lost, changed))
        .expect("monitoring opens");
    wait_for_sound::<47>();
    let opened = reopen_output(&studio, SPEAKER);
    thread::sleep(Duration::from_millis(300));
    assert!(!sounds::<47>(opened), "the speaker played the voice");
    let state = studio.native.monitoring().state().expect("it tells");
    assert_eq!(state.muted, Some(Refusal::Output(OutputKind::Speaker)));
    wait_for("the microphone closed on the speaker", || {
        (mouths::<47>() == (1, 1)).then_some(())
    });
    reopen_output(&studio, "5");
    wait_for("the voice muted on Bluetooth", || {
        let now = studio.native.monitoring().state().ok()?.muted?;
        (now == Refusal::Output(OutputKind::Bluetooth)).then_some(())
    });
    let unasked = reopen_output(&studio, "7");
    let refused = wait_for("the route that cannot be asked", || {
        let now = studio.native.monitoring().state().ok()?.muted?;
        now.to_string()
            .contains("could not be asked")
            .then_some(now)
    });
    assert!(refused.to_string().contains("output 7"), "{refused}");
    assert!(
        !sounds::<47>(unasked),
        "an output of no known kind played the voice"
    );
    assert_eq!(
        mouths::<47>(),
        (1, 1),
        "a refused output opened the microphone"
    );
    reopen_output(&studio, HEADPHONES);
    wait_for_sound::<47>();
    wait_for("the voice unmuted", || {
        let now = studio.native.monitoring().state().ok()?;
        now.muted.is_none().then_some(())
    });
    assert_eq!(mouths::<47>(), (2, 1));
    let heard: Vec<Heard> = told.try_iter().collect();
    assert!(
        matches!(
            heard.as_slice(),
            [
                Err(Refusal::Output(OutputKind::Speaker)),
                Err(Refusal::Output(OutputKind::Bluetooth)),
                Err(Refusal::UnknownOutput(_)),
                Ok(_)
            ]
        ),
        "{heard:?}"
    );
}

#[test]
fn mutes_a_microphone_opened_again_until_its_delay_is_known() {
    let studio = Studio::<49>::open();
    monitor(&studio, 2_000.0).expect("monitoring opens");
    wait_for_sound::<49>();
    STAGE[49].untimed.store(true, SeqCst);
    if let Some(failure) = held(&STAGE[49].fast_failure).as_ref() {
        failure.report(UNPLUGGED);
    }
    wait_for("a reopening", || {
        let state = studio.native.monitoring().state().ok()?;
        (state.reopenings > 0).then_some(())
    });
    let reopened = STAGE[49].played_frames();
    let muted = wait_for("the voice muted", || {
        studio.native.monitoring().state().ok()?.muted
    });
    assert_eq!(muted, Refusal::Untimed);
    thread::sleep(Duration::from_millis(300));
    assert!(
        !sounds::<49>(reopened),
        "the microphone played before its delay was known"
    );
    STAGE[49].untimed.store(false, SeqCst);
    wait_for_sound::<49>();
    let state = studio.native.monitoring().state().expect("it tells");
    assert_eq!((state.muted, state.reopenings), (None, 1));
}

#[test]
fn ends_a_microphone_opened_again_too_often() {
    let studio = Studio::<50>::open();
    let (lost, told) = mpsc::channel();
    studio
        .native
        .monitoring()
        .open::<Mouth<50>>(request(2_000.0, lost, mpsc::channel().0))
        .expect("monitoring opens");
    let reason = (0..400)
        .find_map(|_| {
            if let Some(failure) = held(&STAGE[50].fast_failure).as_ref() {
                failure.report(UNPLUGGED);
            }
            told.recv_timeout(Duration::from_millis(25)).ok()
        })
        .expect("the loss is told");
    assert!(
        reason.contains("more than 10 times in a minute"),
        "{reason}"
    );
    let state = studio.native.monitoring().state().expect("it tells");
    assert_eq!(state.reopenings, 10);
}

#[test]
fn mutes_and_tells_a_thread_of_monitoring_that_panics() {
    let studio = Studio::<51>::open();
    let (lost, told) = mpsc::channel();
    studio
        .native
        .monitoring()
        .open::<Mouth<51>>(request(2_000.0, lost, mpsc::channel().0))
        .expect("monitoring opens");
    wait_for_sound::<51>();
    STAGE[51].fast_panics.store(true, SeqCst);
    let reason = told
        .recv_timeout(Duration::from_secs(5))
        .expect("the loss is told");
    assert!(reason.contains("failed"), "{reason}");
    wait_for("the freed reader", || {
        STAGE[51].log().contains(&"lips freed").then_some(())
    });
    let ended = STAGE[51].played_frames();
    thread::sleep(Duration::from_millis(200));
    assert!(!sounds::<51>(ended), "the voice plays on");
}

#[test]
fn tells_a_microphone_that_cannot_come_back() {
    let studio = Studio::<48>::open();
    let (lost, told) = mpsc::channel();
    studio
        .native
        .monitoring()
        .open::<Mouth<48>>(request(2_000.0, lost, mpsc::channel().0))
        .expect("monitoring opens");
    STAGE[48].fast_refused.store(true, SeqCst);
    if let Some(failure) = held(&STAGE[48].fast_failure).as_ref() {
        failure.report(UNPLUGGED);
    }
    let reason = told
        .recv_timeout(Duration::from_secs(5))
        .expect("the loss is told");
    assert!(reason.contains("taken"), "{reason}");
}

#[test]
fn cuts_the_reverb_of_a_voice_muted_on_a_new_output() {
    let studio = Studio::<53>::open();
    let monitoring = studio.native.monitoring();
    for refused in [-0.1, 1.1, f32::NAN] {
        assert!(
            monitoring.set_reverb(refused).is_err(),
            "a reverb of {refused}"
        );
    }
    for refused in [-0.1, 64.1, f32::NAN] {
        assert!(
            monitoring.set_level(refused).is_err(),
            "a level of {refused}"
        );
    }
    monitoring.set_reverb(1.0).expect("the reverb is set");
    monitor(&studio, 2_000.0).expect("monitoring opens");
    wait_for_sound::<53>();
    let opened = reopen_output(&studio, SPEAKER);
    thread::sleep(Duration::from_millis(300));
    assert!(
        !sounds::<53>(opened),
        "the speaker played the voice's reverb"
    );
}

#[test]
fn measures_the_voice_it_hears_and_takes_a_level_up_to_64() {
    let studio = Studio::<54>::open();
    let monitoring = studio.native.monitoring();
    let unheard = monitoring
        .start_listening()
        .expect_err("no voice is heard yet");
    assert!(unheard.contains("not heard"), "{unheard}");
    monitor(&studio, 2_000.0).expect("monitoring opens");
    monitoring.set_level(64.0).expect("a level of 64 is taken");
    let refused = monitoring
        .set_level(65.0)
        .expect_err("a level of 65 is refused");
    assert!(refused.contains("outside 0 to 64"), "{refused}");
    monitoring.start_listening().expect("the measuring begins");
    let from = STAGE[54].played_frames();
    wait_for("half a second of the voice", || {
        (STAGE[54].played_frames() >= from + 24_000).then_some(())
    });
    let measured = monitoring
        .finish_listening()
        .expect("the voice is measured");
    assert!(measured.heard_seconds > 0.3, "{measured:?}");
    assert_eq!(measured.lost_frames, 0);
    assert!(measured.loudness_db.is_finite(), "{measured:?}");
    let unasked = monitoring
        .finish_listening()
        .expect_err("the measuring ended");
    assert!(unasked.contains("no measuring"), "{unasked}");
}

#[test]
fn hears_a_voice_later_than_its_rule_in_a_measure_build_that_lets_it() {
    let studio = Studio::<79>::open();
    let monitoring = studio.native.monitoring();
    monitoring
        .limit_delay(Some(2_000.0))
        .expect("the limit is set");
    let heard = monitor(&studio, 1_000.0).expect("the limit of the measurement holds");
    assert!(matches!(heard, OpenedMonitoring::Heard { .. }), "{heard:?}");
    wait_for_sound::<79>();
    monitoring.close().expect("it closes");
    monitoring
        .limit_delay(None)
        .expect("the limit is the app's");
    let refused = monitor(&studio, 1_000.0).expect_err("monitoring is refused");
    assert!(matches!(refused, Refusal::Late { .. }), "{refused}");
}

#[test]
fn takes_a_simulated_route_and_a_stalled_input_in_a_measure_build() {
    let studio = Studio::<68>::open();
    let monitoring = studio.native.monitoring();
    reopen_output(&studio, SPEAKER);
    assert!(
        monitoring.stall_input(3_120).is_err(),
        "a stall needs a voice"
    );
    monitoring
        .simulate_route(Some(OutputKind::Usb))
        .expect("the route is simulated");
    monitor(&studio, 2_000.0).expect("the speaker counts as USB");
    wait_for_sound::<68>();
    monitoring.stall_input(3_120).expect("the input stalls");
    wait_for("a reopening", || {
        let state = monitoring.state().ok()?;
        (state.reopenings > 0).then_some(())
    });
    wait_for_sound::<68>();
    wait_for("the silence of the reopening", || {
        let state = monitoring.state().ok()?;
        (state.longest_silence >= Duration::from_millis(20)).then_some(())
    });
    monitoring.close().expect("it closes");
    monitoring
        .simulate_route(Some(OutputKind::Bluetooth))
        .expect("the route is simulated");
    assert_eq!(
        monitor(&studio, 2_000.0),
        Ok(OpenedMonitoring::Muted(Refusal::Output(
            OutputKind::Bluetooth
        )))
    );
    monitoring.close().expect("it closes");
    monitoring
        .simulate_route(None)
        .expect("the route is the phone's");
    assert_eq!(
        monitor(&studio, 2_000.0),
        Ok(OpenedMonitoring::Muted(Refusal::Output(
            OutputKind::Speaker
        )))
    );
}

#[test]
fn takes_the_delay_from_a_timed_input_where_the_fast_one_has_none() {
    let studio = Studio::<70>::open();
    STAGE[70].fast_untimed.store(true, SeqCst);
    let Ok(OpenedMonitoring::Heard {
        granted,
        latency_frames,
    }) = monitor(&studio, 4_000.0)
    else {
        panic!("monitoring is not heard");
    };
    assert_eq!(granted.path, "timed mouth");
    assert!(
        (latency_frames - TIMED_NUMBER).abs() < 1.0,
        "the voice comes {latency_frames} frames late"
    );
    wait_for_sound::<70>();
    if let Some(failure) = held(&STAGE[70].fast_failure).as_ref() {
        failure.report(UNPLUGGED);
    }
    wait_for("a reopening", || {
        let state = studio.native.monitoring().state().ok()?;
        (state.reopenings > 0).then_some(())
    });
    wait_for_sound::<70>();
    let log = STAGE[70].log();
    let count = |note: &str| log.iter().filter(|line| **line == note).count();
    assert_eq!(
        (count("mouth opened"), count("timed mouth opened")),
        (1, 2),
        "a reopening tried the fast input again"
    );
    studio.native.monitoring().close().expect("it closes");
    let late = monitor(&studio, 2_000.0).expect_err("monitoring is refused");
    assert!(
        late.to_string().contains("60.0 ms late, more than 41.7 ms"),
        "{late}"
    );
}

#[test]
fn opens_again_at_once_an_input_that_holds_its_frames_back() {
    let studio = Studio::<69>::open();
    monitor(&studio, 2_000.0).expect("monitoring opens");
    wait_for_sound::<69>();
    let stalled = Rounds::start();
    STAGE[69].held_mouth.store(1, SeqCst);
    wait_for("a new microphone", || {
        (mouths::<69>() == (2, 1)).then_some(())
    });
    wait_for_sound::<69>();
    let silent = stalled.passed();
    assert!(silent < 15, "the voice was silent for {silent} rounds");
    let state = studio.native.monitoring().state().expect("it tells");
    assert_eq!((state.muted, state.reopenings), (None, 1));
}

#[test]
fn keeps_the_voice_off_above_the_level_at_which_its_loop_through_speakers_would_howl() {
    STAGE[71]
        .output_device
        .store(INTERFACE.parse().expect("a number"), SeqCst);
    STAGE[71].echo.store(LOOP, SeqCst);
    let studio = Studio::<71>::open();
    let monitoring = studio.native.monitoring();
    monitoring.set_level(8.0).expect("a level");
    let (lost, _) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let opened = monitoring.open::<Mouth<71>>(request(2_000.0, lost, changed));
    let Ok(OpenedMonitoring::Muted(Refusal::Feedback {
        coupling_db,
        most_level,
    })) = opened
    else {
        panic!("a voice of a loop gain of 2 opened: {opened:?}");
    };
    assert!((coupling_db + 12.0).abs() < 1.0, "{coupling_db}");
    assert!((most_level - 2.0).abs() < 0.25, "{most_level}");
    let quiet_from = STAGE[71].played_frames();
    STAGE[71].singer.store(true, SeqCst);
    thread::sleep(Duration::from_millis(300));
    assert!(
        STAGE[71].loudest_since(quiet_from) <= 0.0,
        "the voice played over its loop"
    );
    monitoring.set_level(1.0).expect("a level");
    wait_for_voice::<71>(&told);
    wait_for_sound::<71>();
    let settled_from = STAGE[71].played_frames() + SETTLING_FRAMES;
    wait_in_song(&STAGE[71], PROBES_FRAMES, "the settled voice", || {
        (STAGE[71].played_frames() > settled_from + SETTLING_FRAMES).then_some(())
    });
    let loudest = STAGE[71].loudest_since(settled_from);
    assert!(loudest > 0.005 && loudest < 0.02, "{loudest}");
    monitoring.set_level(8.0).expect("a level");
    wait_for("the voice off again", || {
        matches!(told.try_iter().last()?, Err(Refusal::Feedback { .. })).then_some(())
    });
    thread::sleep(Duration::from_millis(100));
    let off_from = STAGE[71].played_frames();
    thread::sleep(Duration::from_millis(300));
    assert!(
        STAGE[71].loudest_since(off_from) <= 0.0,
        "the voice played over its loop"
    );
    let state = monitoring.state().expect("it tells");
    assert_eq!(state.reopenings, 0);
    assert!(state.coupling.is_some_and(|found| found.delay_frames > 0));
    monitoring.close().expect("it closes");
}

fn wait_for_voice<const N: usize>(told: &mpsc::Receiver<Heard>) {
    wait_in_song(&STAGE[N], PROBES_FRAMES, "the voice", || {
        told.try_iter().last()?.ok().map(|_| ())
    });
}

fn interface_with_headphones(stage: &Stage) {
    stage
        .output_device
        .store(INTERFACE.parse().expect("a number"), SeqCst);
    stage.echo.store(LOOP, SeqCst);
    stage.coupling.store(EARBUDS.to_bits(), SeqCst);
}

fn opens_at_both_levels<const N: usize>(studio: &Studio<N>) {
    for level in [DEFAULT_LEVEL, PHONE_LEVEL] {
        studio
            .native
            .monitoring()
            .set_level(level)
            .expect("a level");
        let opened = monitor(studio, 2_000.0);
        assert!(
            matches!(opened, Ok(OpenedMonitoring::Heard { .. })),
            "at {level}: {opened:?}"
        );
        studio.native.monitoring().close().expect("it closes");
    }
}

#[test]
fn plays_the_voice_in_headphones_in_the_loud_room_of_a_phone() {
    interface_with_headphones(&STAGE[93]);
    STAGE[93].rumble(LOUD_ROOM);
    opens_at_both_levels(&Studio::<93>::open());
}

#[test]
fn plays_the_voice_in_headphones_in_a_hissing_room() {
    interface_with_headphones(&STAGE[94]);
    STAGE[94]
        .hiss
        .store((LOUD_ROOM * 3.0_f32.sqrt()).to_bits(), SeqCst);
    opens_at_both_levels(&Studio::<94>::open());
}

fn probes_again_after<const N: usize>(break_sound: impl Fn(&Stage)) {
    interface_with_headphones(&STAGE[N]);
    let studio = Studio::<N>::open();
    let monitoring = studio.native.monitoring();
    let (lost, _) = mpsc::channel();
    let (changed, _told) = mpsc::channel();
    let opened_by = Arc::clone(&monitoring);
    let opening =
        thread::spawn(move || opened_by.open::<Mouth<N>>(request(2_000.0, lost, changed)));
    wait_for("the probe", || {
        (STAGE[N].loudest_since(0) > 0.0).then_some(())
    });
    break_sound(&STAGE[N]);
    let opened = opening.join().expect("the opening ends");
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Heard { .. })),
        "{opened:?}"
    );
    let played = STAGE[N].played_since(0);
    let probed = played.iter().filter(|sample| sample.abs() > 0.001).count();
    assert!(probed > 60_000, "{probed} frames of one probe of 36,000");
    monitoring.close().expect("it closes");
}

#[test]
fn probes_again_where_the_microphone_lost_frames_under_the_probe() {
    probes_again_after::<100>(|stage| stage.skipped.store(2_400, SeqCst));
}

#[test]
fn probes_again_where_the_output_broke_off_under_the_probe() {
    probes_again_after::<101>(|stage| stage.underruns.store(1, SeqCst));
}

#[test]
fn keeps_the_voice_off_while_one_sings_over_the_probe_and_plays_it_after() {
    interface_with_headphones(&STAGE[95]);
    STAGE[95].rumble(LOUD_ROOM);
    STAGE[95].singer.store(true, SeqCst);
    let studio = Studio::<95>::open();
    let monitoring = studio.native.monitoring();
    monitoring.set_level(PHONE_LEVEL).expect("a level");
    let (lost, _) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let opened = monitoring.open::<Mouth<95>>(request(2_000.0, lost, changed));
    let Ok(OpenedMonitoring::Muted(Refusal::Noise { most_level })) = opened else {
        panic!("a voice over a probe no one heard opened: {opened:?}");
    };
    assert!(most_level < PHONE_LEVEL, "{most_level}");
    let quiet_from = STAGE[95].played_frames();
    thread::sleep(Duration::from_millis(300));
    assert!(
        STAGE[95].loudest_since(quiet_from) <= 0.0,
        "the voice played though its loop is unknown"
    );
    STAGE[95].singer.store(false, SeqCst);
    wait_for_voice::<95>(&told);
    monitoring.close().expect("it closes");
}

fn end_the_take<const N: usize>(studio: &Studio<N>, shelf: &Shelf) {
    let flush = studio.send(PlayerCommandKind::FlushRecording, &[]);
    flush.expect("the take ends");
    shelf.report();
}

#[test]
fn plays_no_probe_into_a_take_and_lets_the_voice_in_after_it() {
    interface_with_headphones(&STAGE[96]);
    STAGE[96].singer.store(true, SeqCst);
    let studio = Studio::<96>::open();
    let monitoring = studio.native.monitoring();
    monitoring.set_level(PHONE_LEVEL).expect("a level");
    let (lost, _) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let opened = monitoring.open::<Mouth<96>>(request(2_000.0, lost, changed));
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Muted(Refusal::Noise { .. }))),
        "{opened:?}"
    );
    let microphone = studio.listen().expect("the microphone opens");
    let shelf = studio
        .record(microphone.latency_frames)
        .expect("a take starts");
    STAGE[96].singer.store(false, SeqCst);
    shelf.wait_for_frames(1);
    let taken_from = STAGE[96].played_frames();
    thread::sleep(LONGER_THAN_A_PAUSE);
    assert!(!shelf.is_finished(), "the take ended early");
    assert!(
        STAGE[96].loudest_since(taken_from) <= 0.0,
        "a probe sounded into the take"
    );
    end_the_take(&studio, &shelf);
    wait_for_voice::<96>(&told);
    monitoring.close().expect("it closes");
}

#[test]
fn cuts_a_probe_off_when_a_take_starts() {
    interface_with_headphones(&STAGE[97]);
    let studio = Studio::<97>::open();
    let microphone = studio.listen().expect("the microphone opens");
    let monitoring = studio.native.monitoring();
    let (lost, _) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let opened_by = Arc::clone(&monitoring);
    let opening =
        thread::spawn(move || opened_by.open::<Mouth<97>>(request(2_000.0, lost, changed)));
    wait_for("the probe", || {
        (STAGE[97].loudest_since(0) > 0.0).then_some(())
    });
    let shelf = studio
        .record(microphone.latency_frames)
        .expect("a take starts");
    shelf.wait_for_frames(1);
    let taken_from = STAGE[97].played_frames();
    let opened = opening.join().expect("the opening ends");
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Muted(Refusal::Take))),
        "{opened:?}"
    );
    shelf.wait_for_frames(48_000);
    assert!(
        STAGE[97].loudest_since(taken_from) <= 0.0,
        "the probe went on into the take"
    );
    end_the_take(&studio, &shelf);
    wait_for_voice::<97>(&told);
    monitoring.close().expect("it closes");
}

#[test]
fn plays_the_voice_in_usb_headphones_without_a_probe_at_any_level() {
    STAGE[72].echo.store(LOOP, SeqCst);
    let studio = Studio::<72>::open();
    studio.native.monitoring().set_level(8.0).expect("a level");
    let opened = monitor(&studio, 2_000.0);
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Heard { .. })),
        "{opened:?}"
    );
    let state = studio.native.monitoring().state().expect("it tells");
    assert_eq!(state.coupling, None);
    assert_eq!(state.muted, None);
    studio.native.monitoring().close().expect("it closes");
}
