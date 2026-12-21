use musetric_dsp::cancel::{Take, take_out_song};

const LENGTH: usize = 72_000;

#[derive(Clone, Copy)]
enum Case {
    Stable,
    QuietBoth,
    QuietEcho,
    VoicePause,
    QuietAttack,
}

#[expect(clippy::cast_precision_loss, reason = "the technical signal is short")]
fn envelope(case: Case, frame: usize) -> f32 {
    if matches!(case, Case::Stable | Case::VoicePause) || frame < LENGTH - 2_640 {
        1.0
    } else if frame >= LENGTH - 2_400 {
        0.05
    } else {
        1.0 - 0.95 * (frame - (LENGTH - 2_640)) as f32 / 240.0
    }
}

#[expect(clippy::cast_precision_loss, reason = "the draw keeps only 24 bits")]
fn reference() -> Vec<[f32; 2]> {
    let mut state = 0x1973_0001_u64;
    (0..LENGTH)
        .map(|_| {
            std::array::from_fn(|_| {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1);
                ((state >> 40) as f32 / (1_u32 << 24) as f32 - 0.5) * 0.2
            })
        })
        .collect()
}

#[expect(clippy::cast_precision_loss, reason = "the technical signal is short")]
fn voice(case: Case, played: &[[f32; 2]]) -> Vec<f32> {
    (0..LENGTH)
        .map(|i| {
            let volume = match case {
                Case::QuietBoth | Case::QuietAttack => envelope(case, i),
                Case::VoicePause if (LENGTH - 6_000..LENGTH - 2_400).contains(&i) => 0.0,
                Case::VoicePause => 6.0,
                _ => 1.0,
            };
            let phase = std::f32::consts::TAU * i as f32 / 48_000.0;
            let consonant = if i % 4_800 > 3_600 {
                played[(i + 3_219) % LENGTH][1] * 0.1
            } else {
                0.0
            };
            let attack = if matches!(case, Case::QuietAttack) && i >= LENGTH - 960 {
                let ramp = ((i - (LENGTH - 960)) as f32 / 240.0).min(1.0);
                ramp * 0.004 * libm::sinf(1_500.0 * phase)
            } else {
                0.0
            };
            volume * (0.02 * libm::sinf(440.0 * phase) + consonant) + attack
        })
        .collect()
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the interval is far below 2^52 frames"
)]
fn rms(signal: &[f32], from: usize, to: usize) -> f64 {
    (signal[from..to]
        .iter()
        .map(|v| f64::from(*v).powi(2))
        .sum::<f64>()
        / (to - from) as f64)
        .sqrt()
}

fn check(case: Case, played: &[[f32; 2]]) {
    let voice = voice(case, played);
    let heard: Vec<f32> = (0..LENGTH)
        .map(|i| {
            voice[i]
                + played
                    .get(i + 134)
                    .map_or(0.0, |p| envelope(case, i) * (0.4 * p[0] + 0.2 * p[1]))
        })
        .collect();
    let clean = take_out_song(
        &Take {
            sung: &heard,
            played,
            sample_rate: 48_000,
            hint: None,
        },
        &1,
    )
    .take;
    let error: Vec<f32> = clean
        .iter()
        .zip(&voice)
        .map(|(output, sample)| output - sample)
        .collect();
    let last = LENGTH - 2_400;
    match case {
        Case::Stable => assert!(rms(&clean, last, LENGTH) < rms(&heard, last, LENGTH) * 0.4),
        Case::QuietBoth => assert!(rms(&clean, last, LENGTH) < 0.007),
        Case::QuietEcho => assert!(rms(&error, last, LENGTH) < 0.034),
        Case::VoicePause => {
            assert!(rms(&error, last, LENGTH) < 0.085);
            assert!(rms(&clean, LENGTH - 5_040, LENGTH - 2_640) < 0.004);
        }
        Case::QuietAttack => {
            assert!(rms(&error, last, LENGTH) < 0.007);
            assert!(rms(&error, LENGTH - 960, LENGTH) < 0.004);
            assert!(rms(&error, LENGTH - 1_920, LENGTH - 960) < 0.004);
        }
    }
    assert!(clean.iter().all(|sample| sample.is_finite()));
}

#[test]
fn changing_acoustic_path() {
    let played = reference();
    for case in [
        Case::Stable,
        Case::QuietBoth,
        Case::QuietEcho,
        Case::VoicePause,
        Case::QuietAttack,
    ] {
        check(case, &played);
    }
}
