const WINDOW_MS: usize = 5;
const START_MS: usize = 1;
const RAMP_MS: usize = 1;
const REQUIRED_WINDOWS: usize = 4;

#[derive(Default)]
struct Power {
    heard: f64,
    remaining: f64,
}

fn power(heard: &[f32], echo: &[f32]) -> Power {
    let mut total = Power::default();
    for (&sample, &predicted) in heard.iter().zip(echo) {
        total.heard += f64::from(sample).powi(2);
        total.remaining += (f64::from(sample) - f64::from(predicted)).powi(2);
    }
    total
}

fn problematic_tail(heard: &[f32], echo: &[f32], window: usize) -> Option<usize> {
    let mut start = heard.len();
    let mut count = 0;
    while start >= window {
        let before = start - window;
        let p = power(&heard[before..start], &echo[before..start]);
        if p.remaining <= p.heard * 4.0 || p.remaining <= 1e-12 {
            break;
        }
        start = before;
        count += 1;
    }
    let prior_size = REQUIRED_WINDOWS.checked_mul(window)?;
    let prior_end = start.checked_sub(window)?;
    let before = prior_end.checked_sub(prior_size)?;
    if count < REQUIRED_WINDOWS {
        return None;
    }
    for at in (before..prior_end).step_by(window) {
        let p = power(&heard[at..at + window], &echo[at..at + window]);
        if p.heard <= 1e-12 || p.remaining > p.heard {
            return None;
        }
    }
    let prior = power(&heard[before..prior_end], &echo[before..prior_end]);
    let tail = power(
        &heard[heard.len() - prior_size..],
        &echo[echo.len() - prior_size..],
    );
    (prior.heard > tail.heard * 4.0).then_some(start)
}

#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "windows are short and the gain lies between zero and one"
)]
pub(super) fn subtract(heard: &[f32], echo: &mut [f32], sample_rate: u32) {
    let window = (sample_rate as usize * WINDOW_MS / 1_000).max(1);
    let short = (sample_rate as usize * START_MS / 1_000).max(1);
    let ramp = (sample_rate as usize * RAMP_MS / 1_000).max(1);
    let start = problematic_tail(heard, echo, window).unwrap_or(heard.len());
    let mut cross = 0.0_f64;
    let mut energy = 0.0_f64;
    let mut end = start;
    let mut previous = 0.0_f32;
    let mut begun = false;
    let mut into = 0_usize;
    let mut short_heard = 0.0_f64;
    let mut short_remaining = 0.0_f64;
    for at in 0..heard.len() {
        let predicted = echo[at];
        if at < start {
            echo[at] = heard[at] - predicted;
            continue;
        }
        let wanted = at.saturating_add(window).min(heard.len());
        while end < wanted {
            let ahead = f64::from(echo[end]);
            cross += f64::from(heard[end]) * ahead;
            energy += ahead * ahead;
            end += 1;
        }
        if at > start {
            let leaving = at - 1;
            let old = f64::from(previous);
            cross -= f64::from(heard[leaving]) * old;
            energy -= old * old;
        }
        let original = heard[at] - predicted;
        if !begun {
            short_heard += f64::from(heard[at]).powi(2);
            short_remaining += f64::from(original).powi(2);
            if at - start >= short {
                let leaving = at - short;
                short_heard -= f64::from(heard[leaving]).powi(2);
                short_remaining -= f64::from(echo[leaving]).powi(2);
            }
            begun = at - start + 1 >= short && short_remaining > short_heard * 4.0;
            if !begun {
                echo[at] = original;
                previous = predicted;
                continue;
            }
        }
        let ratio = if energy > 1e-24 { cross / energy } else { 1.0 };
        let bounded = ratio.clamp(0.0, 0.5);
        let projected = bounded * (1.0 + 2.0 * bounded);
        into = (into + 1).min(ramp);
        let blend = into as f64 / ramp as f64;
        let gain = 1.0 - blend * (1.0 - projected);
        echo[at] = heard[at] - predicted * gain as f32;
        previous = predicted;
    }
}

#[cfg(test)]
mod tests {
    use super::{problematic_tail, subtract as subtract_in_place};

    fn subtract(heard: &[f32], echo: &[f32], rate: u32) -> Vec<f32> {
        let mut samples = echo.to_vec();
        subtract_in_place(heard, &mut samples, rate);
        samples
    }

    #[test]
    fn changes_only_the_confirmed_conflicting_end() {
        let echo: Vec<f32> = (0..4_800)
            .map(|i| if i % 2 == 0 { 0.25 } else { -0.25 })
            .collect();
        let heard: Vec<f32> = echo
            .iter()
            .enumerate()
            .map(|(i, value)| value * if i < 2_880 { 1.0 } else { 0.01 })
            .collect();
        assert_eq!(problematic_tail(&heard, &echo, 240), Some(2_880));
        let cleaned = subtract(&heard, &echo, 48_000);
        for i in 0..2_880 {
            assert_eq!(cleaned[i], heard[i] - echo[i]);
        }
        assert!(cleaned[2_976..].iter().all(|sample| sample.abs() < 0.000_1));

        let mut recovered = heard.clone();
        recovered[4_560..].copy_from_slice(&echo[4_560..]);
        assert_eq!(problematic_tail(&recovered, &echo, 240), None);
        let recovered_cleaned = subtract(&recovered, &echo, 48_000);
        for i in 0..echo.len() {
            assert_eq!(recovered_cleaned[i], recovered[i] - echo[i]);
        }
    }

    #[test]
    fn leaves_silence_and_short_or_partial_windows_unchanged() {
        for length in [0, 1, 239, 240, 241, 959, 961] {
            let heard = vec![0.0; length];
            let echo = vec![0.0; length];
            assert_eq!(subtract(&heard, &echo, 48_000), heard);
        }
    }

    #[test]
    fn finds_a_non_aligned_tail_without_changing_the_transition() {
        for rate in [44_100_u32, 48_000, 96_000] {
            let window = rate as usize * 5 / 1_000;
            for extra in [1, window / 2, window - 1] {
                check_non_aligned(rate, window, extra);
            }
        }
    }

    fn check_non_aligned(rate: u32, window: usize, extra: usize) {
        let length = 20 * window + extra;
        let cut = 12 * window;
        let echo: Vec<f32> = (0..length)
            .map(|i| if i % 2 == 0 { 0.25 } else { -0.25 })
            .collect();
        let heard: Vec<f32> = echo
            .iter()
            .enumerate()
            .map(|(i, value)| value * if i < cut { 1.0 } else { 0.01 })
            .collect();
        let start = problematic_tail(&heard, &echo, window).expect("a conflicting tail");
        assert!(start >= cut - window && start <= cut + window);
        let cleaned = subtract(&heard, &echo, rate);
        for i in 0..cut {
            assert_eq!(cleaned[i], heard[i] - echo[i]);
        }
        assert!(
            cleaned[cut + window..]
                .iter()
                .all(|sample| sample.abs() < 0.000_1)
        );
        let baseline_step = (heard[cut] - echo[cut]) - (heard[cut - 1] - echo[cut - 1]);
        assert!(((cleaned[cut] - cleaned[cut - 1]) - baseline_step).abs() < 0.000_1);
    }

    #[test]
    fn needs_four_bad_windows_and_does_not_change_an_empty_prediction() {
        let window = 240;
        let echo: Vec<f32> = (0..window * 12)
            .map(|i| if i % 2 == 0 { 0.25 } else { -0.25 })
            .collect();
        for count in [3, 4] {
            let cut = echo.len() - count * window;
            let heard: Vec<f32> = echo
                .iter()
                .enumerate()
                .map(|(i, value)| value * if i < cut { 1.0 } else { 0.01 })
                .collect();
            assert_eq!(
                problematic_tail(&heard, &echo, window),
                if count == 4 { Some(cut) } else { None }
            );
            assert_eq!(subtract(&heard, &vec![0.0; echo.len()], 48_000), heard);
        }
    }

    #[test]
    fn requires_a_strict_power_conflict() {
        let window = 240;
        let echo = vec![0.375; window * 12];
        let cut = echo.len() - 4 * window;
        for (tail, expected) in [(0.125, None), (0.126, None), (0.124, Some(cut))] {
            let heard: Vec<f32> = (0..echo.len())
                .map(|i| if i < cut { 0.375 } else { tail })
                .collect();
            assert_eq!(problematic_tail(&heard, &echo, window), expected);
        }
    }

    #[test]
    fn keeps_the_length_of_a_long_conflicting_tail() {
        let cut = 48_000;
        let echo = vec![0.25; 480_000];
        let heard: Vec<f32> = echo
            .iter()
            .enumerate()
            .map(|(i, value)| value * if i < cut { 1.0 } else { 0.01 })
            .collect();
        let clean = subtract(&heard, &echo, 48_000);
        assert_eq!(clean.len(), heard.len());
        assert_eq!(clean[cut - 1], heard[cut - 1] - echo[cut - 1]);
        assert!(
            clean[cut + 240..]
                .iter()
                .all(|sample| sample.abs() < 0.000_1)
        );
    }

    #[test]
    #[expect(clippy::cast_precision_loss, reason = "the synthetic signal is short")]
    fn isolated_crossing_before_a_drop_keeps_the_previous_signal() {
        let length = 5_039;
        let cut = 2_880;
        let echo: Vec<f32> = (0..length)
            .map(|i| 0.25 * libm::sinf(i as f32 * 0.103))
            .collect();
        let mut heard: Vec<f32> = echo
            .iter()
            .enumerate()
            .map(|(i, value)| value * if i < cut { 1.0 } else { 0.01 })
            .collect();
        heard[cut - 1] = 0.0;
        let cleaned = subtract(&heard, &echo, 48_000);
        for i in 0..cut {
            assert_eq!(cleaned[i], heard[i] - echo[i]);
        }
        assert!(cleaned[cut + 240..].iter().map(|v| v * v).sum::<f32>() < 0.000_1);
    }

    #[test]
    fn handles_every_transition_phase_without_changing_the_past() {
        let window = 240;
        let echo: Vec<f32> = (0..4_800)
            .map(|i| if i % 2 == 0 { 0.25 } else { -0.25 })
            .collect();
        for offset in 0..window {
            let cut = 2_880 + offset;
            let heard: Vec<f32> = echo
                .iter()
                .enumerate()
                .map(|(i, value)| value * if i < cut { 1.0 } else { 0.01 })
                .collect();
            let clean = subtract(&heard, &echo, 48_000);
            for i in 0..cut {
                assert_eq!(clean[i], heard[i] - echo[i], "offset {offset}, frame {i}");
            }
            assert!(
                clean[clean.len() - window..]
                    .iter()
                    .all(|x| x.abs() < 0.000_1),
                "offset {offset}"
            );
        }
    }

    #[test]
    #[expect(clippy::cast_precision_loss, reason = "the synthetic signal is short")]
    fn eases_the_echo_correction_without_a_new_large_step() {
        let length = 5_039;
        let cut = 2_880;
        let echo: Vec<f32> = (0..length)
            .map(|i| 0.25 * libm::sinf(i as f32 * 0.103))
            .collect();
        let heard: Vec<f32> = echo
            .iter()
            .enumerate()
            .map(|(i, value)| value * if i < cut { 1.0 } else { 0.01 })
            .collect();
        let baseline: Vec<f32> = heard.iter().zip(&echo).map(|(h, e)| h - e).collect();
        let cleaned = subtract(&heard, &echo, 48_000);
        let first = cleaned
            .iter()
            .zip(&baseline)
            .position(|(a, b)| a.to_bits() != b.to_bits())
            .expect("the tail was corrected");
        assert!(first >= cut);
        let from = first.saturating_sub(48).max(1);
        let to = (first + 96).min(length);
        let max_step = |signal: &[f32]| {
            (from..to)
                .map(|i| (signal[i] - signal[i - 1]).abs())
                .fold(0.0_f32, f32::max)
        };
        assert!(max_step(&cleaned) <= max_step(&baseline) + 0.02);
    }

    #[test]
    #[expect(clippy::cast_precision_loss, reason = "the synthetic signal is short")]
    fn a_transient_in_the_corrected_tail_does_not_create_a_larger_step() {
        let length = 7_200;
        let cut = 3_600;
        let transient = 6_000;
        let echo: Vec<f32> = (0..length)
            .map(|i| 0.25 * libm::sinf(i as f32 * 0.103))
            .collect();
        let mut heard: Vec<f32> = echo
            .iter()
            .enumerate()
            .map(|(i, value)| value * if i < cut { 1.0 } else { 0.01 })
            .collect();
        heard[transient] += 0.1;
        let baseline: Vec<f32> = heard.iter().zip(&echo).map(|(h, e)| h - e).collect();
        let cleaned = subtract(&heard, &echo, 48_000);
        assert!(
            cleaned[transient..]
                .iter()
                .zip(&baseline[transient..])
                .any(|(a, b)| a.to_bits() != b.to_bits())
        );
        let from = transient - 48;
        let to = transient + 96;
        let max_step = |signal: &[f32]| {
            (from..to)
                .map(|i| (signal[i] - signal[i - 1]).abs())
                .fold(0.0_f32, f32::max)
        };
        assert!(max_step(&cleaned) <= max_step(&baseline) + 0.02);
    }
}
