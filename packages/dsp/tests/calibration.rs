#[cfg(test)]
mod tests {
    use musetric_dsp::calibration::{Notice, Outcome, Session, Verdict, seconds};
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: usize = 48_000;
    const QUANTUM: usize = 128;
    const MILLISECOND: usize = RATE / 1_000;
    const DELAY: usize = 40 * MILLISECOND;
    const ECHO: f32 = 0.25;
    const HISS: f32 = 0.002;
    const KNOCK: f32 = 0.0016;
    const KNOCK_FROM: usize = 260 * MILLISECOND;
    const KNOCK_LENGTH: usize = 5 * MILLISECOND;
    const KNOCK_PERIOD: f32 = 80.0 / 3.0;
    const LEVEL_MS: usize = 10;
    const WARM_UP_NOTICES: usize = 3;
    const LAST_CLICK: usize = 4;
    const CLICK_NOTICES: usize = 7;
    const RINGING_NOTICES: usize = 2;
    const FULL_RATIO: f64 = 40.0;
    const EMPTY_RATIO: f64 = 2.5;

    #[derive(Clone, Copy, Debug)]
    struct Reading {
        click_index: Option<usize>,
        level: f64,
        quiet: Option<f64>,
    }

    struct Heard {
        levels: Vec<Reading>,
        told: Vec<(usize, Verdict)>,
        latency: f64,
    }

    #[expect(clippy::cast_precision_loss, reason = "a few seconds of frames")]
    fn at(frame: usize) -> f64 {
        frame as f64
    }

    fn next_hiss(seed: &mut u32) -> f32 {
        *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let unit = f32::from(u16::try_from(*seed >> 16).expect("16 bits")) / 32_768.0 - 1.0;
        unit * HISS
    }

    fn calibrate(room: impl Fn(usize, f32) -> f32) -> Heard {
        let mut session = Session::new(at(RATE));
        session.start(0.0, 0.0);
        let mut seed = 7;
        let mut played = Vec::new();
        let mut levels = Vec::new();
        let mut told = Vec::new();
        let mut done = None;
        while at(played.len()) < seconds() * at(RATE) + at(QUANTUM) {
            let start = played.len();
            let input: Vec<f32> = (start..start + QUANTUM)
                .map(|frame| {
                    let echo = frame
                        .checked_sub(DELAY)
                        .and_then(|before| played.get(before))
                        .map_or(0.0, |sample| sample * ECHO);
                    echo + room(frame, next_hiss(&mut seed))
                })
                .collect();
            let mut output = [0.0; QUANTUM];
            session.process(at(start), Some(&input), &mut output);
            played.extend_from_slice(&output);
            session.drain(|notice| match notice {
                Notice::Level {
                    click_index,
                    level,
                    quiet,
                } => levels.push(Reading {
                    click_index: *click_index,
                    level: *level,
                    quiet: *quiet,
                }),
                Notice::Heard {
                    click_index,
                    verdict,
                    ..
                }
                | Notice::Closed {
                    click_index,
                    verdict,
                    ..
                } => told.push((*click_index, *verdict)),
                Notice::Done {
                    verdicts, outcome, ..
                } => {
                    done = Some((verdicts.clone(), outcome.clone()));
                }
                Notice::Failed { .. } | Notice::RoundBegan | Notice::RoundOver => {}
            });
        }
        let (verdicts, outcome) = done.expect("the calibration ends");
        assert_eq!(verdicts, vec![Verdict::Clear; LAST_CLICK + 1]);
        let Outcome::Measured { latency, .. } = outcome else {
            panic!("the clicks were not measured: {outcome:?}");
        };
        Heard {
            levels,
            told,
            latency,
        }
    }

    fn knock(frame: usize) -> f32 {
        let Some(offset) = frame
            .checked_sub(KNOCK_FROM)
            .filter(|offset| *offset < KNOCK_LENGTH)
        else {
            return 0.0;
        };
        let turns = f32::from(u16::try_from(offset).expect("16 bits")) / KNOCK_PERIOD;
        libm::sinf(turns * std::f32::consts::TAU) * KNOCK
    }

    fn quiet_at(levels: &[Reading], notice: usize) -> f64 {
        levels[notice].quiet.expect("the room is known")
    }

    fn assert_a_click_that_ends(levels: &[Reading]) {
        let ratios: Vec<f64> = levels
            .iter()
            .filter(|level| level.click_index == Some(LAST_CLICK))
            .map(|level| level.level / level.quiet.expect("the room is known"))
            .collect();
        let start = ratios
            .iter()
            .position(|ratio| *ratio >= FULL_RATIO)
            .expect("the click is heard");
        let end = start + CLICK_NOTICES;
        assert!(
            ratios[start..end].iter().all(|ratio| *ratio >= FULL_RATIO),
            "{ratios:?}"
        );
        assert!(
            ratios[..start]
                .iter()
                .chain(&ratios[end + RINGING_NOTICES..])
                .all(|ratio| *ratio < FULL_RATIO / EMPTY_RATIO),
            "{ratios:?}"
        );
    }

    #[test]
    fn learns_the_room_from_its_start() {
        let heard = calibrate(|_, hiss| hiss);
        assert!(heard.levels.iter().all(|level| level.quiet.is_some()));
        let first = quiet_at(&heard.levels, WARM_UP_NOTICES);
        let last = quiet_at(&heard.levels, heard.levels.len() - 1);
        assert!((0.8..1.25).contains(&(first / last)), "{first} {last}");
        assert_a_click_that_ends(&heard.levels);
    }

    #[test]
    fn learns_the_room_after_the_zeros_a_microphone_begins_with() {
        let known = calibrate(|_, hiss| hiss);
        for zeros_ms in [48, 200] {
            let zeros = zeros_ms * MILLISECOND;
            let heard = calibrate(|frame, hiss| if frame < zeros { 0.0 } else { hiss });
            let silent = zeros_ms / LEVEL_MS;
            assert!(
                heard.levels[..silent]
                    .iter()
                    .all(|level| level.quiet.is_none())
            );
            for notice in silent + WARM_UP_NOTICES..heard.levels.len() {
                let quiet = quiet_at(&heard.levels, notice);
                let room = quiet_at(&known.levels, notice);
                assert!(
                    (0.8..1.25).contains(&(quiet / room)),
                    "{notice}: {quiet} {room}"
                );
            }
            assert_a_click_that_ends(&heard.levels);
            assert!((heard.latency - known.latency).abs() < 1.0);
        }
    }

    #[test]
    fn hears_a_click_that_ends_in_a_room_of_zeros() {
        let heard = calibrate(|_, _| 0.0);
        let first_click = 250 + DELAY / MILLISECOND;
        let silent = first_click / LEVEL_MS;
        assert!(
            heard.levels[..silent]
                .iter()
                .all(|level| level.quiet.is_none())
        );
        assert!(
            heard.levels[silent + 1..]
                .iter()
                .all(|level| level.quiet.is_some_and(|quiet| quiet > 0.0))
        );
        assert_a_click_that_ends(&heard.levels);
    }

    #[test]
    fn does_not_tell_a_knock_before_a_clear_click_as_a_faint_one() {
        let known = calibrate(|_, hiss| hiss);
        let heard = calibrate(|frame, hiss| hiss + knock(frame));
        let clear: Vec<_> = (0..=LAST_CLICK)
            .flat_map(|click| [(click, Verdict::Clear); 2])
            .collect();
        assert_eq!(heard.told, clear);
        assert!((heard.latency - known.latency).abs() < 1.0);
    }
}
