use crate::{gap::fade, page_mix::FADE_FRAMES};

pub const FADE: usize = to_frames(FADE_FRAMES);
pub const REACH: usize = 384;
pub const TAIL_FRAMES: usize = REACH + FADE;
pub const SCORES: usize = 2 * REACH + 1;
const LANES: usize = 8;
const LIKENESS: f32 = 0.5;
const NEAR_BEST: f32 = 0.95;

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

fn power(samples: &[f32]) -> f64 {
    samples
        .iter()
        .map(|sample| f64::from(*sample) * f64::from(*sample))
        .sum()
}

fn slide(power: f64, leaving: f32, entering: f32) -> f64 {
    let gone = f64::from(leaving);
    let come = f64::from(entering);
    (power - gone * gone + come * come).max(0.0)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a likeness lies between -1 and 1"
)]
fn likeness(cross: f32, tail: f64, head: f64) -> f32 {
    let power = tail * head;
    if power > f64::from(f32::MIN_POSITIVE) {
        (f64::from(cross) / power.sqrt()) as f32
    } else {
        0.0
    }
}

fn is_peak(scores: &[f32], index: usize, floor: f32) -> bool {
    let score = scores[index];
    let before = index.checked_sub(1).and_then(|at| scores.get(at));
    let after = scores.get(index + 1);
    score >= floor
        && before.is_none_or(|near| score >= *near)
        && after.is_none_or(|near| score >= *near)
}

fn pick(scores: &[f32], earlier: usize) -> Lag {
    let best = scores.iter().copied().fold(f32::MIN, f32::max);
    if best < LIKENESS {
        return Lag::default();
    }
    let floor = best * NEAR_BEST;
    let nearest = (0..scores.len())
        .filter(|index| is_peak(scores, *index, floor))
        .min_by(|first, second| {
            let distance = first.abs_diff(earlier).cmp(&second.abs_diff(earlier));
            distance.then(scores[*second].total_cmp(&scores[*first]))
        });
    match nearest {
        Some(index) if index < earlier => Lag {
            tail: 0,
            head: earlier - index,
        },
        Some(index) => Lag {
            tail: index - earlier,
            head: 0,
        },
        None => Lag::default(),
    }
}

#[must_use]
pub fn find_lag(tail: &[f32], head: &[f32], scores: &mut Vec<f32>) -> Lag {
    let width = FADE.min(tail.len()).min(head.len());
    scores.clear();
    if width == 0 {
        return Lag::default();
    }
    let later = REACH.min(tail.len() - width);
    let earlier = REACH.min(head.len() - width);
    let fixed_tail = &tail[..width];
    let fixed_head = &head[..width];
    let tail_power = power(fixed_tail);
    let head_power = power(fixed_head);
    let mut moved_head_power = power(&head[earlier..earlier + width]);
    for shift in (1..=earlier).rev() {
        let moved_head = &head[shift..shift + width];
        let cross_power = cross(fixed_tail, moved_head);
        scores.push(likeness(cross_power, tail_power, moved_head_power));
        moved_head_power = slide(moved_head_power, head[shift + width - 1], head[shift - 1]);
    }
    let mut moved_tail_power = tail_power;
    for shift in 0..=later {
        let moved_tail = &tail[shift..shift + width];
        let cross_power = cross(moved_tail, fixed_head);
        scores.push(likeness(cross_power, moved_tail_power, head_power));
        if shift < later {
            moved_tail_power = slide(moved_tail_power, tail[shift], tail[shift + width]);
        }
    }
    pick(scores, earlier)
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

    use super::{FADE, Lag, SCORES, TAIL_FRAMES, blend, find_lag};

    #[expect(
        clippy::cast_precision_loss,
        reason = "a test signal lasts a few thousand frames"
    )]
    fn tone(period: f32, turned: f32, frames: usize) -> Vec<f32> {
        (0..frames)
            .map(|frame| libm::sinf(TAU * frame as f32 / period + turned))
            .collect()
    }

    #[test]
    fn finds_no_lag_where_the_voice_goes_on_in_phase() {
        let tail = tone(100.0, 0.0, TAIL_FRAMES);
        let mut scores = Vec::with_capacity(SCORES);
        assert_eq!(find_lag(&tail, &tail, &mut scores), Lag::default());
    }

    #[test]
    fn finds_half_a_period_where_the_voice_goes_on_turned() {
        let tail = tone(100.0, 0.0, TAIL_FRAMES);
        let head = tone(100.0, PI, TAIL_FRAMES);
        let mut scores = Vec::with_capacity(SCORES);
        let lag = find_lag(&tail, &head, &mut scores);
        assert_eq!(lag.tail.max(lag.head), 50);
        assert!(scores.len() <= SCORES);
    }

    #[test]
    fn finds_no_lag_in_a_voice_unlike_the_tail() {
        let tail = vec![-0.5; TAIL_FRAMES];
        let head: Vec<f32> = tone(100.0, 0.0, TAIL_FRAMES)
            .iter()
            .map(|sample| 0.25 + 0.01 * sample)
            .collect();
        let mut scores = Vec::with_capacity(SCORES);
        assert_eq!(find_lag(&tail, &head, &mut scores), Lag::default());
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
