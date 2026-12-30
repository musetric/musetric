#[cfg(test)]
mod tests {
    use musetric_dsp::calibration::{
        CLICK_COUNT, Clicks, HeardClicks, Notice, Outcome, Round, RoundStart, Session, click,
        seconds,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: usize = 48_000;
    const QUANTUM: usize = 128;
    const DELAY: usize = 12_345;
    const LEAD: f64 = 4_800.0;
    const LEAD_FRAMES: usize = 4_800;
    const CLICK_FRAMES: usize = 3_840;
    const APART: usize = 9_600;
    const EDGE_FRAMES: usize = 960;
    const FIRST_CLICK: usize = 12_000;
    const HALF_WAVE: f64 = 13.5;
    const STEADY: usize = usize::MAX;
    const LOSES_A_FRAME_IN: usize = 7_000;

    #[expect(clippy::cast_precision_loss, reason = "a few seconds of frames")]
    fn at(frame: usize) -> f64 {
        frame as f64
    }

    fn next_noise(seed: &mut u32, level: f32) -> f32 {
        *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let unit = f32::from(u16::try_from(*seed >> 16).expect("16 bits")) / 32_768.0 - 1.0;
        unit * level
    }

    struct Calibrated {
        outcome: Outcome,
        guess: Option<f64>,
        heard: Option<HeardClicks>,
    }

    fn read_end(session: &mut Session) -> Option<(Outcome, Option<f64>)> {
        let mut end = None;
        session.drain(|notice| {
            if let Notice::Done { outcome, guess, .. } = notice {
                end = Some((outcome.clone(), *guess));
            }
        });
        end
    }

    fn calibrate(echo: f32, noise: f32, slip: usize) -> Calibrated {
        let mut session = Session::new(at(RATE));
        session.start(0.0, 0.0);
        let mut seed = 7;
        let mut played: Vec<f32> = Vec::new();
        let mut done = None;
        while at(played.len()) < seconds() * at(RATE) + at(QUANTUM) {
            let start = played.len();
            let input: Vec<f32> = (start..start + QUANTUM)
                .map(|frame| {
                    let late = frame
                        .checked_sub(DELAY + frame / slip)
                        .and_then(|before| played.get(before));
                    late.map_or(0.0, |sample| sample * echo) + next_noise(&mut seed, noise)
                })
                .collect();
            let mut output = [0.0; QUANTUM];
            session.process(at(start), Some(&input), &mut output);
            played.extend_from_slice(&output);
            done = done.or(read_end(&mut session));
        }
        let (outcome, guess) = done.expect("the calibration ends");
        Calibrated {
            outcome,
            guess,
            heard: session.take_heard(),
        }
    }

    fn sound(heard: Option<&HeardClicks>, gap: f64) -> Vec<f32> {
        let start = RoundStart {
            heard,
            gap,
            lead: LEAD,
        };
        let mut round = Round::new(at(RATE), &start);
        let mut sounded = Vec::new();
        while !round.span().is_over(at(sounded.len())) {
            let mut output = [0.0; QUANTUM];
            round.add(at(sounded.len()), &mut output);
            sounded.extend_from_slice(&output);
        }
        sounded
    }

    fn as_calibrated(begins: usize, frames: usize) -> Vec<f32> {
        let mut clicks = Clicks::new(at(RATE));
        let first = clicks.start(0.0).click_frames[0];
        let mut played = vec![0.0; frames];
        clicks.add(first - at(begins), &mut played);
        played
    }

    fn peak(sound: &[f32]) -> f32 {
        sound
            .iter()
            .fold(0.0, |most, sample| most.max(sample.abs()))
    }

    fn energy(sound: &[f32]) -> f64 {
        sound.iter().map(|sample| f64::from(*sample).powi(2)).sum()
    }

    fn at_click(sounded: &[f32], index: usize, late: usize) -> &[f32] {
        let from = LEAD_FRAMES + index * RATE + late;
        &sounded[from..from + CLICK_FRAMES]
    }

    fn clicks_from(first: usize, level: f32) -> HeardClicks {
        let played = click(at(RATE));
        let mut sound = vec![0.0; first + CLICK_COUNT * RATE];
        for index in 0..CLICK_COUNT {
            let from = first + index * RATE;
            for (sample, click) in sound[from..].iter_mut().zip(&played) {
                *sample = click * level;
            }
        }
        HeardClicks {
            sound,
            gain: 1.0,
            onset: at(first),
            pace: 1.0,
        }
    }

    #[test]
    fn plays_the_clicks_of_the_calibration_five_times() {
        let silent = clicks_from(0, 0.0);
        let sounded = sound(Some(&silent), 0.0);
        assert_eq!(sounded, as_calibrated(LEAD_FRAMES, sounded.len()));
        let loud = (0..CLICK_COUNT).map(|index| peak(at_click(&sounded, index, 0)));
        assert!(loud.into_iter().all(|level| level > 0.9));
    }

    #[test]
    fn lays_every_heard_click_to_the_frame() {
        let heard = clicks_from(13_000, 0.5);
        for gap in [CLICK_FRAMES, APART, 28_800] {
            let sounded = sound(Some(&heard), at(gap));
            let app = as_calibrated(LEAD_FRAMES, sounded.len());
            let late = as_calibrated(LEAD_FRAMES + gap, sounded.len());
            for (frame, sample) in sounded.iter().enumerate() {
                let wanted = app[frame] + late[frame] * 0.5;
                assert!((sample - wanted).abs() < 1e-6, "{gap}: {frame}");
            }
        }
    }

    #[test]
    fn gives_each_click_its_own_copy_without_a_recording() {
        let sounded = sound(None, at(APART));
        for index in 0..CLICK_COUNT {
            assert_eq!(
                at_click(&sounded, index, 0),
                at_click(&sounded, index, APART)
            );
        }
    }

    #[test]
    fn one_click_is_the_click_of_the_calibration() {
        let sounded = sound(None, 0.0);
        let alone = as_calibrated(LEAD_FRAMES, sounded.len());
        for (one, other) in sounded.iter().zip(&alone) {
            assert!((one - other).abs() < 1e-6);
        }
    }

    #[test]
    fn begins_later_when_what_was_heard_comes_before_the_click() {
        let early = 8_800;
        let sounded = sound(None, -at(early));
        let first = as_calibrated(EDGE_FRAMES, sounded.len());
        let second = as_calibrated(EDGE_FRAMES + early, sounded.len());
        for (frame, sample) in sounded.iter().enumerate() {
            let wanted = first[frame] + second[frame];
            assert!((sample - wanted).abs() < 1e-6, "{frame}");
        }
    }

    #[test]
    fn melts_every_pair_at_the_delay_that_was_found() {
        for (echo, slip) in [
            (0.02, STEADY),
            (-0.02, STEADY),
            (0.9, STEADY),
            (0.3, LOSES_A_FRAME_IN),
        ] {
            let calibrated = calibrate(echo, 0.0005, slip);
            assert!(matches!(calibrated.outcome, Outcome::Measured { .. }));
            let heard = calibrated.heard.expect("something was heard");
            let melted = sound(Some(&heard), 0.0);
            let apart = sound(Some(&heard), at(APART));
            let loudest = peak(&click(at(RATE))) * 1.01;
            assert!(peak(&melted) < loudest, "{echo}: {}", peak(&melted));
            let alone = energy(&click(at(RATE)));
            for index in 0..CLICK_COUNT {
                let app = energy(at_click(&apart, index, 0));
                let microphone = energy(at_click(&apart, index, APART));
                assert!((app / alone - 1.0).abs() < 0.05, "{echo}: {app}");
                assert!(
                    (microphone / app - 1.0).abs() < 0.05,
                    "{echo}: {microphone}"
                );
                let one = energy(at_click(&melted, index, 0));
                assert!((one / alone - 1.0).abs() < 0.1, "{echo}: {one}");
                let after = energy(at_click(&melted, index, APART));
                assert!(after < alone * 0.05, "{echo}: {after}");
            }
        }
    }

    #[test]
    fn a_pair_a_little_apart_is_not_silenced() {
        let calibrated = calibrate(0.3, 0.0005, STEADY);
        let heard = calibrated.heard.expect("something was heard");
        let alone = energy(&click(at(RATE)));
        for gap in 0..240 {
            let sounded = sound(Some(&heard), at(gap));
            let one = energy(at_click(&sounded, 1, 0));
            assert!((one / alone - 1.0).abs() < 0.1, "{gap}: {one}");
        }
    }

    #[test]
    fn keeps_the_whole_of_what_the_microphone_recorded() {
        let kept = |noise: f32| {
            calibrate(0.3, noise, STEADY)
                .heard
                .expect("something was heard")
                .sound
        };
        let (quiet, noisy) = (kept(0.0), kept(0.01));
        assert!((at(quiet.len()) - seconds() * at(RATE)).abs() < 0.5);
        let between = DELAY + RATE..DELAY + RATE + RATE / 10;
        assert!(energy(&quiet[between.clone()]) < 1e-9);
        assert!(energy(&noisy[between]) > 1e-3);
    }

    #[test]
    fn a_loud_room_does_not_drown_the_clicks() {
        let heard = calibrate(0.12, 0.25, STEADY)
            .heard
            .expect("something was heard");
        let apart = sound(Some(&heard), at(APART));
        let room = energy(at_click(&apart, 1, 2 * APART));
        assert!(room < energy(at_click(&apart, 1, 0)) * 0.3, "{room}");
    }

    #[test]
    fn guesses_where_the_click_lies_in_a_loud_room() {
        let calibrated = calibrate(0.12, 0.25, STEADY);
        assert!(
            matches!(calibrated.outcome, Outcome::Noisy | Outcome::Unsteady),
            "{:?}",
            calibrated.outcome
        );
        let guess = calibrated.guess.expect("something was heard");
        assert!((guess - at(DELAY)).abs() < 0.004 * at(RATE), "{guess}");
        let heard = calibrated.heard.expect("something was heard");
        assert!((heard.onset - guess - at(FIRST_CLICK)).abs() < HALF_WAVE);
    }

    #[test]
    fn keeps_nothing_of_a_room_without_clicks() {
        for (room, outcome) in [(0.0005, Outcome::Silent), (0.25, Outcome::Noisy)] {
            let calibrated = calibrate(0.0, room, STEADY);
            assert_eq!(calibrated.outcome, outcome);
            assert_eq!(calibrated.guess, None);
            assert_eq!(calibrated.heard, None);
        }
    }
}
