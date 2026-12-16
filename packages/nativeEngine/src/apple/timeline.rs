use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicI32, AtomicI64, AtomicU32, AtomicU64, Ordering},
};

use crate::{
    latest::Latest,
    output::{Position, SAMPLE_RATE},
};

pub(super) const WIDEST_BUFFER: u32 = 1_024;
const WIDEST_BUFFERS_OF_A_CALL: i64 = 2;
const NANOS_PER_SECOND: i64 = 1_000_000_000;
const LONGEST_OVERLOAD_NANOS: i64 =
    WIDEST_BUFFERS_OF_A_CALL * WIDEST_BUFFER as i64 * NANOS_PER_SECOND / SAMPLE_RATE as i64;
const SAME_SIZE_FRAMES: u32 = 1;
const JUMP_FRAMES: f64 = 0.5;

#[derive(Clone, Copy)]
pub(super) struct Stamp {
    pub(super) sample_time: f64,
    pub(super) host_nanos: i64,
}

pub(super) struct Call {
    pub(super) stamp: Option<Stamp>,
    pub(super) frames: u32,
    pub(super) entered_nanos: i64,
    pub(super) left_nanos: i64,
}

impl Call {
    fn is_late_at(&self, nanos: i64) -> bool {
        self.stamp.is_some_and(|stamp| nanos > stamp.host_nanos)
    }
}

pub(super) const fn same_size(call_frames: u32, other_frames: u32) -> bool {
    call_frames.abs_diff(other_frames) <= SAME_SIZE_FRAMES
}

pub(super) struct Timeline {
    latency_nanos: i64,
    makes_up_cycles: bool,
    told_overloads: Option<Arc<AtomicI32>>,
    heard_overloads: AtomicI32,
    awaits_word: AtomicBool,
    written: AtomicI64,
    call_frames: AtomicU32,
    expected: AtomicU64,
    was_late: AtomicBool,
    entered_nanos: AtomicI64,
    gaps: AtomicI32,
    overloads: AtomicI32,
    latest: Latest<4>,
}

impl Timeline {
    pub(super) fn new(
        latency_nanos: i64,
        makes_up_cycles: bool,
        told_overloads: Option<Arc<AtomicI32>>,
    ) -> Self {
        Self {
            latency_nanos,
            makes_up_cycles,
            told_overloads,
            heard_overloads: AtomicI32::new(0),
            awaits_word: AtomicBool::new(false),
            written: AtomicI64::new(0),
            call_frames: AtomicU32::new(0),
            expected: AtomicU64::new(0),
            was_late: AtomicBool::new(false),
            entered_nanos: AtomicI64::new(0),
            gaps: AtomicI32::new(0),
            overloads: AtomicI32::new(0),
            latest: Latest::default(),
        }
    }

    pub(super) fn record(&self, call: &Call) {
        let frames = i64::from(call.frames);
        let frame = self.written.fetch_add(frames, Ordering::Relaxed);
        let before = self.call_frames.swap(call.frames, Ordering::Relaxed);
        let entered = self
            .entered_nanos
            .swap(call.entered_nanos, Ordering::Relaxed);
        let expected = f64::from_bits(self.expected.load(Ordering::Relaxed));
        let sample_time = call.stamp.map_or(expected, |stamp| stamp.sample_time);
        let next = sample_time + f64::from(call.frames);
        self.expected.store(next.to_bits(), Ordering::Relaxed);
        let is_late = self.makes_up_cycles && call.is_late_at(call.left_nanos);
        let was_late = self.was_late.swap(is_late, Ordering::Relaxed);
        let has_jumped = (sample_time - expected).abs() > JUMP_FRAMES;
        let has_broken = is_late && !call.is_late_at(call.entered_nanos);
        let is_gap = has_broken || (!was_late && (is_late || has_jumped));
        self.weigh_gap(
            is_gap && same_size(call.frames, before),
            call.left_nanos - entered <= LONGEST_OVERLOAD_NANOS,
        );
        if let Some(stamp) = call.stamp {
            self.latest.store([
                frame,
                stamp.host_nanos + self.latency_nanos,
                frame + frames,
                call.entered_nanos,
            ]);
        }
    }

    fn weigh_gap(&self, is_gap: bool, is_within_widest: bool) {
        let is_told = self.hears_overload();
        if self.awaits_word.swap(false, Ordering::Relaxed) {
            self.count_gap(is_told);
        }
        if !is_gap {
            return;
        }
        if is_within_widest && !is_told {
            self.awaits_word.store(true, Ordering::Relaxed);
        } else {
            self.count_gap(is_within_widest);
        }
    }

    fn hears_overload(&self) -> bool {
        self.told_overloads.as_ref().is_none_or(|told| {
            let count = told.load(Ordering::Relaxed);
            count != self.heard_overloads.swap(count, Ordering::Relaxed)
        })
    }

    fn count_gap(&self, is_overload: bool) {
        if is_overload {
            self.overloads.fetch_add(1, Ordering::Relaxed);
        }
        self.gaps.fetch_add(1, Ordering::Release);
    }

    pub(super) fn written(&self) -> i64 {
        self.written.load(Ordering::Relaxed)
    }

    pub(super) fn call_frames(&self) -> u32 {
        self.call_frames.load(Ordering::Relaxed)
    }

    pub(super) fn gaps(&self) -> i32 {
        self.gaps.load(Ordering::Acquire)
    }

    pub(super) fn overloads(&self) -> i32 {
        self.overloads.load(Ordering::Relaxed)
    }

    pub(super) fn position(&self) -> Option<Position> {
        self.latest
            .load()
            .map(|[frame, nanos, written, written_nanos]| Position {
                frame,
                nanos,
                written,
                written_nanos,
            })
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{
            Arc,
            atomic::{AtomicI32, Ordering},
        },
        thread,
    };

    use super::{Call, LONGEST_OVERLOAD_NANOS, Stamp, Timeline};

    const CALLS: i32 = 300_000;
    const FRAMES: u32 = 480;
    const PERIOD_NANOS: i64 = 5_333_333;
    const PAUSE_NANOS: i64 = 16_300_000;
    const AHEAD_NANOS: i64 = 7_000_000;
    const BUSY_NANOS: i64 = 100_000;
    const CALL_NANOS: i64 = 10_000_000;
    const LATENCY_NANOS: i64 = 7;

    type Heard = (f64, u32);
    type Timed = (f64, [i64; 3]);
    type Counted = [[i32; 2]; 2];

    fn call((sample_time, frames): Heard, nanos: i64) -> Call {
        Call {
            stamp: Some(Stamp {
                sample_time,
                host_nanos: nanos,
            }),
            frames,
            entered_nanos: nanos - 1,
            left_nanos: nanos,
        }
    }

    #[test]
    fn hands_out_whole_positions_while_the_audio_thread_records() {
        let timeline = Arc::new(Timeline::new(LATENCY_NANOS, true, None));
        let recorded = Arc::clone(&timeline);
        let audio_thread = thread::spawn(move || {
            for index in 0..CALLS {
                let sample_time = f64::from(index) * f64::from(FRAMES);
                recorded.record(&call((sample_time, FRAMES), i64::from(index) * CALL_NANOS));
            }
        });
        let last = i64::from(CALLS - 1) * CALL_NANOS;
        let mut nanos = -1;
        while nanos < last {
            let Some(position) = timeline.position() else {
                continue;
            };
            let now = position.frame / i64::from(FRAMES) * CALL_NANOS;
            assert!(now >= nanos, "goes back");
            nanos = now;
            assert_eq!(position.nanos, nanos + LATENCY_NANOS);
            assert_eq!(position.written, position.frame + i64::from(FRAMES));
            assert_eq!(position.written_nanos, nanos - 1);
        }
        audio_thread.join().expect("the audio thread records on");
        assert_eq!(timeline.gaps(), 0);
        assert_eq!(timeline.written(), i64::from(CALLS) * i64::from(FRAMES));
    }

    #[test]
    fn counts_each_gap_once_and_not_the_one_of_a_new_buffer() {
        let cases: [(&str, &[Heard], i32); 6] = [
            ("no gap", &[(900.0, 256), (1_156.0, 256), (1_412.0, 256)], 0),
            (
                "an overload at 22,050 Hz",
                &[(0.0, 557), (557.0, 558), (1_672.0, 557), (2_229.0, 558)],
                1,
            ),
            ("an overload", &[(0.0, 256), (512.0, 256), (768.0, 256)], 1),
            (
                "a long overload",
                &[(0.0, 256), (25_600.0, 256), (25_856.0, 256)],
                1,
            ),
            (
                "two overloads in a row",
                &[(0.0, 256), (512.0, 256), (1_024.0, 256)],
                2,
            ),
            (
                "a wider buffer, then an overload",
                &[(0.0, 256), (640.0, 512), (1_152.0, 512), (2_176.0, 512)],
                1,
            ),
        ];
        for (name, calls, gaps) in cases {
            let timeline = Timeline::new(0, false, None);
            for heard in calls {
                timeline.record(&call(*heard, 0));
            }
            assert_eq!(timeline.gaps(), gaps, "{name}");
            let frames = calls.last().map_or(0, |(_, frames)| *frames);
            assert_eq!(timeline.call_frames(), frames, "{name}");
        }
    }

    fn record_all(calls: &[Timed], makes_up_cycles: bool) -> Timeline {
        let timeline = Timeline::new(0, makes_up_cycles, None);
        for &(sample_time, [entered_nanos, left_nanos, host_nanos]) in calls {
            timeline.record(&Call {
                stamp: Some(Stamp {
                    sample_time,
                    host_nanos,
                }),
                frames: 256,
                entered_nanos,
                left_nanos,
            });
        }
        timeline
    }

    #[test]
    fn counts_the_calls_that_miss_their_stamp_once() {
        let cases: [(&str, &[Timed], [i32; 2]); 6] = [
            (
                "calls in time",
                &[
                    (0.0, [0, 1, 7]),
                    (256.0, [5, 10, 12]),
                    (512.0, [10, 11, 17]),
                ],
                [0, 0],
            ),
            (
                "a long call, the next ones catch up",
                &[
                    (0.0, [0, 1, 7]),
                    (256.0, [5, 21, 12]),
                    (512.0, [21, 21, 17]),
                    (768.0, [21, 21, 23]),
                ],
                [1, 0],
            ),
            (
                "a long call, the stamps jump after it",
                &[
                    (0.0, [0, 1, 7]),
                    (256.0, [5, 13, 12]),
                    (640.0, [14, 14, 20]),
                ],
                [1, 1],
            ),
            (
                "a long call right after another",
                &[
                    (0.0, [0, 1, 7]),
                    (256.0, [5, 13, 12]),
                    (512.0, [13, 18, 17]),
                ],
                [2, 0],
            ),
            (
                "a call that comes too late",
                &[
                    (0.0, [0, 1, 7]),
                    (256.0, [13, 13, 12]),
                    (512.0, [13, 13, 17]),
                ],
                [1, 0],
            ),
            (
                "the first call of an output",
                &[(0.0, [0, 8, 7]), (256.0, [8, 8, 12])],
                [0, 0],
            ),
        ];
        for (name, calls, gaps) in cases {
            let counted =
                [true, false].map(|makes_up_cycles| record_all(calls, makes_up_cycles).gaps());
            assert_eq!(counted, gaps, "{name}");
        }
    }

    #[test]
    fn takes_no_gap_for_an_overload_that_the_widest_buffer_does_not_cover() {
        let longest = LONGEST_OVERLOAD_NANOS;
        let cases: [(&str, [Timed; 2], [i32; 2]); 4] = [
            (
                "the longest overload",
                [(0.0, [0, 1, 7]), (2_304.0, [longest - 1, longest, longest])],
                [1, 1],
            ),
            (
                "a longer one",
                [(0.0, [0, 1, 7]), (2_304.0, [longest, longest + 1, longest])],
                [1, 0],
            ),
            (
                "a pause, the stamps go on",
                [(0.0, [0, 1, 7]), (256.0, [longest * 9, longest * 9, 12])],
                [1, 0],
            ),
            (
                "a pause, the stamps begin anew",
                [
                    (99_999.0, [0, 1, 7]),
                    (0.0, [longest * 9, longest * 9, longest * 9 + 7]),
                ],
                [1, 0],
            ),
        ];
        for (name, calls, gaps) in cases {
            let timeline = record_all(&calls, true);
            assert_eq!([timeline.gaps(), timeline.overloads()], gaps, "{name}");
        }
    }

    #[derive(Clone, Copy)]
    enum Step {
        Call(f64, i64),
        Told,
    }

    fn record_told(steps: &[Step], tells: bool) -> [i32; 2] {
        let told = Arc::new(AtomicI32::new(0));
        let timeline = Timeline::new(0, false, tells.then(|| Arc::clone(&told)));
        for step in steps {
            match *step {
                Step::Call(sample_time, entered_nanos) => timeline.record(&Call {
                    stamp: Some(Stamp {
                        sample_time,
                        host_nanos: entered_nanos + AHEAD_NANOS,
                    }),
                    frames: 256,
                    entered_nanos,
                    left_nanos: entered_nanos + BUSY_NANOS,
                }),
                Step::Told => {
                    told.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
        [timeline.gaps(), timeline.overloads()]
    }

    #[test]
    fn takes_a_gap_for_an_overload_only_when_the_system_told_one() {
        const AFTER_PAUSE: i64 = 2 * PERIOD_NANOS + PAUSE_NANOS;
        let cases: [(&str, &[Step], Counted); 6] = [
            (
                "an overload, told before the call after it",
                &[
                    Step::Call(0.0, 0),
                    Step::Call(256.0, PERIOD_NANOS),
                    Step::Told,
                    Step::Call(768.0, 3 * PERIOD_NANOS),
                ],
                [[1, 1], [1, 1]],
            ),
            (
                "an overload, told right after the call after it",
                &[
                    Step::Call(0.0, 0),
                    Step::Call(256.0, PERIOD_NANOS),
                    Step::Call(768.0, 3 * PERIOD_NANOS),
                    Step::Told,
                    Step::Call(1_024.0, 4 * PERIOD_NANOS),
                ],
                [[1, 1], [1, 1]],
            ),
            (
                "a pause of 16 ms by the system, as when a Mac reads a plug again",
                &[
                    Step::Call(0.0, 0),
                    Step::Call(256.0, PERIOD_NANOS),
                    Step::Call(1_295.0, AFTER_PAUSE),
                    Step::Call(1_551.0, AFTER_PAUSE + PERIOD_NANOS),
                ],
                [[1, 0], [1, 1]],
            ),
            (
                "the same pause, told a call too late",
                &[
                    Step::Call(0.0, 0),
                    Step::Call(256.0, PERIOD_NANOS),
                    Step::Call(1_295.0, AFTER_PAUSE),
                    Step::Call(1_551.0, AFTER_PAUSE + PERIOD_NANOS),
                    Step::Told,
                    Step::Call(1_807.0, AFTER_PAUSE + 2 * PERIOD_NANOS),
                ],
                [[1, 0], [1, 1]],
            ),
            (
                "an overload that no buffer covers, told",
                &[
                    Step::Call(0.0, 0),
                    Step::Call(256.0, PERIOD_NANOS),
                    Step::Told,
                    Step::Call(3_000.0, PERIOD_NANOS + LONGEST_OVERLOAD_NANOS),
                ],
                [[1, 0], [1, 0]],
            ),
            (
                "told with no gap",
                &[
                    Step::Call(0.0, 0),
                    Step::Told,
                    Step::Call(256.0, PERIOD_NANOS),
                    Step::Call(512.0, 2 * PERIOD_NANOS),
                ],
                [[0, 0], [0, 0]],
            ),
        ];
        for (name, steps, counted) in cases {
            let found = [true, false].map(|tells| record_told(steps, tells));
            assert_eq!(found, counted, "{name}");
        }
    }
}
