#[cfg(test)]
mod tests {
    use std::{f32::consts::TAU, iter::zip};

    use musetric_dsp::reverb::{LOUDEST_WET, Level, Reverb};
    use rustfft::{FftPlannerScalar, num_complex::Complex32};
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: usize = 48_000;
    const CALL: usize = 192;
    const SETTLED: usize = 5 * RATE;
    const REFLECTIONS: usize = RATE / 20;
    const QUALITY: f64 = 2.0;
    const VOICE_CORNER: f32 = 800.0;

    #[expect(
        clippy::cast_precision_loss,
        reason = "a test lasts far less than 2^24 samples"
    )]
    const fn to_f32(value: usize) -> f32 {
        value as f32
    }

    fn noise(length: usize, seed: u32, amplitude: f32) -> Vec<f32> {
        let mut state = seed;
        (0..length)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let unit = f32::from(u16::try_from(state >> 16).expect("16 bits")) / 32_768.0;
                (unit - 1.0) * amplitude
            })
            .collect()
    }

    fn sine(frequency: f32, length: usize, amplitude: f32) -> Vec<f32> {
        (0..length)
            .map(|index| amplitude * libm::sinf(TAU * frequency * to_f32(index) / to_f32(RATE)))
            .collect()
    }

    fn darkened(samples: &[f32], corner: f32) -> Vec<f32> {
        let pole = libm::expf(-TAU * corner / to_f32(RATE));
        let mut state = 0.0;
        samples
            .iter()
            .map(|sample| {
                state = state * pole + sample * (1.0 - pole);
                state
            })
            .collect()
    }

    fn band(samples: &[f32], centre: f64) -> Vec<f64> {
        let omega = std::f64::consts::TAU * centre / f64::from(to_f32(RATE));
        let alpha = libm::sin(omega) / (2.0 * QUALITY);
        let scale = 1.0 + alpha;
        let feedback = [-2.0 * libm::cos(omega) / scale, (1.0 - alpha) / scale];
        let mut inputs = [0.0; 2];
        let mut outputs = [0.0; 2];
        samples
            .iter()
            .map(|sample| {
                let input = f64::from(*sample);
                let output = alpha / scale * (input - inputs[1])
                    - feedback[0] * outputs[0]
                    - feedback[1] * outputs[1];
                inputs = [input, inputs[0]];
                outputs = [output, outputs[0]];
                output
            })
            .collect()
    }

    fn level(value: f32) -> Level {
        Level::new(value).expect("a level between 0 and 1")
    }

    fn play(reverb: &mut Reverb, dry: &[f32], levels: impl Fn(usize) -> f32) -> Vec<f32> {
        let mut output = dry.to_vec();
        for (call, samples) in output.chunks_mut(CALL).enumerate() {
            reverb.process(samples, level(levels(call)));
        }
        output
    }

    fn at_level(value: f32) -> Reverb {
        let mut reverb = Reverb::new();
        reverb.process(&mut [0.0; CALL], level(value));
        reverb
    }

    fn impulse(length: usize) -> Vec<f32> {
        let mut dry = vec![0.0; length];
        dry[0] = 1.0;
        let output = play(&mut at_level(1.0), &dry, |_| 1.0);
        wet(&dry, &output)
    }

    fn wet(dry: &[f32], output: &[f32]) -> Vec<f32> {
        zip(dry, output)
            .map(|(before, after)| after - before)
            .collect()
    }

    fn energy(samples: &[f32]) -> f64 {
        samples
            .iter()
            .map(|sample| f64::from(*sample) * f64::from(*sample))
            .sum()
    }

    fn decibels(ratio: f64) -> f64 {
        10.0 * libm::log10(ratio)
    }

    fn bits(samples: &[f32]) -> Vec<u32> {
        samples.iter().map(|sample| sample.to_bits()).collect()
    }

    fn steepest(samples: &[f32]) -> f32 {
        samples
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .fold(0.0, f32::max)
    }

    fn seconds_until(levels: &[f64], below: f64) -> f64 {
        let index = levels
            .iter()
            .position(|decibel| *decibel <= below)
            .expect("the tail falls that far");
        f64::from(to_f32(index)) / f64::from(to_f32(RATE))
    }

    fn ring(tail: &[f64]) -> f64 {
        let mut summed = 0.0;
        let mut remaining: Vec<f64> = tail
            .iter()
            .rev()
            .map(|sample| {
                summed += sample * sample;
                summed
            })
            .collect();
        remaining.reverse();
        let total = remaining[0];
        let levels: Vec<f64> = remaining
            .iter()
            .map(|rest| decibels(rest / total))
            .collect();
        3.0 * (seconds_until(&levels, -25.0) - seconds_until(&levels, -5.0))
    }

    #[test]
    fn leaves_the_voice_dry_at_level_zero() {
        let mut dry = noise(2 * RATE, 7, 0.3);
        dry[RATE..RATE + CALL].fill(-0.0);
        let mut reverb = Reverb::new();
        assert_eq!(bits(&play(&mut reverb, &dry, |_| 0.0)), bits(&dry));

        let mut faded = at_level(0.8);
        let output = play(&mut faded, &dry, |call| if call < 100 { 0.8 } else { 0.0 });
        assert_ne!(bits(&output[..100 * CALL]), bits(&dry[..100 * CALL]));
        assert_eq!(bits(&output[101 * CALL..]), bits(&dry[101 * CALL..]));
    }

    #[test]
    fn rings_for_about_four_tenths_of_a_second() {
        let tail: Vec<f64> = impulse(2 * RATE)
            .iter()
            .map(|sample| f64::from(*sample))
            .collect();
        let seconds = ring(&tail);
        assert!((0.35..0.45).contains(&seconds), "it rings {seconds} s");
    }

    #[test]
    fn damps_the_highs_faster_than_the_lows() {
        let tail = impulse(2 * RATE);
        let low = ring(&band(&tail, 500.0)[REFLECTIONS..]);
        let high = ring(&band(&tail, 12_000.0)[REFLECTIONS..]);
        assert!(high < 0.8 * low, "500 Hz rings {low} s, 12 kHz {high} s");
    }

    #[test]
    fn sounds_six_decibels_under_a_voice() {
        let dry = darkened(&noise(10 * RATE, 3, 0.6), VOICE_CORNER);
        let tail = wet(&dry, &play(&mut at_level(1.0), &dry, |_| 1.0));
        let under = decibels(energy(&tail[RATE..]) / energy(&dry[RATE..]));
        assert!((-7.0..-5.0).contains(&under), "the reverb is {under} dB");
    }

    #[test]
    fn falls_to_exact_silence_after_the_voice() {
        let mut dry = noise(RATE, 13, 0.5);
        dry.resize(SETTLED + RATE, 0.0);
        let output = play(&mut at_level(1.0), &dry, |_| 1.0);
        assert_eq!(bits(&output[SETTLED..]), bits(&dry[SETTLED..]));
    }

    #[test]
    fn stays_bounded_after_loud_and_broken_samples() {
        let mut dry = noise(10 * RATE, 11, 1.0);
        for (sample, tone) in zip(&mut dry[2 * RATE..], sine(2_000.0, 8 * RATE, 1.0)) {
            *sample = 0.5 * *sample + tone;
        }
        let broken = [RATE, RATE + 1, 3 * RATE];
        dry[broken[0]] = f32::NAN;
        dry[broken[1]] = f32::INFINITY;
        dry[broken[2]] = f32::NEG_INFINITY;
        let output = play(&mut at_level(1.0), &dry, |_| 1.0);
        for (index, sample) in output.iter().enumerate() {
            if !broken.contains(&index) {
                assert!(
                    sample.is_finite() && sample.abs() < 4.0,
                    "{sample} at {index}"
                );
            }
        }
    }

    #[test]
    fn adds_no_more_than_its_loudest_wet_gain_at_any_frequency() {
        let size = 1 << 17;
        let mut spectrum: Vec<Complex32> = impulse(size)
            .into_iter()
            .map(|sample| Complex32::new(sample, 0.0))
            .collect();
        FftPlannerScalar::new()
            .plan_fft_forward(size)
            .process(&mut spectrum);
        let loudest = spectrum[..size / 2]
            .iter()
            .map(|bin| libm::sqrtf(bin.norm_sqr()))
            .fold(0.0, f32::max);
        assert!(
            loudest <= LOUDEST_WET && loudest > 0.9 * LOUDEST_WET,
            "{loudest}"
        );
    }

    #[test]
    fn glides_between_levels_without_a_step() {
        let dry = sine(220.0, 4 * RATE, 0.5);
        let steady = play(&mut at_level(1.0), &dry, |_| 1.0);
        let changing = play(&mut Reverb::new(), &dry, |call| {
            if (call / 10) % 2 == 0 { 0.0 } else { 1.0 }
        });
        assert!(steepest(&changing) < steepest(&steady) + 0.005);
    }
}
