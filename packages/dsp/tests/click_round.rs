#[cfg(test)]
mod tests {
    use musetric_dsp::calibration::{
        HeardClick, Notice, Outcome, Round, RoundStart, Session, seconds, short_click,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: usize = 48_000;
    const QUANTUM: usize = 128;
    const DELAY: usize = 12_345;
    const LEAD: f64 = 4_800.0;
    const LEAD_FRAMES: usize = 4_800;
    const MARK: f32 = 0.5;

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
        heard: Option<HeardClick>,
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

    fn calibrate(echo: f32, noise: f32) -> Calibrated {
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
                        .checked_sub(DELAY)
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

    fn sound(round: &mut Round, from: usize, frames: usize) -> (Vec<f32>, Vec<usize>) {
        let mut sounded = Vec::new();
        let mut beats = Vec::new();
        while sounded.len() < frames {
            let frame = from + sounded.len();
            let mut output = [0.0; QUANTUM];
            round.add(at(frame), &mut output);
            sounded.extend_from_slice(&output);
            beats.extend(round.beat(at(frame), QUANTUM).map(|_| frame));
        }
        (sounded, beats)
    }

    fn mark(onset: f64) -> HeardClick {
        let mut sound = vec![0.0; 2_000];
        sound[1_000] = MARK;
        HeardClick { sound, onset }
    }

    fn loudest_after(sounded: &[f32], from: usize) -> usize {
        let tail = &sounded[from..];
        let most = tail
            .iter()
            .fold(0.0_f32, |most, value| most.max(value.abs()));
        from + tail
            .iter()
            .position(|value| value.abs() >= most)
            .expect("something sounds")
    }

    fn find_marks(gap: f64, frames: usize, pull: impl Fn(usize) -> f64) -> Vec<usize> {
        let sounded = |heard: &HeardClick| -> Vec<f32> {
            let start = RoundStart {
                heard: Some(heard),
                gap,
                lead: LEAD,
            };
            let mut round = Round::new(at(RATE), &start);
            let mut sounded = Vec::new();
            while sounded.len() < frames {
                round.lay(pull(sounded.len()));
                sounded.extend(sound(&mut round, sounded.len(), QUANTUM).0);
            }
            sounded
        };
        let silent = HeardClick {
            sound: vec![0.0],
            onset: 1_000.0,
        };
        sounded(&mark(1_000.0))
            .iter()
            .zip(&sounded(&silent))
            .enumerate()
            .filter(|(_, (both, app))| (**both - **app).abs() > MARK / 10.0)
            .map(|(frame, _)| frame)
            .collect()
    }

    #[test]
    fn lays_what_was_heard_to_the_frame() {
        for gap in [0, 7, 28_800] {
            let first = LEAD_FRAMES + gap;
            let marks = find_marks(at(gap), 3 * RATE, |_| at(gap));
            assert_eq!(marks, [first, first + RATE, first + 2 * RATE]);
        }
    }

    #[test]
    fn begins_later_when_what_was_heard_comes_before_the_click() {
        let marks = find_marks(-9_000.0, 3 * RATE, |_| -9_000.0);
        assert_eq!(marks, [1_000, 1_000 + RATE, 1_000 + 2 * RATE]);
    }

    #[test]
    fn sounds_each_click_once_while_a_hand_pulls() {
        let to_and_fro = |frame: usize| 6_000.0 + 20.0 * at((frame / QUANTUM) % 300);
        assert_eq!(find_marks(6_000.0, 5 * RATE, to_and_fro).len(), 5);
        let start = RoundStart {
            heard: None,
            gap: 0.0,
            lead: LEAD,
        };
        let (_, beats) = sound(&mut Round::new(at(RATE), &start), 0, 3 * RATE);
        assert_eq!(beats.len(), 3);
    }

    #[test]
    fn one_click_is_louder_than_the_click_of_the_app_alone() {
        let loudness = |heard: Option<&HeardClick>, gap: f64| -> f64 {
            let start = RoundStart {
                heard,
                gap,
                lead: LEAD,
            };
            let (sounded, _) = sound(&mut Round::new(at(RATE), &start), 0, RATE);
            sounded
                .iter()
                .map(|sample| f64::from(*sample).powi(2))
                .sum()
        };
        let silent = HeardClick {
            sound: vec![0.0],
            onset: 0.0,
        };
        let alone = loudness(Some(&silent), 0.0);
        for echo in [0.25, -0.25, 0.01] {
            let calibrated = calibrate(echo, 0.0005);
            assert!(matches!(calibrated.outcome, Outcome::Measured { .. }));
            assert_eq!(calibrated.guess, None);
            let heard = calibrated.heard.expect("the clicks were heard");
            let together = loudness(Some(&heard), 0.0) / alone;
            assert!((2.0..4.1).contains(&together), "{echo}: {together}");
            let apart = loudness(Some(&heard), 9_600.0) / alone;
            assert!((1.8..2.2).contains(&apart), "{echo}: {apart}");
        }
    }

    #[test]
    fn guesses_where_the_click_lies_in_a_loud_room() {
        let calibrated = calibrate(0.12, 0.25);
        assert!(
            matches!(calibrated.outcome, Outcome::Noisy | Outcome::Unsteady),
            "{:?}",
            calibrated.outcome
        );
        let guess = calibrated.guess.expect("something was heard");
        assert!((guess - at(DELAY)).abs() < 0.004 * at(RATE), "{guess}");
        let heard = calibrated.heard.expect("something was heard");
        assert!((heard.onset - guess).abs() < 0.5);
        assert!(heard.sound.len() > DELAY + RATE / 100);
    }

    #[test]
    fn keeps_nothing_of_an_empty_room() {
        let calibrated = calibrate(0.0, 0.0005);
        assert_eq!(calibrated.outcome, Outcome::Silent);
        assert_eq!(calibrated.guess, None);
        assert_eq!(calibrated.heard, None);
    }

    #[test]
    fn the_short_click_begins_at_once() {
        let click = short_click(at(RATE));
        assert!(loudest_after(&click, 0) < RATE / 1_000);
        let late: f32 = click[RATE / 50..]
            .iter()
            .fold(0.0, |most, value| most.max(value.abs()));
        assert!(late < 0.02, "{late}");
    }
}
