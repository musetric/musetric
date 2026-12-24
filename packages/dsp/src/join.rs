use std::ops::RangeInclusive;

use crate::{gap::fade, page_mix::FADE_FRAMES};

pub const FADE: usize = to_frames(FADE_FRAMES);
pub const TAIL_FRAMES: usize = 2 * LONGEST_PERIOD;
const LONGEST_PERIOD: usize = 608;
const LANES: usize = 8;
const STEP: usize = 4;
const THIN_PERIOD: usize = LONGEST_PERIOD / STEP;
const THIN_FRAMES: usize = TAIL_FRAMES / STEP;
const REPEATS: f32 = 0.8;
const LIKENESS: f32 = 0.5;
const NEAR_BEST: f32 = 0.9;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Lag {
    pub tail: usize,
    pub head: usize,
}

fn cross(tail: &[f32], head: &[f32]) -> f32 {
    let mut sums = [0.0_f32; LANES];
    let (tail_lanes, tail_rest) = tail.as_chunks::<LANES>();
    let (head_lanes, head_rest) = head.as_chunks::<LANES>();
    for (before, after) in tail_lanes.iter().zip(head_lanes) {
        for (sum, (early, late)) in sums.iter_mut().zip(before.iter().zip(after)) {
            *sum += early * late;
        }
    }
    for (sum, (early, late)) in sums.iter_mut().zip(tail_rest.iter().zip(head_rest)) {
        *sum += early * late;
    }
    sums.iter().sum()
}

fn likeness(tail: &[f32], head: &[f32]) -> f32 {
    let width = tail.len().min(head.len());
    let before = &tail[..width];
    let after = &head[..width];
    let power = cross(before, before) * cross(after, after);
    if power > 0.0 {
        cross(before, after) / power.sqrt()
    } else {
        0.0
    }
}

fn thin<'thinned>(samples: &[f32], thinned: &'thinned mut [f32; THIN_FRAMES]) -> &'thinned [f32] {
    let (groups, _) = samples.as_chunks::<STEP>();
    let width = groups.len().min(THIN_FRAMES);
    for (sum, group) in thinned.iter_mut().zip(groups) {
        *sum = group.iter().sum();
    }
    &thinned[..width]
}

fn find_period(tail: &[f32], head: &[f32]) -> Option<usize> {
    let longest = THIN_PERIOD.min(tail.len() / 2).min(head.len() / 2);
    let mut scores = [0.0_f32; THIN_PERIOD + 1];
    let repeats = &mut scores[..=longest];
    let mut fallen = [false; 2];
    for (period, repeat) in repeats.iter_mut().enumerate() {
        let again = [tail, head].map(|side| likeness(side, &side[period..]));
        for (fell, score) in fallen.iter_mut().zip(again) {
            *fell |= score < LIKENESS;
        }
        if fallen == [true; 2] {
            *repeat = again[0].min(again[1]);
        }
    }
    let best = repeats.iter().copied().fold(0.0, f32::max);
    if best < REPEATS {
        return None;
    }
    let peak = repeats
        .windows(3)
        .position(|near| near[1] >= best * NEAR_BEST && near[1] >= near[0] && near[1] >= near[2])?;
    Some(peak + 1)
}

fn find_match(
    tail: &[f32],
    head: &[f32],
    shifts: RangeInclusive<isize>,
    (wanted, compared): (isize, usize),
) -> Option<(isize, f32)> {
    shifts
        .map(|shift| {
            let lag = Lag::of(shift);
            let before = tail.get(lag.tail..).unwrap_or_default();
            let after = head.get(lag.head..).unwrap_or_default();
            let width = compared.min(before.len()).min(after.len());
            (shift, likeness(&before[..width], &after[..width]))
        })
        .max_by(|(first, first_score), (second, second_score)| {
            let nearer = second.abs_diff(wanted).cmp(&first.abs_diff(wanted));
            first_score.total_cmp(second_score).then(nearer)
        })
}

impl Lag {
    fn of(shift: isize) -> Self {
        Self {
            tail: shift.max(0).unsigned_abs(),
            head: shift.min(0).unsigned_abs(),
        }
    }

    #[must_use]
    pub const fn shift(self) -> isize {
        to_shift(self.tail) - to_shift(self.head)
    }
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "a tail and a head last a few thousand frames"
)]
const fn to_shift(frames: usize) -> isize {
    frames as isize
}

#[must_use]
pub fn find_lag(tail: &[f32], head: &[f32], wanted: isize) -> Lag {
    let width = FADE.min(tail.len()).min(head.len());
    let earliest = -to_shift(head.len() - width);
    let latest = to_shift(tail.len() - width);
    let sung = wanted.clamp(earliest, latest);
    let mut tail_groups = [0.0; THIN_FRAMES];
    let mut head_groups = [0.0; THIN_FRAMES];
    let thin_tail = thin(tail, &mut tail_groups);
    let thin_head = thin(head, &mut head_groups);
    let step = to_shift(STEP);
    let found = find_period(thin_tail, thin_head).and_then(|period| {
        let half = to_shift(period * STEP / 2);
        let first = earliest.max(sung - half);
        let last = latest.min(sung + half);
        let thin_shifts = first / step..=last / step;
        let whole = (sung / step, THIN_FRAMES);
        let (rough, _) = find_match(thin_tail, thin_head, thin_shifts, whole)
            .filter(|(_, score)| *score >= LIKENESS)?;
        let near = rough * step;
        let shifts = first.max(near - step)..=last.min(near + step);
        find_match(tail, head, shifts, (sung, FADE))
    });
    Lag::of(found.map_or(sung, |(shift, _)| shift))
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a fade lasts a few hundred frames"
)]
const fn to_frames(reach: i64) -> usize {
    reach as usize
}

fn to_reach(frames: usize) -> i64 {
    i64::try_from(frames).unwrap_or(FADE_FRAMES)
}

pub fn blend<'joined>(
    tail: &'joined [f32],
    head: &'joined [f32],
    lag: Lag,
) -> impl Iterator<Item = f32> + 'joined {
    let kept = tail.get(..lag.tail).unwrap_or_default();
    let fading = tail.get(lag.tail..).unwrap_or_default();
    let rising = head.get(lag.head..).unwrap_or_default();
    let width = FADE.min(fading.len()).min(rising.len());
    let reach = to_reach(width);
    let crossed = fading
        .iter()
        .zip(rising)
        .zip(0..reach)
        .map(move |((before, after), frame)| {
            let gain = fade(frame, reach);
            before * gain + after * (1.0 - gain)
        });
    let rest = rising.get(width..).unwrap_or_default();
    kept.iter()
        .copied()
        .chain(crossed)
        .chain(rest.iter().copied())
}

#[must_use]
pub fn rise(frame: usize) -> f32 {
    1.0 - fade(to_reach(frame), FADE_FRAMES)
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CrossedEdges {
    pub rose: bool,
    pub falls: bool,
}

impl CrossedEdges {
    #[must_use]
    pub const fn any(self) -> bool {
        self.rose || self.falls
    }

    #[must_use]
    pub fn own_share(self, frame: i64, length: i64) -> f32 {
        let reach = length.min(FADE_FRAMES);
        let rising = if self.rose {
            1.0 - fade(frame, FADE_FRAMES)
        } else {
            1.0
        };
        let falling = if self.falls && frame >= length - reach {
            fade(frame - (length - reach), reach)
        } else {
            1.0
        };
        rising * falling
    }
}

pub fn fall(samples: &mut [f32]) {
    let reach = to_reach(samples.len());
    for (frame, sample) in (0..reach).zip(samples) {
        *sample *= fade(frame, reach);
    }
}

#[cfg(test)]
mod tests {
    use std::f32::consts::{PI, TAU};
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    use super::{FADE, Lag, TAIL_FRAMES, blend, fall, find_lag, likeness};

    #[expect(
        clippy::cast_precision_loss,
        reason = "a test signal lasts a few thousand frames"
    )]
    fn tone(period: f32, turned: f32, frames: usize) -> Vec<f32> {
        (0..frames)
            .map(|frame| libm::sinf(TAU * frame as f32 / period + turned))
            .collect()
    }

    fn voice(hertz: f32, turned: f32) -> Vec<f32> {
        let mut sung = vec![0.0; TAIL_FRAMES];
        for harmonic in 1..=12_u8 {
            let order = f32::from(harmonic);
            let period = 48_000.0 / (order * hertz);
            let partial = tone(period, order * turned + order * order, TAIL_FRAMES);
            for (sample, part) in sung.iter_mut().zip(partial) {
                *sample += 0.1 * part / order;
            }
        }
        sung
    }

    fn rumble(seed: u32) -> Vec<f32> {
        let mut state = seed.wrapping_mul(2_654_435_761);
        let mut held = [0.0_f32; 2];
        let noise = std::iter::repeat_with(|| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f32::from(i16::from_ne_bytes([
                state.to_ne_bytes()[2],
                state.to_ne_bytes()[3],
            ])) / 32_768.0
        });
        noise
            .map(|sample| {
                held[0] += 0.026 * (sample - held[0]);
                held[1] += 0.026 * (held[0] - held[1]);
                0.01 * held[1]
            })
            .skip(4_000)
            .take(TAIL_FRAMES)
            .collect()
    }

    fn expect_stays(tail: &[f32], head: &[f32], sounds: &str) {
        let moved = find_lag(tail, head, 0).shift();
        assert_eq!(moved, 0, "{sounds}: the take moved by {moved} frames");
    }

    #[test]
    fn leaves_a_take_where_it_was_sung_over_a_sound_it_only_looks_like() {
        for turn in 0..64_u8 {
            let phase = TAU * f32::from(turn) / 64.0;
            let seed = 2 * u32::from(turn) + 1;
            let room = rumble(seed);
            let note = voice(220.0, phase);
            expect_stays(&room, &rumble(seed + 1), "a room over a room");
            expect_stays(&note, &room, "a room over a voice");
            expect_stays(&room, &note, "a voice over a room");
            expect_stays(&voice(220.0, 0.0), &voice(247.0, phase), "another note");
        }
    }

    #[test]
    fn leaves_a_hum_in_place_over_a_sound_too_slow_to_repeat() {
        let swell = tone(4_000.0, PI / 2.0, TAIL_FRAMES);
        for turn in 0..16_u8 {
            let mut hum = tone(310.0, TAU * f32::from(turn) / 16.0, TAIL_FRAMES);
            for (sample, slow) in hum.iter_mut().zip(&swell) {
                *sample += 0.8 * slow;
            }
            expect_stays(&swell, &hum, "a hum over a slow swell");
        }
    }

    #[test]
    fn leaves_a_short_take_in_place_over_the_same_sound_that_fades_out() {
        for frames in [744, 944, 1_144] {
            let head = tone(314.0, PI / 2.0, frames);
            let mut tail = head.clone();
            fall(&mut tail[frames - FADE..]);
            expect_stays(&tail, &head, "the same sound");
        }
    }

    #[test]
    fn moves_a_note_sung_50_cents_off_into_phase_by_half_a_period_at_most() {
        let tail = voice(220.0, 0.0);
        for hertz in [213.7, 220.0, 226.4] {
            for turn in 0..16_u8 {
                let head = voice(hertz, TAU * f32::from(turn) / 16.0);
                let lag = find_lag(&tail, &head, 0);
                assert!(
                    lag.shift().abs() <= 112,
                    "{hertz} Hz moved by {}",
                    lag.shift()
                );
                let crossed = likeness(&tail[lag.tail..][..FADE], &head[lag.head..][..FADE]);
                assert!(
                    crossed > 0.6,
                    "{hertz} Hz crosses at a likeness of {crossed}"
                );
            }
        }
    }

    #[test]
    fn finds_no_lag_where_the_voice_goes_on_in_phase() {
        let tail = tone(100.0, 0.0, TAIL_FRAMES);
        assert_eq!(find_lag(&tail, &tail, 0), Lag::default());
    }

    #[test]
    fn finds_the_period_nearest_to_the_shift_it_wants() {
        let tail = tone(100.0, 0.0, TAIL_FRAMES);
        let earlier = find_lag(&tail, &tail, -130);
        assert_eq!(earlier.shift(), -100);
        let later = find_lag(&tail, &tail, 160);
        assert_eq!(later.shift(), 200);
    }

    #[test]
    fn takes_the_shift_it_wants_in_a_voice_unlike_the_tail() {
        let tail = vec![-0.5; TAIL_FRAMES];
        let head = vec![0.5; TAIL_FRAMES];
        assert_eq!(find_lag(&tail, &head, -70).shift(), -70);
    }

    #[test]
    fn finds_half_a_period_where_the_voice_goes_on_turned() {
        let tail = tone(100.0, 0.0, TAIL_FRAMES);
        let head = tone(100.0, PI, TAIL_FRAMES);
        let lag = find_lag(&tail, &head, 0);
        assert_eq!(lag.tail.max(lag.head), 50);
    }

    #[test]
    fn finds_no_lag_in_a_voice_unlike_the_tail() {
        let tail = vec![-0.5; TAIL_FRAMES];
        let head: Vec<f32> = tone(100.0, 0.0, TAIL_FRAMES)
            .iter()
            .map(|sample| 0.25 + 0.01 * sample)
            .collect();
        assert_eq!(find_lag(&tail, &head, 0), Lag::default());
    }

    #[test]
    fn blends_the_tail_into_the_head_after_what_it_keeps() {
        let tail = vec![1.0; 600];
        let head = vec![0.0; 400];
        let lag = Lag { tail: 10, head: 0 };
        let joined: Vec<f32> = blend(&tail, &head, lag).collect();
        assert_eq!(joined.len(), 410);
        assert!(
            joined[..10]
                .iter()
                .all(|sample| (sample - 1.0).abs() < f32::EPSILON)
        );
        assert!(joined[10] > 0.99 && joined[10 + FADE - 1] < 0.01);
        assert!(
            joined[10 + FADE..]
                .iter()
                .all(|sample| sample.abs() < f32::EPSILON)
        );
    }

    #[test]
    fn drops_the_head_a_lag_skips() {
        let tail = vec![1.0; 300];
        let head = vec![0.0; 400];
        let lag = Lag { tail: 0, head: 30 };
        assert_eq!(blend(&tail, &head, lag).count(), 370);
    }
}
