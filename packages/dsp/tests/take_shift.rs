#[cfg(test)]
mod tests {
    use std::f64::consts::{PI, TAU};

    use musetric_dsp::take_shift::{Stretch, TakeShift};

    const RATE: f64 = 16_000.0;
    const SECONDS: f64 = 36.0;
    const CHUNK: usize = 10_000;

    struct Chance(u64);

    impl Chance {
        #[expect(clippy::cast_precision_loss, reason = "the state stays below 2^31")]
        fn next(&mut self) -> f64 {
            self.0 = (self.0 * 48_271) % 2_147_483_647;
            self.0 as f64 / 2_147_483_647.0
        }
    }

    struct Syllable {
        start: f64,
        length: f64,
        pitch: f64,
    }

    fn syllables() -> Vec<Syllable> {
        let mut chance = Chance(7);
        let mut sung = Vec::new();
        let mut start = 1.0;
        while start < SECONDS - 1.0 {
            let length = 0.2 + 0.25 * chance.next();
            sung.push(Syllable {
                start,
                length,
                pitch: 180.0 + 160.0 * chance.next(),
            });
            start += length + 0.05 + 0.2 * chance.next();
        }
        sung
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        clippy::cast_sign_loss,
        reason = "half a minute of frames"
    )]
    fn sing(tempo: f64, overtones: u32, mut late: impl FnMut(&Syllable) -> f64) -> Vec<f32> {
        let mut samples = vec![0.0; (SECONDS / tempo * RATE) as usize];
        for syllable in syllables() {
            let start = ((syllable.start / tempo + late(&syllable)) * RATE).round() as usize;
            let count = (syllable.length / tempo * RATE).round() as usize;
            for frame in 0..count.min(samples.len().saturating_sub(start)) {
                let fade = libm::sin(PI * frame as f64 / count as f64).sqrt();
                let phase = TAU * syllable.pitch * frame as f64 / RATE;
                let voice: f64 = (1..=overtones)
                    .map(f64::from)
                    .map(|overtone| libm::sin(phase * overtone) / overtone)
                    .sum();
                samples[start + frame] += (0.1 * fade * voice) as f32;
            }
        }
        samples
    }

    #[expect(clippy::cast_precision_loss, reason = "half a minute of frames")]
    fn late_seconds(tempo: f64, voice: &[f32]) -> Option<f64> {
        let mut shift = TakeShift::new(Stretch {
            start_frame: 0.0,
            frame_count: voice.len() as f64 * tempo,
            tempo,
            sample_rate: RATE,
        });
        let singer = sing(1.0, 12, |_| 0.0);
        for (index, chunk) in singer.chunks(CHUNK).enumerate() {
            let from = (index * CHUNK) as f64;
            shift
                .singer
                .hear(from, chunk.iter().map(|sample| f64::from(*sample)));
        }
        for (index, chunk) in voice.chunks(CHUNK).enumerate() {
            let from = (index * CHUNK) as f64 * tempo;
            shift
                .voice
                .hear(from, chunk.iter().map(|sample| f64::from(*sample)));
        }
        shift.late_seconds()
    }

    #[test]
    fn tells_how_late_or_early_a_whole_take_lies() {
        for tempo in [1.0, 0.8, 1.25] {
            for late in [0.0, 0.15, 0.3, -0.15, -0.3] {
                let found = late_seconds(tempo, &sing(tempo, 5, |_| late))
                    .unwrap_or_else(|| panic!("a take {late} s late is not heard at {tempo}"));
                assert!((found - late).abs() <= 0.021, "{found} instead of {late}");
            }
        }
    }

    #[test]
    fn says_nothing_of_a_take_that_wanders_or_slides() {
        let mut chance = Chance(5);
        let wanders = sing(1.0, 5, |_| 0.7 * (chance.next() - 0.5));
        let slides = sing(1.0, 5, |syllable| syllable.start / SECONDS * 0.4);
        assert_eq!(late_seconds(1.0, &wanders), None);
        assert_eq!(late_seconds(1.0, &slides), None);
    }

    #[test]
    fn says_nothing_of_a_short_take_or_of_silence() {
        let mut short = sing(1.0, 5, |_| 0.15);
        short[160_000..].fill(0.0);
        assert_eq!(late_seconds(1.0, &short), None);
        assert_eq!(late_seconds(1.0, &vec![0.0; 576_000]), None);
    }
}
