use std::{
    num::NonZeroI32,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError, TryLockError, Weak,
        atomic::{
            AtomicBool, AtomicI32, AtomicI64, AtomicU8, AtomicU32, AtomicU64, AtomicUsize, Ordering,
        },
    },
    thread::{self, Thread},
    time::Duration,
};

use musetric_dsp::player::Load;

use crate::{Callback, callback::Closing, messenger::Clock, route::DeviceChange};

pub const SAMPLE_RATE: u32 = 48_000;
pub const DEFAULT_OUTPUT_CHANGED: &str = "the system's default output changed";
pub const CHANNELS: u32 = 2;

const NANOS_PER_SECOND: f64 = 1_000_000_000.0;
const MOST_LOST_FRAMES: f64 = 60.0 * 48_000.0;
const MOST_HELD_FRAMES: usize = 48_000;
const MOST_CODES: usize = 8;
const BUSY_HISTORY: usize = 16_384;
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

#[expect(
    clippy::cast_possible_truncation,
    reason = "the delay of an output is a few seconds at most"
)]
pub(crate) fn frames_to_nanos(frames: f64) -> i64 {
    (frames / f64::from(SAMPLE_RATE) * NANOS_PER_SECOND) as i64
}

pub(crate) fn time_between(since: i64, now: i64) -> Duration {
    Duration::from_nanos(u64::try_from(now - since).unwrap_or(0))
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
    pub untold_frames: i32,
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

struct Turn {
    taken: AtomicBool,
    silent: AtomicU32,
    rendered: AtomicU64,
    busy: AtomicU64,
    busy_total: AtomicU64,
    busy_end: AtomicU64,
    started: AtomicU64,
    finished: AtomicU64,
    overlaps: AtomicU64,
    accepted: AtomicU64,
    gaps: AtomicU64,
    cleared_gaps: AtomicU64,
    history: BusyHistory,
}

impl Default for Turn {
    fn default() -> Self {
        Self {
            taken: AtomicBool::default(),
            silent: AtomicU32::default(),
            rendered: AtomicU64::default(),
            busy: AtomicU64::default(),
            busy_total: AtomicU64::default(),
            busy_end: AtomicU64::default(),
            started: AtomicU64::default(),
            finished: AtomicU64::default(),
            overlaps: AtomicU64::default(),
            accepted: AtomicU64::default(),
            gaps: AtomicU64::default(),
            cleared_gaps: AtomicU64::default(),
            history: BusyHistory::new(BUSY_HISTORY),
        }
    }
}

struct BusyHistory {
    slots: Box<[AtomicU64]>,
    written: AtomicUsize,
    read: AtomicUsize,
    missed: AtomicU64,
    missed_version: AtomicU64,
}

impl BusyHistory {
    fn new(capacity: usize) -> Self {
        assert!(capacity.is_power_of_two());
        Self {
            slots: std::iter::repeat_with(AtomicU64::default)
                .take(capacity)
                .collect(),
            written: AtomicUsize::default(),
            read: AtomicUsize::default(),
            missed: AtomicU64::default(),
            missed_version: AtomicU64::default(),
        }
    }

    fn push(&self, packed: u64) {
        let written = self.written.load(Ordering::Relaxed);
        let read = self.read.load(Ordering::Acquire);
        let version = self.missed_version.load(Ordering::Acquire);
        if version != 0 || written.wrapping_sub(read) >= self.slots.len() {
            self.missed.store(packed, Ordering::Release);
            self.missed_version
                .store(version.wrapping_add(1).max(1), Ordering::Release);
        } else {
            let index = written % self.slots.len();
            self.slots[index].store(packed, Ordering::Relaxed);
            self.written
                .store(written.wrapping_add(1), Ordering::Release);
        }
    }

    fn drain(&self, mut follow: impl FnMut(u64)) {
        self.drain_slots(&mut follow);
        let version = self.missed_version.load(Ordering::Acquire);
        if version == 0 {
            return;
        }
        self.drain_slots(&mut follow);
        let missed = self.missed.load(Ordering::Acquire);
        let _ =
            self.missed_version
                .compare_exchange(version, 0, Ordering::AcqRel, Ordering::Acquire);
        follow(missed);
    }

    fn drain_slots(&self, follow: &mut impl FnMut(u64)) {
        let mut read = self.read.load(Ordering::Relaxed);
        let written = self.written.load(Ordering::Acquire);
        while read != written {
            let index = read % self.slots.len();
            follow(self.slots[index].load(Ordering::Relaxed));
            read = read.wrapping_add(1);
        }
        self.read.store(read, Ordering::Release);
    }
}

impl Turn {
    fn begin_render(&self) -> (u64, RenderFinished<'_>) {
        let ticket = self.started.fetch_add(1, Ordering::AcqRel);
        if ticket != self.finished.load(Ordering::Acquire) {
            self.overlaps.fetch_add(1, Ordering::AcqRel);
        }
        (ticket, RenderFinished(&self.finished))
    }

    fn count_busy(&self, frames: u32, rendered: u64, ticket: u64) {
        if frames == 0 {
            return;
        }
        let total = self
            .busy_total
            .fetch_add(u64::from(frames), Ordering::AcqRel)
            + u64::from(frames);
        self.busy_end.fetch_max(rendered, Ordering::AcqRel);
        let packed = (total << 32) | (rendered & LOW_BITS);
        self.busy.store(packed, Ordering::Release);
        if self.overlaps.load(Ordering::Acquire) == self.accepted.load(Ordering::Acquire)
            && self.gaps.load(Ordering::Acquire) == self.cleared_gaps.load(Ordering::Acquire)
            && self.started.load(Ordering::Acquire) == ticket.wrapping_add(1)
        {
            self.history.push(packed);
        } else {
            self.gaps.fetch_add(1, Ordering::AcqRel);
        }
    }
}

struct RenderFinished<'a>(&'a AtomicU64);

impl Drop for RenderFinished<'_> {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::Release);
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Busy {
    pub(crate) frames: f64,
    pub(crate) end: f64,
}

pub(crate) struct BusyRecovery {
    epoch: u64,
    gaps: u64,
    expected: u64,
    replacement: u64,
}

#[derive(Clone)]
pub(crate) struct Sounding(Weak<Mutex<Callback>>);

impl Sounding {
    pub(crate) fn plays(&self) -> bool {
        let held = self.0.upgrade();
        held.is_some_and(|callback| callback.lock().is_ok_and(|now| now.plays()))
    }
}

impl AudioThread {
    pub(crate) fn sounding(&self) -> Sounding {
        Sounding(Arc::downgrade(&self.callback))
    }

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

    pub(crate) fn closes_take(&self) -> bool {
        self.held_callback().closes_take()
    }

    pub(crate) fn microphone_had_take(&self) -> bool {
        self.held_callback().microphone_had_take()
    }

    pub(crate) fn take_changes(&self) {
        self.held_callback().take_changes();
    }

    pub(crate) fn take_waiting_changes(&self) {
        let mut callback = self.held_callback();
        if callback.has_changes() {
            callback.take_changes();
        }
    }

    pub(crate) fn has_turn(&self) -> bool {
        self.turn.taken.load(Ordering::Acquire)
    }

    pub(crate) fn silent(&self) -> f64 {
        self.silent_without_turn()
            + count_to_f64(self.turn.busy_total.load(Ordering::Acquire) & LOW_BITS)
    }

    pub(crate) fn silent_without_turn(&self) -> f64 {
        f64::from(self.turn.silent.load(Ordering::Relaxed))
    }

    pub(crate) fn busy(&self) -> Busy {
        let packed = self.turn.busy.load(Ordering::Acquire);
        self.busy_from(packed)
    }

    pub(crate) fn clock_busy(&self) -> Option<(Busy, Option<BusyRecovery>)> {
        self.clock_busy_with(|| {})
    }

    fn clock_busy_with(&self, after_check: impl FnOnce()) -> Option<(Busy, Option<BusyRecovery>)> {
        let epoch = self.turn.overlaps.load(Ordering::Acquire);
        let gaps = self.turn.gaps.load(Ordering::Acquire);
        if epoch == self.turn.accepted.load(Ordering::Acquire)
            && gaps == self.turn.cleared_gaps.load(Ordering::Acquire)
        {
            let started = self.turn.started.load(Ordering::Acquire);
            let finished = self.turn.finished.load(Ordering::Acquire);
            if started.wrapping_sub(finished) > 1 {
                return None;
            }
            after_check();
            let busy = self.busy();
            if self.turn.started.load(Ordering::Acquire) != started
                || self.turn.overlaps.load(Ordering::Acquire) != epoch
                || self.turn.gaps.load(Ordering::Acquire) != gaps
            {
                return None;
            }
            return Some((busy, None));
        }
        let started = self.turn.started.load(Ordering::Acquire);
        if self.turn.finished.load(Ordering::Acquire) != started {
            return None;
        }
        let total = self.turn.busy_total.load(Ordering::Acquire) & LOW_BITS;
        let expected = self.turn.busy.load(Ordering::Acquire);
        let end = self.turn.busy_end.load(Ordering::Acquire);
        if self.turn.started.load(Ordering::Acquire) != started
            || self.turn.overlaps.load(Ordering::Acquire) != epoch
            || self.turn.gaps.load(Ordering::Acquire) != gaps
        {
            return None;
        }
        let replacement = (total << 32) | (end & LOW_BITS);
        Some((
            Busy {
                frames: count_to_f64(total),
                end: count_to_f64(end),
            },
            Some(BusyRecovery {
                epoch,
                gaps,
                expected,
                replacement,
            }),
        ))
    }

    pub(crate) fn accept_busy(&self, pending: Option<BusyRecovery>) {
        if let Some(recovery) = pending {
            let _ = self.turn.busy.compare_exchange(
                recovery.expected,
                recovery.replacement,
                Ordering::AcqRel,
                Ordering::Acquire,
            );
            self.turn.accepted.store(recovery.epoch, Ordering::Release);
            self.turn
                .cleared_gaps
                .store(recovery.gaps, Ordering::Release);
        }
    }

    pub(crate) fn follow_busy(&self, mut follow: impl FnMut(Busy)) {
        self.turn
            .history
            .drain(|packed| follow(self.busy_from(packed)));
    }

    fn busy_from(&self, packed: u64) -> Busy {
        let rendered = self.turn.rendered.load(Ordering::Acquire);
        let behind = rendered.wrapping_sub(packed) & LOW_BITS;
        Busy {
            frames: count_to_f64(packed >> 32),
            end: count_to_f64(rendered.saturating_sub(behind)),
        }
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

    #[cfg(any(test, feature = "measure"))]
    pub fn while_held(&self, run: impl FnOnce()) {
        let held = self.held_callback();
        run();
        drop(held);
    }

    fn try_callback(&self) -> Option<MutexGuard<'_, Callback>> {
        match self.callback.try_lock() {
            Ok(callback) => Some(callback),
            Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) => None,
        }
    }

    pub fn render(&self, output: &mut [f32]) {
        let (ticket, _finished) = self.turn.begin_render();
        let frames = u32::try_from(output.len()).unwrap_or(0) / CHANNELS;
        let counted = u64::from(frames);
        let rendered = self.turn.rendered.fetch_add(counted, Ordering::AcqRel) + counted;
        let taken = self.has_turn();
        if taken && self.fill(output) {
            return;
        }
        output.fill(0.0);
        if taken {
            self.turn.count_busy(frames, rendered, ticket);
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
    first_nanos: Arc<AtomicI64>,
    clock_nanos: fn() -> i64,
    control: Thread,
}

impl Failure {
    pub(crate) fn of_this_thread() -> Self {
        Self::timed(|| 0)
    }

    pub(crate) fn timed(clock_nanos: fn() -> i64) -> Self {
        Self {
            codes: Arc::default(),
            first_nanos: Arc::default(),
            clock_nanos,
            control: thread::current(),
        }
    }

    pub(crate) fn first_nanos(&self) -> Option<i64> {
        let first = self.first_nanos.load(Ordering::Acquire);
        (first != 0).then_some(first)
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
        let now = (self.clock_nanos)();
        self.first_nanos
            .compare_exchange(0, now, Ordering::AcqRel, Ordering::Acquire)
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

    fn end_take() {}

    #[must_use]
    fn reopens(_code: NonZeroI32) -> bool {
        false
    }

    #[must_use]
    fn change(&self, _code: NonZeroI32) -> DeviceChange {
        DeviceChange::Unknown
    }

    #[must_use]
    fn change_unopened(_code: NonZeroI32) -> DeviceChange {
        DeviceChange::Unknown
    }

    #[must_use]
    fn moved(&self) -> Option<(String, DeviceChange)> {
        None
    }

    fn granted(&self) -> &Granted;

    #[must_use]
    fn is_built_in_speaker(&self) -> bool {
        false
    }

    #[must_use]
    fn is_bluetooth(&self) -> bool {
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
    use std::{
        num::NonZeroI32,
        sync::{
            atomic::{AtomicI64, Ordering},
            mpsc,
        },
        thread,
        time::Duration,
    };

    use super::{AudioThread, Busy, BusyHistory, Clock, Entry, Failure, VolumeTurn};

    const BURST: usize = 96;

    const CLOCK: Clock = Clock {
        frame: 96_000.0,
        nanos: 2_000_000_000,
        written: 98_000.0,
        read_nanos: 2_010_000_000,
        ahead: 0.0,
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
        static NOW: AtomicI64 = AtomicI64::new(1_000);
        let failure = Failure::timed(|| NOW.fetch_add(20, Ordering::Relaxed));
        assert_eq!(failure.first_nanos(), None);
        failure.report(NonZeroI32::MIN);
        failure.report(NonZeroI32::MAX);
        assert_eq!(failure.first_nanos(), Some(1_000));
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

    #[test]
    fn places_a_buffered_position_between_two_separate_busy_stretches() {
        let audio = opened();
        audio.take_turn(Entry::default);
        write_burst(&audio);
        write_while_held(&audio, 4);
        for _ in 0..50 {
            write_burst(&audio);
        }
        write_while_held(&audio, 4);
        for _ in 0..20 {
            write_burst(&audio);
        }

        let busy = audio.busy();
        assert_eq!(
            busy,
            Busy {
                frames: 768.0,
                end: 5664.0
            }
        );
        let mut unheard = crate::unheard::Unheard::default();
        audio.follow_busy(|heard| unheard.follow(heard));
        unheard.follow(busy);
        assert_eq!(unheard.place(96.0, None).frame, 96.0);
        assert_eq!(unheard.place(480.0, None).frame, 96.0);
        assert_eq!(unheard.place(480.0, None).told, Some(4896.0));
        assert_eq!(unheard.place(480.0, Some(100.0)).stood, Some(96.0));
        assert_eq!(unheard.place(5280.0, None).frame, 4896.0);
        assert_eq!(unheard.place(5472.0, None).frame, 4896.0);
        assert_eq!(unheard.place(5664.0, None).frame, 4896.0);
        assert_eq!(unheard.place(7584.0, None).frame, 6816.0);
    }

    #[test]
    fn keeps_the_count_after_a_stretch_is_heard_and_forgotten() {
        let audio = opened();
        audio.take_turn(Entry::default);
        write_burst(&audio);
        write_while_held(&audio, 1);
        write_burst(&audio);
        let mut unheard = crate::unheard::Unheard::default();
        audio.follow_busy(|heard| unheard.follow(heard));
        unheard.forget_until(250.0);

        write_while_held(&audio, 1);
        write_burst(&audio);
        audio.follow_busy(|heard| unheard.follow(heard));
        audio.follow_busy(|heard| unheard.follow(heard));
        assert_eq!(unheard.place(480.0, None).frame, 288.0);
        assert_eq!(audio.busy().frames, 192.0);
    }

    #[test]
    fn keeps_queued_stretches_and_recovers_after_history_overflows() {
        let history = BusyHistory::new(2);
        let pack = |total: u64, end: u64| (total << 32) | end;
        for (total, end) in [(96, 192), (192, 384), (288, 576), (384, 768)] {
            history.push(pack(total, end));
        }
        let mut unheard = crate::unheard::Unheard::default();
        let mut follow = |packed: u64| {
            unheard.follow(Busy {
                frames: super::count_to_f64(packed >> 32),
                end: super::count_to_f64(packed & super::LOW_BITS),
            });
        };
        history.drain(&mut follow);
        assert_eq!(unheard.place(250.0, None).frame, 154.0);
        assert_eq!(unheard.place(550.0, None).frame, 358.0);

        history.push(pack(480, 960));
        history.drain(|packed| {
            unheard.follow(Busy {
                frames: super::count_to_f64(packed >> 32),
                end: super::count_to_f64(packed & super::LOW_BITS),
            });
        });
        assert_eq!(unheard.place(900.0, None).frame, 480.0);
    }

    #[test]
    fn writing_busy_history_does_not_allocate_on_the_audio_thread() {
        let audio = opened();
        audio.take_turn(Entry::default);
        let held = audio.held_callback();
        let mut samples = [1.0; 2 * BURST];
        let before = assert_no_alloc::violation_count();
        assert_no_alloc::assert_no_alloc(|| audio.render(&mut samples));
        let after = assert_no_alloc::violation_count();
        drop(held);
        assert_eq!(after, before);
        assert_eq!(audio.busy().frames, 96.0);
    }

    #[test]
    fn tracking_an_ordinary_render_does_not_allocate_on_the_audio_thread() {
        let audio = opened();
        audio.take_turn(Entry::default);
        let mut samples = [1.0; 2 * BURST];
        let before = assert_no_alloc::violation_count();
        assert_no_alloc::assert_no_alloc(|| audio.render(&mut samples));
        let after = assert_no_alloc::violation_count();
        assert_eq!(after, before);
        assert_eq!(audio.busy().frames, 0.0);
    }

    #[test]
    fn keeps_the_order_when_a_history_index_wraps() {
        let history = BusyHistory::new(2);
        history.written.store(usize::MAX - 1, Ordering::Relaxed);
        history.read.store(usize::MAX - 1, Ordering::Relaxed);
        history.push(10);
        history.push(20);
        let mut found = Vec::new();
        history.drain(|value| found.push(value));
        assert_eq!(found, [10, 20]);
        history.push(30);
        history.drain(|value| found.push(value));
        assert_eq!(found, [10, 20, 30]);
    }

    #[test]
    fn keeps_an_overflow_that_grows_while_earlier_slots_are_read() {
        let history = BusyHistory::new(2);
        history.push(10);
        history.push(20);
        history.push(30);
        let mut found = Vec::new();
        let (read_first, read_wait) = mpsc::channel();
        let (written, written_wait) = mpsc::channel();
        let mut collect = |value| {
            found.push(value);
            if value == 10 {
                read_first.send(()).expect("the writer is waiting");
                written_wait
                    .recv_timeout(Duration::from_secs(2))
                    .expect("the writer reported the overflow");
            }
        };
        thread::scope(|threads| {
            let writer = &history;
            threads.spawn(move || {
                read_wait
                    .recv_timeout(Duration::from_secs(2))
                    .expect("the reader reached the first slot");
                writer.push(40);
                written.send(()).expect("the reader is waiting");
            });
            history.drain(&mut collect);
        });
        history.push(50);
        history.drain(|value| found.push(value));
        assert_eq!(found, [10, 20, 40, 50]);
    }

    #[test]
    fn counts_overlapping_renders_and_recovers_ordered_history() {
        let audio = opened();
        let (first, finish_first) = audio.turn.begin_render();
        let (second, finish_second) = audio.turn.begin_render();
        audio.turn.rendered.store(192, Ordering::Relaxed);
        audio.turn.count_busy(96, 192, second);
        audio.turn.count_busy(96, 96, first);
        assert!(audio.clock_busy().is_none());
        drop(finish_second);
        drop(finish_first);

        let (initial_busy, initial_recovery) = audio.clock_busy().expect("the renders finished");
        assert_eq!(
            initial_busy,
            Busy {
                frames: 192.0,
                end: 192.0
            }
        );
        assert_eq!(audio.silent(), 192.0);
        let mut unheard = crate::unheard::Unheard::default();
        audio.follow_busy(|found| unheard.follow(found));
        unheard.follow(initial_busy);
        assert_eq!(unheard.place(96.0, None).frame, 0.0);
        assert_eq!(unheard.place(96.0, Some(96.0)).stood, Some(0.0));
        audio.accept_busy(initial_recovery);

        let (third, finish_third) = audio.turn.begin_render();
        audio.turn.rendered.store(384, Ordering::Relaxed);
        audio.turn.count_busy(96, 384, third);
        drop(finish_third);
        let (later_busy, later_recovery) = audio.clock_busy().expect("the render finished");
        audio.follow_busy(|found| unheard.follow(found));
        unheard.follow(later_busy);
        audio.accept_busy(later_recovery);
        assert_eq!(later_busy.frames, 288.0);
        assert_eq!(unheard.place(384.0, None).frame, 96.0);
    }

    #[test]
    fn rejects_a_clock_snapshot_if_renders_overlap_after_the_fast_path_check() {
        let audio = opened();
        let result = audio.clock_busy_with(|| {
            let (first, finish_first) = audio.turn.begin_render();
            let (second, finish_second) = audio.turn.begin_render();
            audio.turn.rendered.store(192, Ordering::Relaxed);
            audio.turn.count_busy(96, 96, first);
            audio.turn.count_busy(96, 192, second);
            drop(finish_second);
            drop(finish_first);
        });
        assert!(result.is_none());
        let (busy, _) = audio.clock_busy().expect("the renders finished");
        assert_eq!(
            busy,
            Busy {
                frames: 192.0,
                end: 192.0
            }
        );
    }

    #[test]
    fn counts_a_render_that_finishes_on_another_thread_first() {
        let audio = opened();
        audio.take_turn(Entry::default);
        let held = audio.held_callback();
        let (first, finish_first) = audio.turn.begin_render();
        audio.turn.rendered.store(96, Ordering::Relaxed);
        let (finished, wait) = mpsc::channel();
        thread::scope(|threads| {
            let other = &audio;
            threads.spawn(move || {
                let mut samples = [1.0; 2 * BURST];
                other.render(&mut samples);
                finished.send(()).expect("the first render is waiting");
            });
            wait.recv_timeout(Duration::from_secs(2))
                .expect("the second render finished");
            audio.turn.count_busy(96, 96, first);
            assert!(audio.clock_busy().is_none());
        });
        drop(finish_first);
        drop(held);
        let (busy, recovery) = audio.clock_busy().expect("both renders finished");
        assert_eq!(
            busy,
            Busy {
                frames: 192.0,
                end: 192.0
            }
        );
        assert_eq!(audio.silent(), 192.0);
        audio.accept_busy(recovery);
    }

    #[test]
    fn catches_a_render_that_finishes_during_overlap_recovery() {
        let audio = opened();
        let (first, finish_first) = audio.turn.begin_render();
        let (second, finish_second) = audio.turn.begin_render();
        audio.turn.rendered.store(192, Ordering::Relaxed);
        audio.turn.count_busy(96, 96, first);
        audio.turn.count_busy(96, 192, second);
        drop(finish_second);
        drop(finish_first);
        let (initial_busy, initial_recovery) = audio.clock_busy().expect("the renders finished");
        let mut unheard = crate::unheard::Unheard::default();
        audio.follow_busy(|found| unheard.follow(found));
        unheard.follow(initial_busy);

        let (late, finish_late) = audio.turn.begin_render();
        audio.turn.rendered.store(384, Ordering::Relaxed);
        audio.turn.count_busy(96, 384, late);
        drop(finish_late);
        audio.accept_busy(initial_recovery);
        let (late_busy, late_recovery) = audio.clock_busy().expect("the late render finished");
        assert_eq!(late_busy.frames, 288.0);
        assert!(late_recovery.is_some());
        audio.follow_busy(|found| unheard.follow(found));
        unheard.follow(late_busy);
        audio.accept_busy(late_recovery);

        let (last, finish_last) = audio.turn.begin_render();
        audio.turn.rendered.store(576, Ordering::Relaxed);
        audio.turn.count_busy(96, 576, last);
        drop(finish_last);
        let (last_busy, last_recovery) = audio.clock_busy().expect("the render finished");
        audio.follow_busy(|found| unheard.follow(found));
        unheard.follow(last_busy);
        audio.accept_busy(last_recovery);
        assert_eq!(last_busy.frames, 384.0);
        assert_eq!(unheard.place(500.0, None).frame, 192.0);
    }

    #[test]
    fn places_a_saved_burst_across_the_frame_counter_wrap() {
        let audio = opened();
        let wrapped_end = (1_u64 << 32) + 96;
        audio
            .turn
            .rendered
            .store(wrapped_end + 96, Ordering::Relaxed);
        let packed = (96_u64 << 32) | 0x60;
        assert_eq!(
            audio.busy_from(packed),
            Busy {
                frames: 96.0,
                end: super::count_to_f64(wrapped_end),
            }
        );
    }

    #[test]
    fn keeps_the_existing_busy_count_boundary_consistent() {
        let audio = opened();
        audio
            .turn
            .busy_total
            .store((1_u64 << 32) + 96, Ordering::Relaxed);
        audio
            .turn
            .busy
            .store((96_u64 << 32) | 0x60, Ordering::Relaxed);
        audio.turn.rendered.store(96, Ordering::Relaxed);
        assert_eq!(audio.silent(), audio.busy().frames);
        assert_eq!(audio.silent(), 96.0);
    }
}
