use std::{
    num::NonZeroI32,
    sync::{Arc, Mutex, atomic::Ordering::SeqCst, mpsc},
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::player::PlayerCommandKind;
use musetric_native_engine::{
    capture::{Read, Reader, Run},
    input::{GrantedInput, Phone},
    monitoring::{
        Current, FastInput, InputMode, MonitoringRequest, OpenedMonitoring, OutputKind, Refusal,
        ReverbKind,
    },
    output::Failure,
    unit_input::Ear,
};

use crate::fake::{
    GONE, OUTPUT_LAG, Rounds, STAGE, Shelf, Stage, Studio, TAKEN_OVER, UNPLUGGED, UNTOLD, held,
    move_the_output_by, wait_for, wait_in_song,
};

const FAST_BURST: i64 = 96;
const FAST_LATENCY: f64 = 192.0;
const NUMBER: f64 = FAST_LATENCY + FAST_BURST as f64 + OUTPUT_LAG as f64 + UNTOLD as f64;
const TIMED_BURST: i64 = 480;
const TIMED_LATENCY: f64 = 960.0;
const TIMED_NUMBER: f64 = TIMED_LATENCY + TIMED_BURST as f64 + OUTPUT_LAG as f64 + UNTOLD as f64;
const HEADPHONES: &str = "3";
pub(crate) const SPEAKER: &str = "4";
const INTERFACE: &str = "8";
const LOOP: i64 = 480;
const EARBUDS: f32 = 0.003_16;
const LOUD_ROOM: f32 = 0.001_41;
const DEFAULT_LEVEL: f32 = 8.0;
const PHONE_LEVEL: f32 = 28.0;
const LONGER_THAN_A_PAUSE: Duration = Duration::from_secs(4);
pub(crate) const SOME_ROUTE_READS: Duration = Duration::from_millis(500);
const STALL: Duration = Duration::from_secs(1);
const STALLED_OUTPUT: i64 = 3_000;
const PROBES_FRAMES: usize = 960_000;
const SETTLING_FRAMES: usize = 4_800;

const STALLED_FRAMES: i64 = 3_120;

pub(crate) struct Lips<const N: usize> {
    next: i64,
    mouth: i64,
}

impl<const N: usize> Reader for Lips<N> {
    fn read(&mut self, samples: &mut [f32]) -> Read {
        self.next += STAGE[N].skipped.swap(0, SeqCst);
        let from = self.next;
        let held = STAGE[N].held_mouth.load(SeqCst) == self.mouth || STAGE[N].is_deaf();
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

pub(crate) struct Mouth<const N: usize> {
    granted: GrantedInput,
    behind: bool,
    mode: InputMode,
    number: i64,
    joined: Option<Arc<()>>,
}

pub(crate) struct AwaitedMouth<const N: usize>;

impl<const N: usize> Drop for AwaitedMouth<N> {
    fn drop(&mut self) {
        held(&STAGE[N].unit).forget_voice();
    }
}

impl<const N: usize> FastInput for Mouth<N> {
    type Reader = Lips<N>;
    type Awaited = AwaitedMouth<N>;

    fn await_output(device_id: Option<&str>, usb_headphones: bool) -> AwaitedMouth<N> {
        held(&STAGE[N].unit).await_voice(device_id, usb_headphones);
        AwaitedMouth
    }

    fn refused_at() -> Option<Instant> {
        held(&STAGE[N].unit).refused_at()
    }

    fn open(
        device_id: Option<&str>,
        mode: InputMode,
        failure: Failure,
    ) -> Result<(Self, Lips<N>), String> {
        if STAGE[N].fast_refused.load(SeqCst) {
            return Err("the fast microphone is taken".to_owned());
        }
        let joined = STAGE[N].one_unit.load(SeqCst).then(|| Arc::new(()));
        if let Some(heard) = &joined {
            let ear = Ear::Voice(failure.clone());
            held(&STAGE[N].unit).join(Arc::clone(heard), ear)?;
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
            joined,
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
        if let Some(heard) = &self.joined {
            held(&STAGE[N].unit).leave(heard);
        }
        STAGE[N].note("mouth closed");
    }
}

pub(crate) fn kind_of(device_id: &str) -> Option<OutputKind> {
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

pub(crate) type Heard = Result<f64, Refusal>;

pub(crate) fn request(
    most_frames: f64,
    lost: mpsc::Sender<String>,
    changed: mpsc::Sender<Heard>,
) -> MonitoringRequest {
    MonitoringRequest {
        device_id: None,
        phone: None,
        route: Box::new(kind_of),
        current: None,
        usb_headphones: true,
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

pub(crate) fn wait_for_sound<const N: usize>() {
    let from = STAGE[N].played_frames();
    wait_for("the voice", || sounds::<N>(from).then_some(()));
}

pub(crate) fn mouths<const N: usize>() -> (usize, usize) {
    let log = STAGE[N].log();
    let count = |note: &str| log.iter().filter(|line| **line == note).count();
    (count("mouth opened"), count("mouth closed"))
}

pub(crate) fn rests<const N: usize>() -> usize {
    STAGE[N]
        .log()
        .iter()
        .filter(|line| **line == "speaker closed")
        .count()
}

fn open_on_the_speaker<const N: usize>(
    studio: &Studio<N>,
    current: Option<&Arc<Mutex<OutputKind>>>,
) -> mpsc::Receiver<Heard> {
    STAGE[N]
        .output_device
        .store(SPEAKER.parse().expect("a number"), SeqCst);
    let (changed, told) = mpsc::channel();
    let mut asked = request(2_000.0, mpsc::channel().0, changed);
    asked.current = current.map(|kind| {
        let read = Arc::clone(kind);
        Box::new(move || Some(*held(&read))) as Current
    });
    let opened = studio.native.monitoring().open::<Mouth<N>>(asked);
    assert_eq!(
        opened,
        Ok(OpenedMonitoring::Muted(Refusal::Output(
            OutputKind::Speaker
        )))
    );
    told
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
fn lets_the_output_rest_while_the_voice_waits_for_headphones() {
    let studio = Studio::<103>::open();
    let current = Arc::new(Mutex::new(OutputKind::Speaker));
    open_on_the_speaker(&studio, Some(&current));
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(openings::<103>(), 0, "the output opened on the speaker");
    put_on::<103>(WIRED);
    *held(&current) = OutputKind::Wired;
    wait_for_sound::<103>();
    assert_eq!(openings::<103>(), 1, "the output opened again");
    put_on::<103>(SPEAKER);
    *held(&current) = OutputKind::Speaker;
    STAGE[103].lose_output();
    wait_for("the rest of the lost output and of the speaker", || {
        (rests::<103>() == 2).then_some(())
    });
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(openings::<103>(), 2, "the output opened again");
    put_on::<103>(WIRED);
    *held(&current) = OutputKind::Wired;
    wait_for_sound::<103>();
    studio.native.monitoring().close().expect("it closes");
    wait_for("the rest after monitoring", || {
        (rests::<103>() == 3).then_some(())
    });
}

#[test]
fn closes_the_voice_and_lets_the_output_rest_while_the_app_is_left() {
    let studio = Studio::<163>::open();
    let (lost, gone) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let monitoring = studio.native.monitoring();
    let opened = monitoring.open::<Mouth<163>>(request(2_000.0, lost, changed));
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Heard { .. })),
        "{opened:?}"
    );
    wait_for_sound::<163>();
    monitoring.leave_app(true);
    let left = told.recv_timeout(Duration::from_secs(5));
    assert_eq!(left, Ok(Err(Refusal::Left)));
    assert_eq!(mouths::<163>(), (1, 1));
    wait_for("the rest of the output", || {
        (rests::<163>() == 1).then_some(())
    });
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(held(&STAGE[163].openings).len(), 1, "the output opened");
    monitoring.leave_app(false);
    let heard = told.recv_timeout(Duration::from_secs(5));
    assert!(
        matches!(heard, Ok(Ok(found)) if (found - NUMBER).abs() < 1.0),
        "{heard:?}"
    );
    wait_for_sound::<163>();
    assert_eq!(mouths::<163>(), (2, 1));
    monitoring.leave_app(true);
    let left_again = told.recv_timeout(Duration::from_secs(5));
    assert_eq!(left_again, Ok(Err(Refusal::Left)));
    STAGE[163]
        .output_device
        .store(SPEAKER.parse().expect("a number"), SeqCst);
    wait_for("the second rest of the output", || {
        (rests::<163>() == 2).then_some(())
    });
    monitoring.leave_app(false);
    let without_headphones = told.recv_timeout(Duration::from_secs(5));
    assert_eq!(
        without_headphones,
        Ok(Err(Refusal::Output(OutputKind::Speaker)))
    );
    assert_eq!(mouths::<163>(), (2, 2));
    assert!(gone.try_recv().is_err(), "a left app lost the voice");
}

#[test]
fn waits_for_an_output_that_cannot_open_when_the_app_is_back() {
    let studio = Studio::<165>::open();
    let (lost, gone) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let monitoring = studio.native.monitoring();
    monitoring
        .open::<Mouth<165>>(request(2_000.0, lost, changed))
        .expect("the voice opens");
    monitoring.leave_app(true);
    wait_for("the rest of the output", || {
        (rests::<165>() == 1).then_some(())
    });
    STAGE[165].opening_refused.store(true, SeqCst);
    monitoring.leave_app(false);
    let given_up = gone.recv_timeout(Duration::from_secs(4));
    assert!(given_up.is_err(), "the voice was given up: {given_up:?}");
    STAGE[165].opening_refused.store(false, SeqCst);
    wait_for_sound::<165>();
    let heard = told.try_iter().last();
    assert!(matches!(heard, Some(Ok(_))), "{heard:?}");
}

#[test]
fn tells_what_a_voice_waits_for_and_opens_no_output_for_it() {
    let studio = Studio::<166>::open();
    let current = Arc::new(Mutex::new(OutputKind::Speaker));
    let told = open_on_the_speaker(&studio, Some(&current));
    let monitoring = studio.native.monitoring();
    let tells = |expected: &[Refusal]| {
        thread::sleep(SOME_ROUTE_READS);
        let muted: Vec<_> = told.try_iter().filter_map(Result::err).collect();
        assert_eq!(muted, expected);
    };
    tells(&[]);
    for kind in [OutputKind::Speaker, OutputKind::Bluetooth] {
        monitoring.leave_app(true);
        tells(&[Refusal::Left]);
        *held(&current) = kind;
        monitoring.leave_app(false);
        tells(&[Refusal::Output(kind)]);
    }
    *held(&current) = OutputKind::Speaker;
    tells(&[Refusal::Output(OutputKind::Speaker)]);
    assert_eq!(openings::<166>(), 0, "the output opened");
}

#[test]
fn opens_a_voice_asked_for_in_a_left_app_once_the_app_is_back() {
    let studio = Studio::<164>::open();
    let (changed, told) = mpsc::channel();
    let monitoring = studio.native.monitoring();
    monitoring.leave_app(true);
    let opened = monitoring.open::<Mouth<164>>(request(2_000.0, mpsc::channel().0, changed));
    assert_eq!(opened, Ok(OpenedMonitoring::Muted(Refusal::Left)));
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(mouths::<164>(), (0, 0));
    monitoring.leave_app(false);
    let heard = told.recv_timeout(Duration::from_secs(5));
    assert!(matches!(heard, Ok(Ok(_))), "{heard:?}");
    wait_for_sound::<164>();
}

#[test]
fn keeps_the_output_open_for_a_muted_voice_where_no_route_is_read() {
    let studio = Studio::<104>::open();
    open_on_the_speaker(&studio, None);
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(rests::<104>(), 0, "the output rested");
    studio.native.monitoring().close().expect("it closes");
    wait_for("the rest after monitoring", || {
        (rests::<104>() == 1).then_some(())
    });
}

#[test]
fn refuses_a_voice_later_than_its_rule() {
    let studio = Studio::<45>::open();
    let refused = monitor(&studio, 1_000.0).expect_err("monitoring is refused");
    assert!(
        refused
            .to_string()
            .contains("37.0 ms late, more than 20.8 ms"),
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

fn stall_the_output<const N: usize>() {
    STAGE[N].slower.store(STALLED_OUTPUT, SeqCst);
    thread::spawn(|| {
        thread::sleep(STALL);
        STAGE[N].slower.store(0, SeqCst);
    });
}

#[test]
fn hears_a_voice_whose_output_was_late_only_for_a_stall() {
    let studio = Studio::<196>::open();
    let (changed, told) = mpsc::channel();
    let monitoring = studio.native.monitoring();
    stall_the_output::<196>();
    let opened = monitoring.open::<Mouth<196>>(request(2_000.0, mpsc::channel().0, changed));
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Heard { .. })),
        "{opened:?}"
    );
    monitoring.leave_app(true);
    let left = told.recv_timeout(Duration::from_secs(5));
    assert_eq!(left, Ok(Err(Refusal::Left)));
    stall_the_output::<196>();
    monitoring.leave_app(false);
    let back = told.recv_timeout(Duration::from_secs(5));
    assert!(matches!(back, Ok(Ok(_))), "{back:?}");
    wait_for_sound::<196>();
    stall_the_output::<196>();
    reopen_output(&studio, "6");
    wait_for_sound::<196>();
    let moved: Vec<_> = told.try_iter().filter_map(Result::err).collect();
    assert_eq!(moved, [], "a stall was told");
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
            monitoring.set_reverb(ReverbKind::Room, refused).is_err(),
            "a reverb of {refused}"
        );
    }
    for refused in [-0.1, 4_096.1, f32::NAN] {
        assert!(
            monitoring.set_level(refused).is_err(),
            "a level of {refused}"
        );
    }
    monitoring
        .set_reverb(ReverbKind::Hall, 1.0)
        .expect("the reverb is set");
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
        late.to_string().contains("61.0 ms late, more than 41.7 ms"),
        "{late}"
    );
}

#[test]
fn keeps_an_untimed_fast_input_whose_age_is_known_for_the_phone() {
    let studio = Studio::<115>::open();
    STAGE[115].fast_untimed.store(true, SeqCst);
    let mut known = request(2_000.0, mpsc::channel().0, mpsc::channel().0);
    known.phone = Some(Phone {
        model: "MT2111".to_owned(),
        built_in_ids: vec!["default".to_owned()],
    });
    let Ok(OpenedMonitoring::Heard {
        granted,
        latency_frames,
    }) = studio.native.monitoring().open::<Mouth<115>>(known)
    else {
        panic!("monitoring is not heard");
    };
    assert_eq!(granted.path, "mouth");
    let number = 120.0 + 2.0 * FAST_BURST as f64 + OUTPUT_LAG as f64 + f64::from(UNTOLD);
    assert!(
        (latency_frames - number).abs() < 1.0,
        "the voice comes {latency_frames} frames late"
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

const EARBUDS_BY_AIR: &str = "5";
pub(crate) const WIRED: &str = "6";
const CHOSEN_MICROPHONE: &str = "the chosen microphone";

pub(crate) fn put_on<const N: usize>(device: &str) {
    let number = device.parse().expect("a number");
    STAGE[N].output_device.store(number, SeqCst);
}

fn change_output<const N: usize>(code: NonZeroI32, device: &str) {
    move_the_output_by::<N>(code, device.parse().expect("a number"));
}

pub(crate) fn openings<const N: usize>() -> usize {
    held(&STAGE[N].openings).len()
}

pub(crate) fn hears<const N: usize>() -> bool {
    STAGE[N].unit_hears.load(SeqCst)
}

fn play_on_the_speaker_of_one_unit<const N: usize>() -> Studio<N> {
    STAGE[N].one_unit.store(true, SeqCst);
    put_on::<N>(SPEAKER);
    let studio = Studio::open();
    studio.play(OUTPUT_LAG as f64).expect("the song plays");
    studio
}

fn await_the_voice<const N: usize>(
    studio: &Studio<N>,
    usb_headphones: bool,
) -> (mpsc::Receiver<String>, mpsc::Receiver<Heard>) {
    let (lost, gone) = mpsc::channel();
    let (changed, told) = mpsc::channel();
    let asked = MonitoringRequest {
        device_id: Some(CHOSEN_MICROPHONE.to_owned()),
        usb_headphones,
        ..request(2_000.0, lost, changed)
    };
    let opened = studio.native.monitoring().open::<Mouth<N>>(asked);
    assert_eq!(held(&STAGE[N].unit).voice_device(), Some(CHOSEN_MICROPHONE));
    assert!(
        matches!(opened, Ok(OpenedMonitoring::Muted(Refusal::Output(_)))),
        "{opened:?}"
    );
    (gone, told)
}

#[test]
fn opens_the_output_once_for_headphones_and_the_voice_that_awaits_them() {
    let studio = play_on_the_speaker_of_one_unit::<170>();
    let (gone, _) = await_the_voice(&studio, false);
    change_output::<170>(TAKEN_OVER, EARBUDS_BY_AIR);
    assert!(!hears::<170>(), "Bluetooth opened with the microphone");
    let before = openings::<170>();
    put_on::<170>(WIRED);
    STAGE[170].lose_output_by(TAKEN_OVER);
    wait_for_sound::<170>();
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(openings::<170>() - before, 1, "the output opened again");
    change_output::<170>(GONE, SPEAKER);
    assert!(!hears::<170>(), "the speaker opened with the microphone");
    wait_for("the closed voice", || {
        (mouths::<170>() == (1, 1)).then_some(())
    });
    assert!(gone.try_recv().is_err(), "the voice was told as lost");
    studio.native.monitoring().close().expect("it closes");
    change_output::<170>(TAKEN_OVER, WIRED);
    assert!(!hears::<170>(), "nobody awaits a voice");
}

fn expect_the_song_without_a_voice<const N: usize>(
    studio: &Studio<N>,
    gone: &mpsc::Receiver<String>,
) {
    let reason = gone
        .recv_timeout(Duration::from_secs(5))
        .expect("the loss is told");
    assert!(reason.contains("does not start"), "{reason}");
    assert!(gone.try_recv().is_err(), "the loss was told twice");
    let from = STAGE[N].played_frames();
    wait_for("the output after the loss", || {
        (STAGE[N].played_frames() > from).then_some(())
    });
    assert!(held(&studio.page.closures).is_empty(), "the song stopped");
}

#[test]
fn plays_the_song_on_without_a_voice_whose_microphone_does_not_start() {
    let studio = play_on_the_speaker_of_one_unit::<171>();
    STAGE[171].unit_refuses_input.store(true, SeqCst);
    let (awaited, _) = await_the_voice(&studio, false);
    put_on::<171>(WIRED);
    STAGE[171].lose_output_by(TAKEN_OVER);
    expect_the_song_without_a_voice(&studio, &awaited);
    STAGE[171].unit_refuses_input.store(false, SeqCst);
    change_output::<171>(TAKEN_OVER, SPEAKER);
    let (heard, _) = await_the_voice(&studio, false);
    put_on::<171>(WIRED);
    STAGE[171].lose_output_by(TAKEN_OVER);
    wait_for_sound::<171>();
    STAGE[171].unit_refuses_input.store(true, SeqCst);
    STAGE[171].lose_output();
    expect_the_song_without_a_voice(&studio, &heard);
}

#[test]
fn opens_a_usb_interface_with_the_microphone_once_its_headphones_are_confirmed() {
    interface_with_headphones(&STAGE[172]);
    STAGE[172].singer.store(true, SeqCst);
    let studio = play_on_the_speaker_of_one_unit::<172>();
    for confirmed in [false, true] {
        let (gone, told) = await_the_voice(&studio, confirmed);
        let before = openings::<172>();
        put_on::<172>(INTERFACE);
        STAGE[172].lose_output_by(TAKEN_OVER);
        if confirmed {
            wait_for_voice::<172>(&told);
        } else {
            let muted = told.recv_timeout(Duration::from_secs(5));
            assert_eq!(muted, Ok(Err(Refusal::Output(OutputKind::Usb))));
            thread::sleep(SOME_ROUTE_READS);
            assert!(!hears::<172>(), "it opened with the microphone");
            assert_eq!(mouths::<172>(), (0, 0));
        }
        assert_eq!(openings::<172>() - before, 1, "the output opened again");
        change_output::<172>(TAKEN_OVER, SPEAKER);
        assert!(!hears::<172>(), "the speaker opened with the microphone");
        assert!(gone.try_recv().is_err(), "the voice was told as lost");
    }
}

fn ask_for_the_voice<const N: usize>(
    studio: &Studio<N>,
    asked: MonitoringRequest,
) -> OpenedMonitoring {
    let opened = studio.native.monitoring().open::<Mouth<N>>(asked);
    opened.expect("the voice is not refused")
}

#[test]
fn awaits_a_microphone_changed_on_the_speaker_before_the_headphones_come() {
    STAGE[173].one_unit.store(true, SeqCst);
    put_on::<173>(SPEAKER);
    let studio = Studio::<173>::open();
    let current = Arc::new(Mutex::new(OutputKind::Speaker));
    open_on_the_speaker(&studio, Some(&current));
    let read = Arc::clone(&current);
    let muted = ask_for_the_voice(
        &studio,
        MonitoringRequest {
            device_id: Some(CHOSEN_MICROPHONE.to_owned()),
            current: Some(Box::new(move || Some(*held(&read)))),
            ..request(2_000.0, mpsc::channel().0, mpsc::channel().0)
        },
    );
    assert_eq!(
        muted,
        OpenedMonitoring::Muted(Refusal::Output(OutputKind::Speaker))
    );
    assert_eq!(
        held(&STAGE[173].unit).voice_device(),
        Some(CHOSEN_MICROPHONE)
    );
    thread::sleep(SOME_ROUTE_READS);
    assert_eq!(openings::<173>(), 0, "the output opened on the speaker");
    put_on::<173>(WIRED);
    *held(&current) = OutputKind::Wired;
    wait_for_sound::<173>();
    assert_eq!(openings::<173>(), 1, "the output opened again");
}

#[test]
fn opens_the_voice_anew_in_playing_headphones_without_another_opening() {
    interface_with_headphones(&STAGE[174]);
    STAGE[174].singer.store(true, SeqCst);
    let studio = play_on_the_speaker_of_one_unit::<174>();
    for headphones in [WIRED, INTERFACE] {
        let (_, told) = await_the_voice(&studio, true);
        put_on::<174>(headphones);
        STAGE[174].lose_output_by(TAKEN_OVER);
        wait_for_voice::<174>(&told);
        let before = openings::<174>();
        let monitoring = studio.native.monitoring();
        monitoring.close().expect("it closes");
        let heard = ask_for_the_voice(
            &studio,
            MonitoringRequest {
                output_correction_frames: Some(48.0),
                ..request(2_000.0, mpsc::channel().0, mpsc::channel().0)
            },
        );
        assert!(matches!(heard, OpenedMonitoring::Heard { .. }), "{heard:?}");
        wait_for_sound::<174>();
        assert_eq!(openings::<174>(), before, "the output opened again");
        change_output::<174>(TAKEN_OVER, SPEAKER);
    }
    assert!(held(&studio.page.closures).is_empty(), "the song stopped");
}
