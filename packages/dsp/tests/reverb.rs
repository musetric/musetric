#[cfg(test)]
mod tests {
    use std::f32::consts::TAU;

    use musetric_dsp::reverb::{Choice, Ears, Kind, Level, Reverb};
    use rustfft::{FftPlannerScalar, num_complex::Complex32};
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: usize = 48_000;
    const MOMENT: usize = RATE / 50;
    const CALL: usize = 192;
    const QUALITY: f64 = 2.0;
    const VOICE_CORNER: f32 = 800.0;
    const OUTSIDE_ONE_DEVIATION: f64 = 0.317_3;

    #[expect(
        clippy::cast_precision_loss,
        reason = "a test lasts far less than 2^24 samples"
    )]
    const fn to_f32(value: usize) -> f32 {
        value as f32
    }

    fn noise(length: usize, amplitude: f32) -> Vec<f32> {
        let mut state = 3_u32;
        (0..length)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let unit = f32::from(u16::try_from(state >> 16).expect("16 bits")) / 32_768.0;
                (unit - 1.0) * amplitude
            })
            .collect()
    }

    fn sine(length: usize, amplitude: f32) -> Vec<f32> {
        (0..length)
            .map(|index| amplitude * libm::sinf(TAU * 220.0 * to_f32(index) / to_f32(RATE)))
            .collect()
    }

    fn darkened(samples: &[f32]) -> Vec<f32> {
        let pole = libm::expf(-TAU * VOICE_CORNER / to_f32(RATE));
        let mut state = 0.0;
        samples
            .iter()
            .map(|sample| {
                state = state * pole + sample * (1.0 - pole);
                state
            })
            .collect()
    }

    fn band(samples: &[f64], centre: f64) -> Vec<f64> {
        let omega = std::f64::consts::TAU * centre / f64::from(to_f32(RATE));
        let alpha = libm::sin(omega) / (2.0 * QUALITY);
        let scale = 1.0 + alpha;
        let feedback = [-2.0 * libm::cos(omega) / scale, (1.0 - alpha) / scale];
        let mut inputs = [0.0; 2];
        let mut outputs = [0.0; 2];
        samples
            .iter()
            .map(|sample| {
                let input = *sample;
                let output = alpha / scale * (input - inputs[1])
                    - feedback[0] * outputs[0]
                    - feedback[1] * outputs[1];
                inputs = [input, inputs[0]];
                outputs = [output, outputs[0]];
                output
            })
            .collect()
    }

    fn choice(kind: Kind, level: f32) -> Choice {
        Choice {
            kind,
            level: Level::new(level).expect("a level between 0 and 1"),
        }
    }

    fn settled(kind: Kind) -> Reverb {
        let mut reverb = Reverb::new();
        let mut wet = vec![[0.0; 2]; 4 * CALL];
        reverb.process(&vec![0.0; 4 * CALL], &mut wet, choice(kind, 1.0));
        reverb
    }

    fn play(reverb: &mut Reverb, dry: &[f32], chosen: impl Fn(usize) -> Choice) -> Vec<Ears> {
        let mut wet = vec![[0.0; 2]; dry.len()];
        for (call, (samples, ears)) in dry.chunks(CALL).zip(wet.chunks_mut(CALL)).enumerate() {
            reverb.process(samples, ears, chosen(call));
        }
        wet
    }

    fn whole(kind: Kind, dry: &[f32]) -> Vec<Ears> {
        play(&mut settled(kind), dry, |_| choice(kind, 1.0))
    }

    fn impulse(kind: Kind, length: usize) -> [Vec<f32>; 2] {
        let mut dry = vec![0.0; length];
        dry[0] = 1.0;
        let wet = whole(kind, &dry);
        [0, 1].map(|ear| wet.iter().map(|ears| ears[ear]).collect())
    }

    fn energy(samples: impl Iterator<Item = f32>) -> f64 {
        samples
            .map(|sample| f64::from(sample) * f64::from(sample))
            .sum()
    }

    fn steepest(ears: &[Ears]) -> f32 {
        ears.windows(2)
            .flat_map(|pair| [0, 1].map(|ear| (pair[1][ear] - pair[0][ear]).abs()))
            .fold(0.0, f32::max)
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
        let falls_to = |decibels: f64| {
            let rest = remaining[0] * libm::pow(10.0, decibels / 10.0);
            let index = remaining
                .iter()
                .position(|left| *left <= rest)
                .expect("the tail falls that far");
            f64::from(to_f32(index)) / f64::from(to_f32(RATE))
        };
        3.0 * (falls_to(-25.0) - falls_to(-5.0))
    }

    fn decay(samples: &[f32], centre: f64) -> f64 {
        let tail: Vec<f64> = samples.iter().copied().map(f64::from).collect();
        ring(&band(&band(&tail, centre), centre))
    }

    fn is_silent(wet: &[Ears]) -> bool {
        wet.iter().flatten().all(|ear| ear.abs() <= 0.0)
    }

    fn density(echoes: &[f32]) -> f64 {
        let deviation = energy(echoes.iter().copied()) / f64::from(to_f32(echoes.len()));
        let outside = echoes
            .iter()
            .filter(|echo| f64::from(**echo) * f64::from(**echo) > deviation)
            .count();
        f64::from(to_f32(outside)) / f64::from(to_f32(echoes.len())) / OUTSIDE_ONE_DEVIATION
    }

    fn mean_density(echoes: &[f32]) -> f64 {
        let (moments, _) = echoes.as_chunks::<MOMENT>();
        let summed: f64 = moments.iter().map(|moment| density(moment)).sum();
        summed / f64::from(to_f32(moments.len()))
    }

    #[test]
    fn is_silent_at_level_zero() {
        let dry = noise(2 * RATE, 0.3);
        let level = |call: usize| if call < 100 { 0.8 } else { 0.0 };
        for kind in Kind::ALL {
            let wet = play(&mut settled(kind), &dry, |call| choice(kind, level(call)));
            assert!(!is_silent(&wet[..100 * CALL]), "{kind:?}");
            assert!(is_silent(&wet[101 * CALL..]), "{kind:?}");
        }
    }

    #[test]
    fn rings_as_long_as_its_place_and_shorter_in_the_highs() {
        for (kind, lows, highs) in [
            (Kind::Room, 0.50, 0.27),
            (Kind::Plate, 1.17, 0.53),
            (Kind::Hall, 1.75, 0.65),
        ] {
            let [left, _] = impulse(kind, 4 * RATE);
            let found = [decay(&left, 500.0), decay(&left, 8_000.0)];
            let near = |seconds: f64, expected: f64| (seconds / expected - 1.0).abs() < 0.2;
            assert!(
                near(found[0], lows) && near(found[1], highs),
                "{kind:?} rings {found:?} s at 500 Hz and 8 kHz"
            );
        }
    }

    #[test]
    fn hides_its_echoes_in_each_other_and_gives_each_ear_its_own() {
        for kind in Kind::ALL {
            let ears = impulse(kind, RATE / 2);
            let [left, right] = ears.each_ref().map(|ear| &ear[RATE / 10..RATE / 5]);
            let found = [left, right].map(mean_density);
            assert!(
                found.iter().all(|dense| *dense > 0.8),
                "{kind:?} is {found:?} as dense as noise"
            );
            let both: f64 = left
                .iter()
                .zip(right)
                .map(|(one, other)| f64::from(*one) * f64::from(*other))
                .sum();
            let alike =
                both / libm::sqrt(energy(left.iter().copied()) * energy(right.iter().copied()));
            assert!(alike.abs() < 0.3, "the ears of {kind:?} are {alike} alike");
        }
    }

    #[test]
    fn sounds_alike_loud_in_every_kind() {
        let dry = darkened(&noise(10 * RATE, 0.6));
        for kind in Kind::ALL {
            let wet = whole(kind, &dry);
            let heard = energy(wet[RATE..].iter().flatten().copied()) / 2.0;
            let under = 10.0 * libm::log10(heard / energy(dry[RATE..].iter().copied()));
            assert!((-9.5..-4.5).contains(&under), "{kind:?} is {under} dB");
        }
    }

    #[test]
    fn stays_bounded_and_falls_to_exact_silence() {
        let mut dry = noise(4 * RATE, 1.0);
        dry[RATE] = f32::NAN;
        dry[RATE + 1] = f32::INFINITY;
        dry.resize(20 * RATE, 0.0);
        for kind in Kind::ALL {
            let wet = whole(kind, &dry);
            assert!(wet.iter().flatten().all(|ear| ear.abs() < 4.0), "{kind:?}");
            assert!(is_silent(&wet[19 * RATE..]), "{kind:?}");
        }
    }

    #[test]
    fn adds_no_more_than_its_loudest_wet_gain_at_any_frequency() {
        let size = 1 << 17;
        let loudest = |ear: Vec<f32>| {
            let mut spectrum: Vec<Complex32> = ear
                .into_iter()
                .map(|sample| Complex32::new(sample, 0.0))
                .collect();
            FftPlannerScalar::new()
                .plan_fft_forward(size)
                .process(&mut spectrum);
            spectrum[..size / 2]
                .iter()
                .map(|bin| libm::sqrtf(bin.norm_sqr()))
                .fold(0.0, f32::max)
        };
        for kind in Kind::ALL {
            let found = impulse(kind, size).map(loudest);
            assert!(
                found.iter().all(|gain| *gain <= kind.loudest_wet()),
                "{kind:?}: {found:?}"
            );
        }
    }

    #[test]
    fn changes_its_level_and_its_kind_without_a_step() {
        let dry = sine(8 * RATE, 0.5);
        let calm = Kind::ALL
            .map(|kind| steepest(&whole(kind, &dry)[RATE..]))
            .into_iter()
            .fold(0.0, f32::max);
        for calls in [3, 40, 130] {
            let kinds = play(&mut Reverb::new(), &dry, |call| {
                choice(Kind::ALL[(call / calls) % Kind::ALL.len()], 1.0)
            });
            let levels = play(&mut settled(Kind::Room), &dry, |call| {
                choice(Kind::Room, to_f32((call / calls) % 2))
            });
            for step in [steepest(&kinds), steepest(&levels)] {
                assert!(step < 2.0 * calm, "a change every {calls} calls: {step}");
            }
        }
    }

    #[test]
    fn comes_back_without_the_tail_it_left() {
        let mut dry = noise(RATE, 0.5);
        dry.resize(2 * RATE, 0.0);
        let mut reverb = settled(Kind::Hall);
        let wet = play(&mut reverb, &dry, |call| {
            let kind = if call * CALL < RATE {
                Kind::Hall
            } else {
                Kind::Room
            };
            choice(kind, 1.0)
        });
        assert!(energy(wet[RATE..RATE + 9_600].iter().flatten().copied()) > 0.0);
        let again = play(&mut reverb, &vec![0.0; RATE], |_| choice(Kind::Hall, 1.0));
        assert!(is_silent(&again));
    }
}
