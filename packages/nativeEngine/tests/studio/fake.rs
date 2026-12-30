use std::{
    f32::consts::TAU,
    iter,
    num::NonZeroI32,
    sync::{
        Arc, LazyLock, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicI32, AtomicI64, AtomicU32, AtomicU64, Ordering::SeqCst},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use musetric_dsp::{
    BoxedError,
    join::{self, FADE},
    player::{PlayerCommandKind, PlayerEventKind, words},
    render::STEM_COUNT,
};
use musetric_native_engine::{
    calibration::Notice,
    capture::{Captured, Moment, Read, Reader, Run},
    input::{GrantedInput, Input, InputRequest, OpenedInput, Phone},
    messenger::{Clock, Page},
    native::{Mount, Native, StemLayout},
    output::{AudioThread, Failure, Granted, Output, Position, VolumeTurn},
    pages::{Blob, Masters},
    remote::Card,
    route::{DeviceChange, RouteChange},
    take::{TakeReport, TakeStore},
    unit_input::{Ear as UnitEar, UnitInput, Wanted},
};

use crate::monitoring::kind_of;

const STAGES: usize = 209;
const SLOW_REOPENING: usize = 107;
const TURN_LEAD_FRAMES: f64 = 624.0;
const LONGEST_HOLD: Duration = Duration::from_secs(10);
const LAST_CLOCKS: usize = 6;
const LONGEST_STALL_AFTER_CLOSING: Duration = Duration::from_secs(1);
const LONGEST_CATCH_UP: Duration = Duration::from_millis(50);

const fn rest_of(stage: usize) -> Option<Duration> {
    match stage {
        89 | 113 | 157 | 159 | 161 => Some(Duration::from_millis(200)),
        90 | 102..=104 | 154 | 156 | 158 | 160 | 162 | 163 | 165 | 166 | 173 | 175..=195 | 197 => {
            Some(Duration::ZERO)
        }
        _ => None,
    }
}

pub(crate) const MICROPHONE: u64 = 1;
pub(crate) const BURST: i64 = 96;
const BURST_TIME: Duration = Duration::from_micros(BURST.unsigned_abs() * 1_000 / 48);
pub(crate) const OUTPUT_LAG: i64 = 1_440;
pub(crate) const UNTOLD: i32 = 48;
const INPUT_LAG: i64 = 576;
pub(crate) const MARGIN: i64 = 7_200;
const FIRST_FRAME: i64 = 1_000_000_000;
const FIRST_RUN: Run = Run::first(48_000);
const NEXT_RUN: Run = Run {
    number: 1,
    ..FIRST_RUN
};
const SONG_FRAMES: f64 = 4_800_000.0;
const STANDSTILL: Duration = Duration::from_mins(2);
const ROUND: Duration = Duration::from_millis(20);
pub(crate) const CODE: f32 = 1.0 / 8_388_608.0;
const SUNG: f32 = 0.01;
const ROOM_FRAMES: i64 = 240_000;
pub(crate) const UNPLUGGED: NonZeroI32 = NonZeroI32::new(-899).unwrap();
pub(crate) const GONE: NonZeroI32 = NonZeroI32::new(-900).unwrap();
pub(crate) const TAKEN_OVER: NonZeroI32 = NonZeroI32::new(-901).unwrap();
pub(crate) const HEADPHONES: i64 = 3;
const HEARS: NonZeroI32 = NonZeroI32::new(-902).unwrap();
const UNHEARD: NonZeroI32 = NonZeroI32::new(-903).unwrap();
pub(crate) const BUILT_IN_SPEAKER: i64 = 4;
const BUILT_IN_MICROPHONE: &str = "8";

pub(crate) struct Stage {
    taken: AtomicBool,
    log: Mutex<Vec<&'static str>>,
    pub(crate) failure: Mutex<Option<Failure>>,
    written: AtomicI64,
    read_to: AtomicI64,
    ends_at: AtomicI64,
    turns_at: AtomicI64,
    pub(crate) refused: AtomicBool,
    pub(crate) unplaced: AtomicBool,
    pub(crate) deaf: AtomicBool,
    pub(crate) silent_output: AtomicBool,
    pub(crate) standing: AtomicBool,
    pub(crate) turn_bursts: AtomicU64,
    pub(crate) slower: AtomicI64,
    pub(crate) skipped: AtomicI64,
    pub(crate) underruns: AtomicI32,
    pub(crate) echo: AtomicI64,
    pub(crate) sung: AtomicBool,
    pub(crate) singer: AtomicBool,
    pub(crate) coupling: AtomicU32,
    room: AtomicU32,
    pub(crate) hiss: AtomicU32,
    played: Mutex<Vec<f32>>,
    pub(crate) output_failure: Mutex<Option<Failure>>,
    pub(crate) output_device: AtomicI64,
    pub(crate) nameless_output: AtomicBool,
    pub(crate) reopens_output: AtomicBool,
    pub(crate) openings: Mutex<Vec<usize>>,
    origins: Mutex<Vec<i64>>,
    pub(crate) opening_losses: Mutex<Vec<NonZeroI32>>,
    pub(crate) opening_held: AtomicBool,
    pub(crate) clock_runs_while_held: AtomicBool,
    pub(crate) stalls_after_closing: AtomicBool,
    pub(crate) frames_to_close: AtomicI64,
    pub(crate) late_at_turn: AtomicU64,
    pub(crate) opening_refused: AtomicBool,
    pub(crate) plays_meanwhile: AtomicBool,
    playing_meanwhile: Mutex<Option<AudioThread>>,
    pub(crate) fast_failure: Mutex<Option<Failure>>,
    pub(crate) fast_refused: AtomicBool,
    pub(crate) fast_behind: AtomicI64,
    pub(crate) behind_opens: AtomicI64,
    pub(crate) untimed: AtomicBool,
    pub(crate) fast_untimed: AtomicBool,
    pub(crate) fast_panics: AtomicBool,
    pub(crate) mouths: AtomicI64,
    pub(crate) held_mouth: AtomicI64,
    pub(crate) looks: AtomicU32,
    pub(crate) song_reaches_microphone: Mutex<Option<bool>>,
    pub(crate) one_unit: AtomicBool,
    pub(crate) unit: Mutex<UnitInput<()>>,
    pub(crate) unit_hears: AtomicBool,
    pub(crate) unit_refuses_input: AtomicBool,
    pub(crate) refusal_held: AtomicBool,
    pub(crate) refusing: AtomicBool,
}

pub(crate) static STAGE: [Stage; STAGES] = [const { Stage::new() }; STAGES];

impl Stage {
    const fn new() -> Self {
        Self {
            taken: AtomicBool::new(false),
            log: Mutex::new(Vec::new()),
            failure: Mutex::new(None),
            written: AtomicI64::new(0),
            read_to: AtomicI64::new(0),
            ends_at: AtomicI64::new(i64::MAX),
            turns_at: AtomicI64::new(i64::MAX),
            refused: AtomicBool::new(false),
            unplaced: AtomicBool::new(false),
            deaf: AtomicBool::new(false),
            silent_output: AtomicBool::new(false),
            standing: AtomicBool::new(false),
            turn_bursts: AtomicU64::new(1),
            slower: AtomicI64::new(0),
            skipped: AtomicI64::new(0),
            underruns: AtomicI32::new(0),
            echo: AtomicI64::new(-1),
            sung: AtomicBool::new(false),
            singer: AtomicBool::new(false),
            coupling: AtomicU32::new(0.25_f32.to_bits()),
            room: AtomicU32::new(0),
            hiss: AtomicU32::new(0),
            played: Mutex::new(Vec::new()),
            output_failure: Mutex::new(None),
            output_device: AtomicI64::new(HEADPHONES),
            nameless_output: AtomicBool::new(false),
            reopens_output: AtomicBool::new(false),
            openings: Mutex::new(Vec::new()),
            origins: Mutex::new(Vec::new()),
            opening_losses: Mutex::new(Vec::new()),
            opening_held: AtomicBool::new(false),
            clock_runs_while_held: AtomicBool::new(false),
            stalls_after_closing: AtomicBool::new(false),
            frames_to_close: AtomicI64::new(0),
            late_at_turn: AtomicU64::new(0),
            opening_refused: AtomicBool::new(false),
            plays_meanwhile: AtomicBool::new(false),
            playing_meanwhile: Mutex::new(None),
            fast_failure: Mutex::new(None),
            fast_refused: AtomicBool::new(false),
            fast_behind: AtomicI64::new(0),
            behind_opens: AtomicI64::new(0),
            untimed: AtomicBool::new(false),
            fast_untimed: AtomicBool::new(false),
            fast_panics: AtomicBool::new(false),
            mouths: AtomicI64::new(0),
            held_mouth: AtomicI64::new(0),
            looks: AtomicU32::new(0),
            song_reaches_microphone: Mutex::new(None),
            one_unit: AtomicBool::new(false),
            unit: Mutex::new(UnitInput::new(HEARS, UNHEARD)),
            unit_hears: AtomicBool::new(false),
            unit_refuses_input: AtomicBool::new(false),
            refusal_held: AtomicBool::new(false),
            refusing: AtomicBool::new(false),
        }
    }

    pub(crate) fn note(&self, what: &'static str) {
        held(&self.log).push(what);
    }

    pub(crate) fn log(&self) -> Vec<&'static str> {
        held(&self.log).clone()
    }

    pub(crate) fn captured(&self) -> i64 {
        (self.written.load(SeqCst) - INPUT_LAG).min(self.ends_at.load(SeqCst))
    }

    pub(crate) fn turn(&self) {
        self.turns_at.store(self.captured() + BURST, SeqCst);
    }

    fn number(&self, frame: i64, origin: i64) -> (Run, i64) {
        let turned = self.turns_at.load(SeqCst);
        if frame < turned {
            (FIRST_RUN, FIRST_FRAME + frame - origin)
        } else {
            (NEXT_RUN, frame - turned)
        }
    }

    pub(crate) fn sound(&self, frame: i64) -> f32 {
        if self.sung.load(SeqCst) {
            let level = if frame / 12_000 % 2 == 0 { 0.04 } else { 0.004 };
            return (level * libm::sin(frame as f64 * 0.043)) as f32;
        }
        let echo = self.echo.load(SeqCst);
        if echo < 0 {
            return frame as f32 * CODE;
        }
        let lag = OUTPUT_LAG + self.slower.load(SeqCst);
        let played = usize::try_from(frame - lag - echo).ok();
        let heard = played.and_then(|at| held(&self.played).get(at).copied());
        let sung = if self.singer.load(SeqCst) {
            SUNG * libm::sinf(TAU * 440.0 * (frame % 48_000) as f32 / 48_000.0)
        } else {
            0.0
        };
        let caught = heard.unwrap_or(0.0) * f32::from_bits(self.coupling.load(SeqCst));
        let loudness = f32::from_bits(self.room.load(SeqCst));
        let room = if loudness > 0.0 {
            loudness * RUMBLE[frame.rem_euclid(ROOM_FRAMES) as usize]
        } else {
            0.0
        };
        let hiss = f32::from_bits(self.hiss.load(SeqCst)) * noise_at(frame);
        caught + sung + room + hiss
    }

    pub(crate) fn rumble(&self, loudness: f32) {
        LazyLock::force(&RUMBLE);
        self.room.store(loudness.to_bits(), SeqCst);
    }

    pub(crate) fn loudest_since(&self, frame: usize) -> f32 {
        let played = held(&self.played);
        played[frame..].iter().copied().fold(0.0, f32::max)
    }

    pub(crate) fn played_frames(&self) -> usize {
        held(&self.played).len()
    }

    pub(crate) fn written_frames(&self) -> i64 {
        self.written.load(SeqCst)
    }

    pub(crate) fn played_since(&self, frame: usize) -> Vec<f32> {
        held(&self.played)[frame..].to_vec()
    }

    pub(crate) fn lose_output(&self) {
        self.lose_output_by(UNPLUGGED);
    }

    pub(crate) fn lose_output_by(&self, code: NonZeroI32) {
        if let Some(failure) = held(&self.output_failure).as_ref() {
            failure.report(code);
        }
    }

    pub(crate) fn is_deaf(&self) -> bool {
        self.one_unit.load(SeqCst) && !self.unit_hears.load(SeqCst)
    }

    fn open_unit(&self, failure: &Failure) -> Result<(), String> {
        if !self.one_unit.load(SeqCst) {
            return Ok(());
        }
        let device = self.output_device.load(SeqCst).to_string();
        let kind = kind_of(&device).expect("a unit plays to an output of a known kind");
        let mut unit = held(&self.unit);
        let hears = unit.open(kind, failure.clone()) != Wanted::Nothing;
        drop(unit);
        if hears && self.unit_refuses_input.load(SeqCst) {
            let held_since = Instant::now();
            self.refusing.store(true, SeqCst);
            while self.refusal_held.load(SeqCst) && held_since.elapsed() < LONGEST_HOLD {
                thread::sleep(Duration::from_millis(1));
            }
            held(&self.unit).fail_opening(true);
            return Err("the unit does not start with its input".to_owned());
        }
        self.unit_hears.store(hears, SeqCst);
        Ok(())
    }

    fn close_unit(&self) {
        self.unit_hears.store(false, SeqCst);
        held(&self.unit).close();
    }

    pub(crate) fn unplug(&self) -> i64 {
        let last = self.captured();
        self.ends_at.store(last, SeqCst);
        last
    }
}

pub(crate) fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock()
        .expect("nothing panicked while it held the lock")
}

fn noise_at(frame: i64) -> f32 {
    let mixed = (frame.unsigned_abs() + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    let scattered = (mixed ^ (mixed >> 29)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    f32::from((scattered >> 48) as u16) / 32_768.0 - 1.0
}

static RUMBLE: LazyLock<Vec<f32>> = LazyLock::new(|| {
    let mut slow = [0.0_f32; 4];
    let noise: Vec<f32> = (0..ROOM_FRAMES)
        .map(|frame| {
            let white = noise_at(frame);
            slow[0] = 0.997_65 * slow[0] + white * 0.099_046;
            slow[1] = 0.963 * slow[1] + white * 0.296_516_4;
            slow[2] = 0.57 * slow[2] + white * 1.052_691_3;
            slow[3] = 0.995 * slow[3] + white * 0.2;
            slow.iter().sum::<f32>() + white * 0.184_8
        })
        .collect();
    let power = noise.iter().map(|sample| sample * sample).sum::<f32>() / ROOM_FRAMES as f32;
    noise.iter().map(|sample| sample / power.sqrt()).collect()
});

pub(crate) fn nanos_at(frame: i64) -> i64 {
    1_000_000_000 + frame * 1_000_000 / 48
}

pub(crate) fn frame_at(nanos: i64) -> f64 {
    (nanos - 1_000_000_000) as f64 * 48.0 / 1_000_000.0
}

pub(crate) fn wait_for_opening<const N: usize>(count: usize) {
    wait_for("the next opening", || {
        (held(&STAGE[N].openings).len() == count).then_some(())
    });
}

pub(crate) fn move_the_output_by<const N: usize>(code: NonZeroI32, device: i64) {
    STAGE[N].output_device.store(device, SeqCst);
    let count = held(&STAGE[N].openings).len();
    STAGE[N].lose_output_by(code);
    wait_for_opening::<N>(count + 1);
    thread::sleep(Duration::from_millis(100));
}

pub(crate) fn wait_for_the_microphone_to_follow_the_output<const N: usize>(studio: &Studio<N>) {
    for _ in 0..2 {
        let newest = nanos_at(STAGE[N].written_frames() + OUTPUT_LAG);
        wait_for("a newer clock", || {
            held(&studio.page.clock).filter(|clock| clock.nanos > newest)
        });
        let looks = STAGE[N].looks.load(SeqCst);
        wait_for("the microphone to read the clock", || {
            (STAGE[N].looks.load(SeqCst) >= looks + 2).then_some(())
        });
    }
}

pub(crate) fn wait_for<T>(what: &str, find: impl Fn() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    wait_while(what, || Instant::now() < deadline, find)
}

pub(crate) fn wait_in_song<T>(
    stage: &Stage,
    frames: usize,
    what: &str,
    find: impl Fn() -> Option<T>,
) -> T {
    let last = stage.played_frames() + frames;
    let standstill = Instant::now() + STANDSTILL;
    wait_while(
        what,
        || stage.played_frames() < last && Instant::now() < standstill,
        find,
    )
}

fn wait_while<T>(what: &str, waits: impl Fn() -> bool, find: impl Fn() -> Option<T>) -> T {
    iter::repeat_with(|| {
        thread::sleep(Duration::from_millis(1));
        let on = waits();
        (on, find())
    })
    .take_while(|(on, found)| *on || found.is_some())
    .find_map(|(_, found)| found)
    .unwrap_or_else(|| panic!("{what} never came"))
}

pub(crate) struct Rounds(Arc<AtomicU32>);

impl Rounds {
    pub(crate) fn start() -> Self {
        let rounds = Arc::new(AtomicU32::new(0));
        let counted = Arc::downgrade(&rounds);
        thread::spawn(move || {
            iter::repeat_with(|| thread::sleep(ROUND))
                .map_while(|()| counted.upgrade())
                .for_each(|found| {
                    found.fetch_add(1, SeqCst);
                });
        });
        Self(rounds)
    }

    pub(crate) fn passed(&self) -> u32 {
        self.0.load(SeqCst)
    }
}

fn sound_burst(stage: &Stage, audio: &AudioThread, lost: bool) {
    let mut samples = [0.0; 2 * BURST as usize];
    audio.render(&mut samples);
    if lost {
        samples.fill(0.0);
    }
    held(&stage.played).extend(samples.iter().step_by(2));
    stage.written.fetch_add(BURST, SeqCst);
}

#[derive(PartialEq, Eq)]
enum Delivery {
    OnTime,
    Late,
    Starved,
}

struct SpeakerClock {
    audio: AudioThread,
    due: Instant,
    delivery: Delivery,
    underruns: i32,
}

impl SpeakerClock {
    fn keep_time(&mut self, stage: &Stage) {
        let now = Instant::now();
        if stage.standing.load(SeqCst) {
            self.due = now;
            self.delivery = Delivery::OnTime;
            return;
        }
        if self.delivery == Delivery::OnTime
            && now.saturating_duration_since(self.due) <= LONGEST_CATCH_UP
        {
            return;
        }
        let until = now.min(self.due + LONGEST_CATCH_UP);
        while self.due + BURST_TIME <= until {
            let lost = stage.turn_bursts.load(SeqCst) == 0;
            if lost && self.delivery != Delivery::Starved {
                self.underruns += 1;
            }
            self.delivery = if lost {
                Delivery::Starved
            } else {
                Delivery::Late
            };
            sound_burst(stage, &self.audio, lost);
            self.due += BURST_TIME;
        }
    }

    fn turn(&mut self, stage: &Stage) -> Duration {
        self.keep_time(stage);
        if self.delivery != Delivery::OnTime && self.due.elapsed() >= BURST_TIME {
            return Duration::ZERO;
        }
        let bursts = stage.turn_bursts.load(SeqCst);
        if bursts == 0 {
            return BURST_TIME;
        }
        self.delivery = Delivery::OnTime;
        if !stage.standing.load(SeqCst) {
            (0..bursts).for_each(|_| sound_burst(stage, &self.audio, false));
        }
        self.due += BURST_TIME * u32::try_from(bursts).expect("a turn writes few bursts");
        self.due.saturating_duration_since(Instant::now())
    }
}

fn play(stage: &Stage, clock: &Mutex<SpeakerClock>, stopped: &AtomicBool) {
    while !stopped.load(SeqCst) {
        let wait = held(clock).turn(stage);
        thread::sleep(wait);
    }
}

struct Speaker<const N: usize> {
    granted: Granted,
    origin: i64,
    clock: Arc<Mutex<SpeakerClock>>,
    stopped: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl<const N: usize> Output for Speaker<N> {
    type Attempt = ();

    const ATTEMPTS: &'static [()] = &[()];

    const REST: Option<Duration> = rest_of(N);

    const VOLUME_TURN: Option<VolumeTurn> = Some(VolumeTurn::OverWritten(TURN_LEAD_FRAMES));

    fn clock_nanos() -> i64 {
        nanos_at(STAGE[N].written.load(SeqCst))
    }

    fn open((): (), _: Option<&str>, audio: AudioThread, failure: Failure) -> Result<Self, String> {
        *held(&STAGE[N].output_failure) = Some(failure.clone());
        held(&STAGE[N].openings).push(STAGE[N].played_frames());
        let held_since = Instant::now();
        let written_before = STAGE[N].written.load(SeqCst);
        while STAGE[N].opening_held.load(SeqCst) && held_since.elapsed() < LONGEST_HOLD {
            thread::sleep(Duration::from_millis(1));
            if STAGE[N].clock_runs_while_held.load(SeqCst) {
                let micros = i64::try_from(held_since.elapsed().as_micros());
                let passed = micros.expect("a hold is short") * 48 / 1_000;
                STAGE[N].written.store(written_before + passed, SeqCst);
            }
        }
        if STAGE[N].opening_refused.load(SeqCst) {
            STAGE[N].written.fetch_add(20 * BURST, SeqCst);
            thread::sleep(Duration::from_millis(20));
            return Err("the speaker does not open".to_owned());
        }
        STAGE[N].open_unit(&failure)?;
        for code in held(&STAGE[N].opening_losses).drain(..) {
            failure.report(code);
        }
        if STAGE[N].plays_meanwhile.swap(false, SeqCst) {
            STAGE[N].written.fetch_add(20 * BURST, SeqCst);
            *held(&STAGE[N].playing_meanwhile) = Some(audio.clone());
        }
        let origin = STAGE[N].written.load(SeqCst);
        held(&STAGE[N].origins).push(origin);
        sound_burst(&STAGE[N], &audio, false);
        let clock = Arc::new(Mutex::new(SpeakerClock {
            audio,
            due: Instant::now(),
            delivery: Delivery::OnTime,
            underruns: 0,
        }));
        let playing = Arc::clone(&clock);
        let stopped = Arc::new(AtomicBool::new(false));
        let stops = Arc::clone(&stopped);
        let thread = thread::spawn(move || play(&STAGE[N], &playing, &stops));
        Ok(Self {
            granted: Granted {
                path: "speaker".to_owned(),
                device_id: (!STAGE[N].nameless_output.load(SeqCst))
                    .then(|| STAGE[N].output_device.load(SeqCst).to_string()),
                burst_frames: BURST as i32,
                buffer_frames: BURST as i32,
                capacity_frames: BURST as i32,
                untold_frames: UNTOLD,
                processed: false,
            },
            origin,
            clock,
            stopped,
            thread: Some(thread),
        })
    }

    fn describe_failure(code: NonZeroI32) -> String {
        format!("the speaker failed with {code}")
    }

    fn end_take() {
        held(&STAGE[N].unit).end_take();
    }

    fn reopens(code: NonZeroI32) -> bool {
        code == HEARS
    }

    fn change(&self, code: NonZeroI32) -> DeviceChange {
        match code {
            GONE => DeviceChange::Gone,
            TAKEN_OVER => DeviceChange::TakenOver,
            _ => DeviceChange::Unknown,
        }
    }

    fn granted(&self) -> &Granted {
        &self.granted
    }

    fn is_built_in_speaker(&self) -> bool {
        self.granted.device_id == Some(BUILT_IN_SPEAKER.to_string())
    }

    fn position(&self) -> Option<Position> {
        held(&self.clock).keep_time(&STAGE[N]);
        let written = STAGE[N].written.load(SeqCst);
        let lag = OUTPUT_LAG + STAGE[N].slower.load(SeqCst);
        (!STAGE[N].silent_output.load(SeqCst)).then(|| Position {
            frame: written - BURST - self.origin,
            nanos: nanos_at(written - BURST + lag),
            written: written - self.origin,
            written_nanos: nanos_at(written),
        })
    }

    fn underruns(&self) -> i32 {
        STAGE[N].underruns.load(SeqCst) + held(&self.clock).underruns
    }

    fn widen(&mut self) -> Result<(), String> {
        Ok(())
    }
}

impl<const N: usize> Drop for Speaker<N> {
    fn drop(&mut self) {
        self.stopped.store(true, SeqCst);
        if let Some(thread) = self.thread.take() {
            thread.join().ok();
        }
        STAGE[N].close_unit();
        let passed = STAGE[N].frames_to_close.load(SeqCst);
        STAGE[N].written.fetch_add(passed, SeqCst);
        STAGE[N].note("speaker closed");
        let stalled = Instant::now();
        while STAGE[N].stalls_after_closing.load(SeqCst)
            && !STAGE[N].log().contains(&"microphone opened")
            && stalled.elapsed() < LONGEST_STALL_AFTER_CLOSING
        {
            thread::sleep(Duration::from_millis(1));
        }
    }
}

pub(crate) struct Ear<const N: usize> {
    origin: i64,
    next: i64,
}

impl<const N: usize> Reader for Ear<N> {
    fn read(&mut self, samples: &mut [f32]) -> Read {
        if let Some(audio) = held(&STAGE[N].playing_meanwhile).take() {
            (0..4).for_each(|_| sound_burst(&STAGE[N], &audio, false));
        }
        self.next += STAGE[N].skipped.swap(0, SeqCst);
        let from = self.next;
        let deaf = STAGE[N].deaf.load(SeqCst) || STAGE[N].is_deaf();
        let turned = STAGE[N].turns_at.load(SeqCst);
        let given = STAGE[N].captured();
        let until = if from < turned {
            given.min(turned)
        } else {
            given
        };
        let frames = if deaf { 0 } else { until - from };
        let count = samples
            .iter_mut()
            .zip(0..frames)
            .map(|(sample, offset)| *sample = STAGE[N].sound(from + offset))
            .count();
        self.next += count as i64;
        if N == SLOW_REOPENING && count > 0 {
            STAGE[N].read_to.store(self.next, SeqCst);
        }
        let (run, frame) = STAGE[N].number(from, self.origin);
        Read { run, frame, count }
    }
}

impl<const N: usize> Drop for Ear<N> {
    fn drop(&mut self) {
        STAGE[N].note("reader freed");
    }
}

pub(crate) struct Plug<const N: usize> {
    granted: GrantedInput,
    origin: i64,
    joined: Option<Arc<()>>,
}

impl<const N: usize> Input for Plug<N> {
    type Reader = Ear<N>;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, Ear<N>), String> {
        if STAGE[N].refused.load(SeqCst) {
            return Err("the microphone is taken".to_owned());
        }
        let joined = STAGE[N].one_unit.load(SeqCst).then(|| Arc::new(()));
        if let Some(heard) = &joined {
            held(&STAGE[N].unit).join(Arc::clone(heard), UnitEar::Take)?;
        }
        STAGE[N].note("microphone opened");
        *held(&STAGE[N].failure) = Some(failure);
        if STAGE[N].reopens_output.load(SeqCst) {
            STAGE[N].lose_output();
        }
        let origin = STAGE[N].captured();
        let plug = Self {
            granted: GrantedInput {
                path: "ear".to_owned(),
                device_id: device_id.unwrap_or("default").to_owned(),
                sample_rate: FIRST_RUN.rate,
                burst_frames: 960,
                capacity_frames: 24_000,
            },
            origin,
            joined,
        };
        let ear = Ear {
            origin,
            next: origin,
        };
        Ok((plug, ear))
    }

    fn describe_failure(code: NonZeroI32) -> String {
        format!("the microphone is gone with {code}")
    }

    fn change(&self, code: NonZeroI32) -> DeviceChange {
        match code {
            GONE => DeviceChange::Gone,
            _ => DeviceChange::Unknown,
        }
    }

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    fn is_built_in(&self) -> bool {
        self.granted.device_id == BUILT_IN_MICROPHONE
    }

    fn position(&self) -> Option<Captured> {
        STAGE[N].looks.fetch_add(1, SeqCst);
        if STAGE[N].captured() >= STAGE[N].turns_at.load(SeqCst) {
            let late = STAGE[N].late_at_turn.swap(0, SeqCst);
            thread::sleep(Duration::from_millis(late));
        }
        let captured = STAGE[N].captured();
        let (run, frame) = STAGE[N].number(captured, self.origin);
        let unplaced = STAGE[N].unplaced.load(SeqCst) || STAGE[N].is_deaf();
        (!unplaced).then(|| Captured {
            run,
            moment: Moment {
                frame: frame as f64,
                nanos: nanos_at(captured),
            },
        })
    }

    fn overruns(&self) -> i32 {
        0
    }
}

impl<const N: usize> Drop for Plug<N> {
    fn drop(&mut self) {
        if let Some(heard) = &self.joined {
            held(&STAGE[N].unit).leave(heard);
        }
        STAGE[N].note("microphone closed");
    }
}

fn answer_until(over: &AtomicBool, native: &Native, page: &Listener) {
    while !over.load(SeqCst) {
        native.answer(page.asked.load(SeqCst));
        thread::sleep(Duration::from_millis(50));
    }
}

struct Over<'a>(&'a AtomicBool);

impl Drop for Over<'_> {
    fn drop(&mut self) {
        self.0.store(true, SeqCst);
    }
}

struct Silence;

impl Masters for Silence {
    fn read(&self, _: &Blob, _: u64, _: Option<u64>) -> Result<Vec<u8>, BoxedError> {
        Err("the song has no sound".into())
    }
}

#[derive(Default)]
pub(crate) struct Listener {
    words: Mutex<Vec<f64>>,
    pub(crate) asked: AtomicU64,
    pub(crate) failures: Mutex<Vec<String>>,
    pub(crate) reports: Mutex<Vec<String>>,
    pub(crate) closures: Mutex<Vec<String>>,
    pub(crate) route: Mutex<Vec<RouteChange>>,
    pub(crate) levels: Mutex<Vec<f64>>,
    pub(crate) notices: Mutex<Vec<Notice>>,
    pub(crate) heard_through: Mutex<Option<f64>>,
    pub(crate) clock: Mutex<Option<Clock>>,
    last_clocks: Mutex<Vec<Clock>>,
    pub(crate) tapped_input: Mutex<Vec<Vec<u8>>>,
}

impl Page for Listener {
    fn events(&self, posted: &[f64]) {
        held(&self.words).extend_from_slice(posted);
    }

    fn failed(&self, reason: &str) {
        held(&self.failures).push(reason.to_owned());
    }

    fn clock(&self, clock: &Clock) {
        *held(&self.clock) = Some(*clock);
        let mut last = held(&self.last_clocks);
        last.push(*clock);
        let told = last.len();
        last.drain(..told.saturating_sub(LAST_CLOCKS));
    }

    fn reopened(&self, report: &str) {
        held(&self.reports).push(report.to_owned());
    }

    fn closed(&self, reason: &str) {
        held(&self.closures).push(reason.to_owned());
    }

    fn route_changed(&self, change: RouteChange) {
        held(&self.route).push(change);
    }

    fn ask(&self, number: u64) {
        self.asked.store(number, SeqCst);
    }

    fn input_level(&self, level: f64) {
        held(&self.levels).push(level);
    }

    fn calibrated(&self, notice: &Notice, latency_frames: Option<f64>) {
        held(&self.notices).push(notice.clone());
        *held(&self.heard_through) = latency_frames;
    }

    fn heard(&self, chunk: &[u8]) {
        held(&self.tapped_input).push(chunk.to_vec());
    }
}

pub(crate) struct Chunk {
    pub(crate) start_frame: u32,
    pub(crate) offset: u32,
    pub(crate) samples: Vec<f32>,
}

#[derive(Default)]
pub(crate) struct Shelf {
    pub(crate) chunks: Mutex<Vec<Chunk>>,
    pub(crate) played: Mutex<Vec<Chunk>>,
    pub(crate) unstored: AtomicU64,
    pub(crate) shut: AtomicBool,
    pub(crate) read_at_finish: AtomicI64,
    pub(crate) sent_to: AtomicU64,
    report: Mutex<Option<TakeReport>>,
}

impl Shelf {
    pub(crate) fn report(&self) -> TakeReport {
        wait_for("the end of the take", || held(&self.report).clone())
    }

    pub(crate) fn is_finished(&self) -> bool {
        held(&self.report).is_some()
    }

    pub(crate) fn frames(&self) -> usize {
        held(&self.chunks)
            .iter()
            .map(|chunk| chunk.samples.len())
            .sum()
    }

    pub(crate) fn wait_for_frames(&self, frames: usize) {
        let wanted = self.frames() + frames;
        wait_for("the sound of the take", || {
            (self.frames() >= wanted).then_some(())
        });
    }

    pub(crate) fn last_captured(&self) -> f64 {
        let chunks = held(&self.chunks);
        let samples = chunks.iter().flat_map(|chunk| &chunk.samples).copied();
        f64::from(samples.fold(0.0, f32::max)) / f64::from(CODE)
    }

    pub(crate) fn last_sung_through_its_closing_fall(&self) -> f64 {
        let chunks = held(&self.chunks);
        let mut samples: Vec<f32> = chunks
            .iter()
            .flat_map(|chunk| chunk.samples.iter().copied())
            .collect();
        let mut fall = vec![1.0; FADE.min(samples.len())];
        join::fall(&mut fall);
        let start = samples.len() - fall.len();
        for (sample, gain) in samples[start..].iter_mut().zip(fall) {
            *sample /= gain;
        }
        f64::from(samples.into_iter().fold(0.0, f32::max)) / f64::from(CODE)
    }
}

struct Kept<const N: usize>(Arc<Shelf>);

impl<const N: usize> TakeStore for Kept<N> {
    fn write(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        assert!(!self.0.is_finished(), "a finished take takes no sound");
        if N == SLOW_REOPENING {
            let end = u64::from(start_frame) + u64::from(offset) + samples.len() as u64;
            self.0.sent_to.store(end, SeqCst);
        }
        held(&self.0.chunks).push(Chunk {
            start_frame,
            offset,
            samples,
        });
    }

    fn write_played(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        assert!(!self.0.is_finished(), "a finished take keeps no song");
        held(&self.0.played).push(Chunk {
            start_frame,
            offset,
            samples,
        });
    }

    fn unstored_frames(&self) -> u64 {
        self.0.unstored.load(SeqCst)
    }

    fn is_open(&self) -> bool {
        !self.0.shut.load(SeqCst)
    }

    fn finish(self: Box<Self>, report: TakeReport) {
        if N == SLOW_REOPENING {
            self.0
                .read_at_finish
                .store(STAGE[N].read_to.load(SeqCst), SeqCst);
        }
        let before = held(&self.0.report).replace(report);
        assert!(before.is_none(), "a take ends once");
    }
}

pub(crate) struct TappedInput {
    pub(crate) stamped: f64,
    pub(crate) samples: Vec<f32>,
}

impl TappedInput {
    fn of(chunk: &[u8]) -> Self {
        let (header, sound) = chunk.split_at(32);
        let captured_ms = f64::from_le_bytes(header.as_chunks::<8>().0[1]);
        let samples = sound.as_chunks::<4>().0;
        Self {
            stamped: frame_at((captured_ms * 1e6).round() as i64),
            samples: samples.iter().copied().map(f32::from_le_bytes).collect(),
        }
    }
}

pub(crate) struct Studio<const N: usize> {
    pub(crate) native: Native,
    pub(crate) page: Arc<Listener>,
    pub(crate) lost: mpsc::Receiver<String>,
    losing: mpsc::Sender<String>,
    pub(crate) moved: mpsc::Receiver<f64>,
    moving: mpsc::Sender<f64>,
}

impl<const N: usize> Studio<N> {
    pub(crate) fn open() -> Self {
        Self::open_with(Arc::new(Silence), None)
    }

    pub(crate) fn open_with(masters: Arc<dyn Masters>, card: Option<Arc<dyn Card>>) -> Self {
        assert!(
            !STAGE[N].taken.swap(true, SeqCst),
            "another test took stage {N}: give this one a stage of its own"
        );
        let page = Arc::new(Listener::default());
        let posted = Arc::clone(&page) as Arc<dyn Page>;
        let native =
            Native::start::<Speaker<N>>(masters, posted, card, None).expect("the speaker opens");
        let (losing, lost) = mpsc::channel();
        let (moving, moved) = mpsc::channel();
        Self {
            native,
            page,
            lost,
            losing,
            moved,
            moving,
        }
    }

    pub(crate) fn request(&self) -> InputRequest {
        let losing = self.losing.clone();
        let moving = self.moving.clone();
        InputRequest {
            number: MICROPHONE,
            device_id: Some("7".to_owned()),
            phone: None,
            moved: Box::new(move |latency_frames| {
                moving.send(latency_frames).ok();
            }),
            lost: Box::new(move |reason| {
                STAGE[N].note("told");
                losing.send(reason.to_owned()).ok();
            }),
        }
    }

    pub(crate) fn answering<T>(&self, act: impl FnOnce() -> T) -> T {
        let over = AtomicBool::new(false);
        let (native, page) = (&self.native, &self.page);
        thread::scope(|scope| {
            scope.spawn(|| answer_until(&over, native, page));
            let _over = Over(&over);
            act()
        })
    }

    pub(crate) fn listen(&self) -> Result<OpenedInput, String> {
        self.native.microphone().open::<Plug<N>>(self.request())
    }

    pub(crate) fn listen_to_the_built_in(&self) -> OpenedInput {
        let request = InputRequest {
            device_id: Some(BUILT_IN_MICROPHONE.to_owned()),
            ..self.request()
        };
        let microphone = self.native.microphone();
        microphone
            .open::<Plug<N>>(request)
            .expect("the microphone opens")
    }

    pub(crate) fn listen_on_a_phone(&self, built_in: &str) -> OpenedInput {
        let request = InputRequest {
            phone: Some(Phone {
                model: "any phone".to_owned(),
                built_in_ids: vec![built_in.to_owned()],
            }),
            ..self.request()
        };
        let microphone = self.native.microphone();
        microphone
            .open::<Plug<N>>(request)
            .expect("the microphone opens")
    }

    pub(crate) fn send(&self, kind: PlayerCommandKind, fields: &[f64]) -> Result<(), String> {
        let mut command = vec![f64::from(kind as u8)];
        command.extend_from_slice(fields);
        self.native.command(&command)
    }

    pub(crate) fn start(&self, latency_frames: f64, store: &Arc<Shelf>) -> Result<(), String> {
        self.sing(
            latency_frames,
            [0.0, 0.0],
            Box::new(Kept::<N>(Arc::clone(store))),
        )
    }

    pub(crate) fn sing(
        &self,
        latency_frames: f64,
        [frame, pass]: [f64; 2],
        store: Box<dyn TakeStore>,
    ) -> Result<(), String> {
        let input = latency_frames - OUTPUT_LAG as f64;
        let kind = f64::from(PlayerCommandKind::StartRecording as u8);
        let words = [kind, 0.0, 1.0, latency_frames, input, frame, pass];
        self.native.start_take(&words, |song_reaches_microphone| {
            *held(&STAGE[N].song_reaches_microphone) = Some(song_reaches_microphone);
            Ok(store)
        })
    }

    pub(crate) fn mount(&self) -> Result<(), String> {
        let empty = StemLayout {
            frame_count: 0,
            page_starts: Vec::new(),
        };
        self.native.mount(Mount {
            project: 1,
            frame_count: SONG_FRAMES,
            stems: vec![empty; STEM_COUNT],
            takes: Vec::new(),
            resident_pages: 0,
        })
    }

    pub(crate) fn press_play(&self, latency_frames: f64, pauses: f64) -> Result<(), String> {
        let input = latency_frames - OUTPUT_LAG as f64;
        let play = [1.0, 1.0, latency_frames, input, pauses];
        self.send(PlayerCommandKind::Play, &play)
    }

    pub(crate) fn play(&self, latency_frames: f64) -> Result<(), String> {
        self.mount()?;
        self.press_play(latency_frames, 0.0)
    }

    pub(crate) fn record(&self, latency_frames: f64) -> Result<Arc<Shelf>, String> {
        self.play(latency_frames)?;
        let store = Arc::new(Shelf::default());
        self.start(latency_frames, &store)?;
        Ok(store)
    }

    pub(crate) fn newest_tapped_input(&self) -> Option<TappedInput> {
        held(&self.page.tapped_input)
            .last()
            .map(|chunk| TappedInput::of(chunk))
    }

    pub(crate) fn tapped_input(&self) -> (f64, Vec<f32>) {
        let chunks = held(&self.page.tapped_input);
        let mut tapped = chunks.iter().map(|chunk| TappedInput::of(chunk));
        let TappedInput {
            stamped,
            mut samples,
        } = tapped.next().expect("the input tap sent a chunk");
        for next in tapped {
            let goes_on = stamped + samples.len() as f64;
            assert!(
                (next.stamped - goes_on).abs() < 10.0,
                "the input tap has a hole"
            );
            samples.extend(next.samples);
        }
        (stamped, samples)
    }

    pub(crate) fn expect_no_tapped_input(&self) {
        let count = || held(&self.page.tapped_input).len();
        thread::sleep(Duration::from_millis(50));
        let before = count();
        thread::sleep(Duration::from_millis(100));
        assert_eq!(count(), before, "a closed input tap sends nothing");
    }

    pub(crate) fn events(&self, kind: PlayerEventKind) -> Vec<Vec<f64>> {
        let posted = held(&self.page.words).clone();
        let mut rest = &posted[..];
        let mut found: Vec<Vec<f64>> = Vec::new();
        while let Some(length) = words::event_length(rest) {
            let (event, after) = rest.split_at(length);
            found.push(event.to_vec());
            rest = after;
        }
        found.retain(|event| event[0].total_cmp(&f64::from(kind as u8)).is_eq());
        found
    }

    pub(crate) fn loss(&self) -> String {
        let patience = Duration::from_secs(5);
        self.lost.recv_timeout(patience).expect("the loss is told")
    }
}

pub(crate) fn first_heard<const N: usize>(studio: &Studio<N>) -> f64 {
    let first_sound = first_sound(studio);
    let silent = first_sound - OUTPUT_LAG as f64;
    let bursts = (silent / BURST as f64).round();
    assert!(
        bursts >= 1.0 && (silent - bursts * BURST as f64).abs() < 0.5,
        "the speaker played {silent} frames before the engine's first, not whole silent bursts: {}",
        where_the_first_sound_came_from(studio)
    );
    first_sound + rolled(studio)
}

fn where_the_first_sound_came_from<const N: usize>(studio: &Studio<N>) -> String {
    let origins = held(&STAGE[N].origins).clone();
    let last_origin = origins.last().copied().unwrap_or_default() as f64;
    let clocks = held(&studio.page.last_clocks).clone();
    let told: Vec<String> = clocks
        .iter()
        .map(|clock| {
            let read = frame_at(clock.read_nanos);
            format!(
                "opening {}: heard {} at {}, written {} at {}, so the line puts the speaker's last origin at {}",
                clock.opening,
                clock.frame,
                frame_at(clock.nanos),
                clock.written,
                read,
                clock.written - (read - last_origin),
            )
        })
        .collect();
    format!(
        "the speaker opened {} times, at the written frames {origins:?}; the last clocks the page got: {}",
        origins.len(),
        told.join("; ")
    )
}

pub(crate) fn heard_song<const N: usize>(studio: &Studio<N>) -> f64 {
    first_sound(studio) + rolled(studio)
}

fn first_sound<const N: usize>(studio: &Studio<N>) -> f64 {
    let clock = held(&studio.page.clock).expect("the speaker tells its place");
    frame_at(clock.nanos) - clock.frame
}

fn rolled<const N: usize>(studio: &Studio<N>) -> f64 {
    let lines = studio.events(PlayerEventKind::Playhead);
    let line = lines
        .iter()
        .rev()
        .find(|line| line[6] > 0.0)
        .expect("the song rolls");
    line[4] - line[2]
}

pub(crate) fn laid_frames(chunks: &[Chunk], song: f64) -> Vec<(usize, f64, f64)> {
    let mut laid = Vec::new();
    for chunk in chunks {
        for (index, sample) in chunk.samples.iter().enumerate() {
            let at = chunk.offset as usize + index;
            let heard = song + f64::from(chunk.start_frame) + at as f64;
            laid.push((at, f64::from(*sample) / f64::from(CODE), heard));
        }
    }
    laid
}

pub(crate) fn expect_sung_in_place(song: f64, shelf: &Shelf) {
    let laid = laid_frames(&held(&shelf.chunks), song);
    let length = laid.last().map_or(0, |last| last.0 + 1);
    for (at, captured, heard) in laid {
        if at < FADE || at + FADE >= length {
            continue;
        }
        assert!(
            (captured - heard).abs() < 1.0,
            "sung at {heard}, laid from {captured}, {at} frames into a take of {length}"
        );
    }
}

pub(crate) fn expect_in_place(song: f64, shelf: &Shelf) {
    let faded = u32::try_from(FADE).expect("a fade is short");
    let chunks = held(&shelf.chunks);
    let length = chunks
        .last()
        .map_or(0, |last| last.offset as usize + last.samples.len());
    for chunk in chunks.iter() {
        let unfaded = faded.saturating_sub(chunk.offset);
        let Some(sample) = chunk.samples.get(unfaded as usize) else {
            continue;
        };
        if (chunk.offset + unfaded) as usize + FADE > length {
            continue;
        }
        let laid = f64::from(chunk.start_frame) + f64::from(chunk.offset + unfaded);
        let heard = song + laid;
        let captured = f64::from(*sample) / f64::from(CODE);
        assert!(
            (captured - heard).abs() < 10.0,
            "sung at {heard}, laid from {captured}"
        );
    }
}
