#[cfg(test)]
mod tests {
    use std::f32::consts::TAU;

    use musetric_dsp::voice_level::{VoiceHeard, VoiceLevelMeter};
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const SECOND: usize = 48_000;
    const QUANTUM: usize = 128;

    fn amplitude(db: f32) -> f32 {
        libm::powf(10.0, db / 20.0)
    }

    fn room(seconds: f32, rms_db: f32, seed: &mut u32) -> Vec<f32> {
        let scale = amplitude(rms_db) * 3f32.sqrt();
        (0..sample_count(seconds))
            .map(|_| {
                *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let unit = f32::from(u16::try_from(*seed >> 16).expect("16 bits")) / 32_768.0 - 1.0;
                unit * scale
            })
            .collect()
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a few seconds of frames"
    )]
    fn sample_count(seconds: f32) -> usize {
        (seconds * 48_000.0) as usize
    }

    #[expect(clippy::cast_precision_loss, reason = "a few seconds of frames")]
    fn sing(samples: &mut [f32], peak_db: f32) {
        let peak = amplitude(peak_db);
        for (index, sample) in samples.iter_mut().enumerate() {
            *sample += peak * libm::sinf(TAU * 1_000.0 * index as f32 / 48_000.0);
        }
    }

    fn measure(floor: &[f32], singing: &[f32]) -> Result<VoiceHeard, String> {
        let mut meter = VoiceLevelMeter::create(RATE).map_err(|error| error.to_string())?;
        for quantum in floor.chunks(QUANTUM) {
            meter.hear(quantum);
        }
        meter.begin_singing();
        for quantum in singing.chunks(QUANTUM) {
            meter.hear(quantum);
        }
        meter.finish().map_err(|error| error.to_string())
    }

    fn near(value: f64, expected: f64, within: f64) -> bool {
        (value - expected).abs() <= within
    }

    #[test]
    fn measures_a_quiet_voice_that_stands_over_a_quiet_room() {
        let mut seed = 7;
        let floor = room(1.5, -75.0, &mut seed);
        let mut singing = room(8.0, -75.0, &mut seed);
        sing(&mut singing[3 * SECOND..], -52.0);
        let heard = measure(&floor, &singing).expect("the voice is measured");
        assert!(near(heard.floor_db, -75.0, 0.5), "{heard:?}");
        assert!(near(heard.sung_seconds, 5.0, 0.15), "{heard:?}");
        assert!(near(heard.singing_seconds, 8.0, 0.01), "{heard:?}");
        let loudness = heard.loudness_db.expect("a loudness");
        assert!(near(loudness, -52.0, 0.3), "{heard:?}");
        let over = heard.over_floor_db.expect("a distance over the room");
        assert!(near(over, 20.0, 0.5), "{heard:?}");
        assert!(near(heard.lost_seconds, 0.0, f64::EPSILON), "{heard:?}");
    }

    #[test]
    fn counts_no_singing_that_the_song_in_the_microphone_drowns() {
        let mut seed = 11;
        let floor = room(1.5, -30.0, &mut seed);
        let mut singing = room(8.0, -30.0, &mut seed);
        sing(&mut singing, -30.0);
        let heard = measure(&floor, &singing).expect("the room is measured");
        assert!(near(heard.sung_seconds, 0.0, f64::EPSILON), "{heard:?}");
        assert_eq!(heard.loudness_db, None);
        assert_eq!(heard.over_floor_db, None);
    }

    #[test]
    fn counts_only_two_brief_blocks_above_the_background() {
        let mut seed = 12;
        let floor = room(1.5, -75.0, &mut seed);
        let mut singing = room(8.0, -75.0, &mut seed);
        sing(&mut singing[SECOND..SECOND + SECOND / 5], -45.0);
        let heard = measure(&floor, &singing).expect("the room is measured");
        assert!(near(heard.sung_seconds, 0.2, 0.001), "{heard:?}");
        assert!(near(heard.singing_seconds, 8.0, 0.001), "{heard:?}");
    }

    #[test]
    fn a_background_that_becomes_louder_can_also_pass_the_energy_gate() {
        let mut seed = 13;
        let floor = room(1.5, -75.0, &mut seed);
        let background = room(8.0, -50.0, &mut seed);
        let heard = measure(&floor, &background).expect("the background is measured");
        assert!(near(heard.sung_seconds, 8.0, 0.001), "{heard:?}");
        assert!(heard.loudness_db.is_some(), "{heard:?}");
    }

    #[test]
    fn measures_a_voice_over_a_microphone_of_digital_silence() {
        let floor = vec![0.0; sample_count(1.5)];
        let mut singing = vec![0.0; sample_count(8.0)];
        sing(&mut singing[4 * SECOND..], -40.0);
        let heard = measure(&floor, &singing).expect("the voice is measured");
        assert!(near(heard.sung_seconds, 4.0, 0.15), "{heard:?}");
        assert!(
            near(heard.loudness_db.expect("a loudness"), -40.0, 0.3),
            "{heard:?}"
        );
    }

    #[test]
    fn measures_a_voice_that_arrives_with_holes_as_loud_as_it_is() {
        let mut seed = 5;
        let floor = room(1.5, -75.0, &mut seed);
        let mut singing = room(8.0, -75.0, &mut seed);
        sing(&mut singing, -40.0);
        for stretch in singing.chunks_mut(SECOND / 2) {
            stretch[SECOND / 25..SECOND / 4].fill(0.0);
        }
        let heard = measure(&floor, &singing).expect("the voice is measured");
        assert!(near(heard.sung_seconds, 3.2, 0.001), "{heard:?}");
        assert!(
            near(heard.loudness_db.expect("a loudness"), -40.0, 0.3),
            "{heard:?}"
        );
    }

    #[test]
    fn refuses_a_microphone_that_gave_nothing_or_no_room() {
        let silence = vec![0.0; sample_count(1.5)];
        assert!(measure(&silence, &silence).is_err());
        let mut voice = vec![0.0; sample_count(8.0)];
        sing(&mut voice, -20.0);
        assert!(measure(&[], &voice).is_err());
    }

    #[test]
    fn counts_a_lost_stretch_as_neither_room_nor_voice() {
        let mut seed = 3;
        let floor = room(1.5, -70.0, &mut seed);
        let mut singing = room(4.0, -70.0, &mut seed);
        sing(&mut singing, -30.0);
        let mut meter = VoiceLevelMeter::create(RATE).expect("a meter");
        meter.hear(&floor);
        meter.begin_singing();
        meter.hear(&singing[..2 * SECOND]);
        meter.lose(48_000);
        meter.hear(&singing[2 * SECOND..]);
        let heard = meter.finish().expect("the voice is measured");
        assert!(near(heard.sung_seconds, 4.0, 0.15), "{heard:?}");
        assert!(near(heard.singing_seconds, 5.0, 0.01), "{heard:?}");
        assert!(near(heard.lost_seconds, 1.0, 0.01), "{heard:?}");
    }
}
