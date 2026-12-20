use std::{
    num::NonZeroI32,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError, TryLockError,
        atomic::{AtomicBool, AtomicI32, AtomicU8, AtomicU32, AtomicU64, Ordering},
    },
    thread::{self, Thread},
    time::{Duration, Instant},
};

use musetric_dsp::player::Load;

use crate::{Callback, callback::Closing, messenger::Clock};

pub const SAMPLE_RATE: u32 = 48_000;
pub const DEFAULT_OUTPUT_CHANGED: &str = "the system's default output changed";
pub const CHANNELS: u32 = 2;

const NANOS_PER_SECOND: f64 = 1_000_000_000.0;
const MOST_LOST_FRAMES: f64 = 60.0 * 48_000.0;
const MOST_HELD_FRAMES: usize = 48_000;
const MOST_CODES: usize = 8;
const LOADS: [Load; 3] = [Load::Idle, Load::Plain, Load::Stretched];
const LOW_BITS: u64 = 0xFFFF_FFFF;

static INPUT_ALLOCATIONS: AtomicU32 = AtomicU32::new(0);

#[cfg(all(any(target_os = "macos", target_os = "ios"), feature = "measure"))]
pub(crate) fn hear_counted(hear: impl FnOnce()) {
    let before = assert_no_alloc::violation_count();
    assert_no_alloc::assert_no_alloc(hear);
    let counted = assert_no_alloc::violation_count() - before;
    INPUT_ALLOCATIONS.fetch_add(counted, Ordering::Relaxed);
}

#[cfg(all(any(target_os = "macos", target_os = "ios"), not(feature = "measure")))]
pub(crate) fn hear_counted(hear: impl FnOnce()) {
    hear();
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of the stream is far below the f64 mantissa"
)]
pub(crate) const fn frames_to_f64(frames: i64) -> f64 {
    frames as f64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of the stream is far below the f64 mantissa"
)]
const fn count_to_f64(frames: u64) -> f64 {
    frames as f64
}

pub(crate) fn nanos_to_frames(nanos: i64) -> f64 {
    frames_to_f64(nanos) * f64::from(SAMPLE_RATE) / NANOS_PER_SECOND
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VolumeTurn {
    OverWritten(f64),
    OverSounding(f64),
}

impl VolumeTurn {
    pub(crate) fn at(self, clock: &Clock, nanos: i64) -> f64 {
        match self {
            Self::OverWritten(lead) => {
                clock.written + nanos_to_frames(nanos - clock.read_nanos) + lead
            }
            Self::OverSounding(lead) => clock.frame + nanos_to_frames(nanos - clock.nanos) + lead,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Granted {
    pub path: String,
    pub device_id: Option<String>,
    pub burst_frames: i32,
    pub buffer_frames: i32,
    pub capacity_frames: i32,
    pub processed: bool,
}

impl Granted {
    #[must_use]
    pub fn wider_buffer(&self) -> Option<i32> {
        let wider = self.buffer_frames + self.burst_frames;
        (wider <= self.capacity_frames).then_some(wider)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Started {
    pub granted: Granted,
    pub opening: u64,
    pub passed: Vec<String>,
}

impl Started {
    #[must_use]
    pub fn describe(&self) -> String {
        let granted = &self.granted;
        let passed = if self.passed.is_empty() {
            String::new()
        } else {
            format!(", after {}", self.passed.join("; "))
        };
        format!(
            "{}, burst {}, buffer {} of {}{passed}",
            granted.path, granted.burst_frames, granted.buffer_frames, granted.capacity_frames
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum OutputChange {
    Gone,
    TakenOver,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Position {
    pub frame: i64,
    pub nanos: i64,
    pub written: i64,
    pub written_nanos: i64,
}

#[derive(Clone)]
pub struct AudioThread {
    callback: Arc<Mutex<Callback>>,
    allocations: Arc<AtomicU32>,
    load: Arc<AtomicU8>,
    turn: Arc<Turn>,
}

#[derive(Clone, Copy, Default)]
pub(crate) struct Entry {
    pub(crate) until: f64,
    pub(crate) delay: f64,
    pub(crate) later: f64,
}

#[derive(Default)]
struct Turn {
    taken: AtomicBool,
    silent: AtomicU32,
    rendered: AtomicU64,
    busy: AtomicU64,
}

impl Turn {
    fn count_busy(&self, frames: u32, rendered: u64) {
        let total = (self.busy.load(Ordering::Relaxed) >> 32) + u64::from(frames);
        self.busy
            .store((total << 32) | (rendered & LOW_BITS), Ordering::Release);
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Busy {
    pub(crate) frames: f64,
    pub(crate) end: f64,
}

impl AudioThread {
    pub(crate) fn new(callback: Callback) -> Self {
        Self {
            callback: Arc::new(Mutex::new(callback)),
            allocations: Arc::default(),
            load: Arc::default(),
            turn: Arc::default(),
        }
    }

    pub(crate) fn next_turn(&self) -> Self {
        Self {
            turn: Arc::default(),
            ..self.clone()
        }
    }

    pub(crate) fn take_turn(&self, look: impl Fn() -> Entry) -> (f64, Entry) {
        let mut callback = self.held_callback();
        pass_until(&mut callback, look().until);
        let entry = look();
        pass_until(&mut callback, entry.until);
        callback.take_output(entry.later);
        self.load.store(callback.load() as u8, Ordering::Relaxed);
        self.turn.taken.store(true, Ordering::Release);
        (callback.delivered(), entry)
    }

    pub(crate) fn leave_turn(&self, stand: Option<f64>) {
        self.turn.taken.store(false, Ordering::Release);
        let mut callback = self.held_callback();
        callback.lose_output(stand);
        callback.take_changes();
    }

    pub(crate) fn rest(&self) -> bool {
        let mut callback = self.held_callback();
        if callback.plays() || callback.has_changes() {
            return false;
        }
        self.turn.taken.store(false, Ordering::Release);
        callback.lose_output(None);
        true
    }

    pub(crate) fn pass_until(&self, until: f64) {
        pass_until(&mut self.held_callback(), until);
    }

    pub(crate) fn close_take(&self) -> Closing {
        self.held_callback().close_take(MOST_HELD_FRAMES)
    }

    pub(crate) fn plays(&self) -> bool {
        self.held_callback().plays()
    }

    pub(crate) fn pause(&self, stand: Option<f64>) {
        let mut callback = self.held_callback();
        callback.pause(stand);
        callback.take_changes();
    }

    pub(crate) fn records(&self) -> bool {
        self.held_callback().records()
    }

    pub(crate) fn take_changes(&self) {
        self.held_callback().take_changes();
    }

    pub(crate) fn has_turn(&self) -> bool {
        self.turn.taken.load(Ordering::Acquire)
    }

    pub(crate) fn silent(&self) -> f64 {
        self.silent_without_turn() + self.busy().frames
    }

    pub(crate) fn silent_without_turn(&self) -> f64 {
        f64::from(self.turn.silent.load(Ordering::Relaxed))
    }

    pub(crate) fn busy(&self) -> Busy {
        let packed = self.turn.busy.load(Ordering::Acquire);
        let rendered = self.turn.rendered.load(Ordering::Acquire);
        let behind = rendered.wrapping_sub(packed) & LOW_BITS;
        Busy {
            frames: count_to_f64(packed >> 32),
            end: count_to_f64(rendered.saturating_sub(behind)),
        }
    }

    #[cfg(feature = "measure")]
    pub fn hold(&self, time: Duration) {
        let held = self.held_callback();
        thread::sleep(time);
        drop(held);
    }

    pub(crate) fn allocations(&self) -> u32 {
        self.allocations.load(Ordering::Relaxed) + INPUT_ALLOCATIONS.load(Ordering::Relaxed)
    }

    pub(crate) fn load(&self) -> Load {
        let stored = usize::from(self.load.load(Ordering::Relaxed));
        LOADS.get(stored).copied().unwrap_or_default()
    }

    fn held_callback(&self) -> MutexGuard<'_, Callback> {
        self.callback.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn try_callback(&self) -> Option<MutexGuard<'_, Callback>> {
        match self.callback.try_lock() {
            Ok(callback) => Some(callback),
            Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) => None,
        }
    }

    pub fn render(&self, output: &mut [f32]) {
        let frames = u32::try_from(output.len()).unwrap_or(0) / CHANNELS;
        let counted = u64::from(frames);
        let rendered = self.turn.rendered.fetch_add(counted, Ordering::AcqRel) + counted;
        let taken = self.has_turn();
        if taken && self.fill(output) {
            return;
        }
        output.fill(0.0);
        if taken {
            self.turn.count_busy(frames, rendered);
        } else {
            self.turn.silent.fetch_add(frames, Ordering::Relaxed);
        }
    }

    fn fill(&self, output: &mut [f32]) -> bool {
        let filled = panic::catch_unwind(AssertUnwindSafe(|| {
            self.try_callback().map(|mut callback| {
                #[cfg(feature = "measure")]
                self.fill_counted(&mut callback, output);
                #[cfg(not(feature = "measure"))]
                callback.fill(output);
                self.load.store(callback.load() as u8, Ordering::Relaxed);
            })
        }));
        matches!(filled, Ok(Some(())))
    }

    #[cfg(feature = "measure")]
    fn fill_counted(&self, callback: &mut Callback, output: &mut [f32]) {
        let before = assert_no_alloc::violation_count();
        assert_no_alloc::assert_no_alloc(|| callback.fill(output));
        let counted = assert_no_alloc::violation_count() - before;
        self.allocations.fetch_add(counted, Ordering::Relaxed);
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a stream is lost for seconds, and their frames fit u32"
)]
fn pass_until(callback: &mut Callback, until: f64) {
    if !callback.plays() && !callback.records() {
        callback.skip_until(until);
    }
    let left = (until - callback.delivered()).clamp(0.0, MOST_LOST_FRAMES);
    callback.pass(left as usize);
}

#[derive(Clone)]
pub struct Failure {
    codes: Arc<[AtomicI32; MOST_CODES]>,
    first: Arc<AtomicU64>,
    since: Instant,
    control: Thread,
}

impl Failure {
    pub(crate) fn of_this_thread() -> Self {
        Self {
            codes: Arc::default(),
            first: Arc::default(),
            since: Instant::now(),
            control: thread::current(),
        }
    }

    pub(crate) fn first_nanos(&self, now: i64) -> Option<i64> {
        let first = self.first.load(Ordering::Acquire);
        let passed = u64::try_from(self.since.elapsed().as_nanos()).unwrap_or(u64::MAX);
        let ago = i64::try_from(passed.saturating_sub(first)).unwrap_or(i64::MAX);
        (first != 0).then(|| now.saturating_sub(ago))
    }

    pub(crate) fn last_first(&self) -> impl Iterator<Item = NonZeroI32> {
        let slots = self.codes.iter().rev();
        slots.filter_map(|slot| NonZeroI32::new(slot.load(Ordering::Acquire)))
    }

    pub(crate) fn code(&self) -> Option<NonZeroI32> {
        self.last_first().next()
    }

    fn keep(&self, code: i32) {
        for slot in self.codes.iter() {
            let kept = slot.compare_exchange(0, code, Ordering::AcqRel, Ordering::Acquire);
            if kept.map_or_else(|before| before == code, |_| true) {
                return;
            }
        }
    }

    pub fn report(&self, code: NonZeroI32) {
        let passed = u64::try_from(self.since.elapsed().as_nanos()).unwrap_or(u64::MAX);
        let first = passed.max(1);
        self.first
            .compare_exchange(0, first, Ordering::AcqRel, Ordering::Acquire)
            .ok();
        self.keep(code.get());
        self.control.unpark();
    }
}

pub trait Output: Sized {
    type Attempt: Copy + 'static;

    const ATTEMPTS: &'static [Self::Attempt];

    const REST: Option<Duration> = None;

    const SETTLES: Duration = Duration::ZERO;

    const VOLUME_TURN: Option<VolumeTurn> = None;

    fn clock_nanos() -> i64;

    fn open(
        attempt: Self::Attempt,
        device_id: Option<&str>,
        audio: AudioThread,
        failure: Failure,
    ) -> Result<Self, String>;

    #[must_use]
    fn has_device(_device_id: &str) -> bool {
        true
    }

    fn describe_failure(code: NonZeroI32) -> String;

    #[must_use]
    fn reopens(_code: NonZeroI32) -> bool {
        false
    }

    #[must_use]
    fn change(&self, _code: NonZeroI32) -> OutputChange {
        OutputChange::Unknown
    }

    #[must_use]
    fn change_unopened(_code: NonZeroI32) -> OutputChange {
        OutputChange::Unknown
    }

    #[must_use]
    fn moved(&self) -> Option<String> {
        None
    }

    fn granted(&self) -> &Granted;

    #[must_use]
    fn is_built_in_speaker(&self) -> bool {
        false
    }

    fn position(&self) -> Option<Position>;

    fn underruns(&self) -> i32;

    fn widen(&mut self) -> Result<(), String>;

    fn keep_fast(&mut self, _load: Load) {}

    fn rest(self) {}
}

#[cfg(test)]
mod tests {
    use std::{num::NonZeroI32, thread, time::Duration};

    use super::{AudioThread, Busy, Clock, Entry, Failure, VolumeTurn};

    const BURST: usize = 96;

    const CLOCK: Clock = Clock {
        frame: 96_000.0,
        nanos: 2_000_000_000,
        written: 98_000.0,
        read_nanos: 2_010_000_000,
        xruns: 0,
        allocations: 0,
        buffer_frames: 0,
        burst_frames: 0,
        processed: false,
        stand: None,
        opening: 0,
    };

    #[test]
    fn turns_the_volume_over_the_frames_written_or_over_the_frame_that_sounds() {
        let told = 2_020_000_000;
        let written = VolumeTurn::OverWritten(624.0).at(&CLOCK, told);
        assert!((written - 99_104.0).abs() < 1e-9, "{written}");
        let sounding = VolumeTurn::OverSounding(0.0).at(&CLOCK, told);
        assert!((sounding - 96_960.0).abs() < 1e-9, "{sounding}");
    }

    #[test]
    fn keeps_when_the_loss_was_first_reported() {
        let now = 1_000_000_000;
        let failure = Failure::of_this_thread();
        assert_eq!(failure.first_nanos(now), None);
        failure.report(NonZeroI32::MIN);
        thread::sleep(Duration::from_millis(20));
        failure.report(NonZeroI32::MAX);
        let first = failure.first_nanos(now).expect("the loss was reported");
        assert!(now - first >= 20_000_000, "reported {} ns ago", now - first);
    }

    fn opened() -> AudioThread {
        AudioThread::new(crate::open(48_000).callback).next_turn()
    }

    fn write_burst(audio: &AudioThread) -> bool {
        let mut samples = [1.0; 2 * BURST];
        audio.render(&mut samples);
        samples.iter().any(|sample| *sample != 0.0)
    }

    fn write_while_held(audio: &AudioThread, bursts: usize) {
        let held = audio.held_callback();
        let sounded = (0..bursts).any(|_| write_burst(audio));
        drop(held);
        assert!(!sounded, "a burst sounded while the lock was held");
    }

    #[test]
    fn tells_how_much_silence_it_wrote_while_its_lock_was_held_and_where_it_ends() {
        let audio = opened();
        write_burst(&audio);
        audio.take_turn(Entry::default);
        write_burst(&audio);
        write_while_held(&audio, 2);
        write_burst(&audio);
        let busy = Busy {
            frames: 192.0,
            end: 384.0,
        };
        assert_eq!(audio.busy(), busy);
        assert!((audio.silent() - 288.0).abs() < f64::EPSILON);
    }
}
