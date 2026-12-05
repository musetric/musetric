#[cfg(test)]
mod tests {
    use std::iter;

    use musetric_dsp::{
        page_mix::PageShape,
        player::{Player, PlayerCommandKind, words},
        render::{CHANNELS, QUANTUM, STEM_COUNT},
        stretch::Queued,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const SONG_FRAMES: usize = 192_000;

    fn noise(length: usize, seed: u32) -> Vec<f32> {
        let step = |state: &u32| Some(state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223));
        iter::successors(step(&seed), step)
            .take(length)
            .map(|state| {
                let high = u16::try_from(state >> 16).expect("the noise is 16 bits");
                f32::from(high) / 65_536.0 - 0.5
            })
            .collect()
    }

    fn open() -> Player {
        let mut player = Player::new(RATE);
        let mixer = player.renderer().mixer();
        for stem in 0..STEM_COUNT {
            mixer
                .set_track(stem, 192_000, &[0])
                .expect("the track should be laid out");
            let shape = PageShape {
                track: stem,
                index: 0,
                frames: SONG_FRAMES,
                channels: CHANNELS,
            };
            let seed = u32::try_from(stem).expect("a seed fits u32") + 1;
            mixer
                .page_input(shape)
                .expect("the page should fit its slot")
                .copy_from_slice(&noise(CHANNELS * SONG_FRAMES, seed));
        }
        player
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of the scene is far below the f64 mantissa"
    )]
    const fn frame_at(quantum: usize) -> f64 {
        (quantum * QUANTUM) as f64
    }

    type Script = Vec<(usize, Vec<f64>)>;

    fn play(script: &Script, quanta: usize, work: &mut dyn FnMut(&mut Player)) -> Vec<f32> {
        let mut player = open();
        let mut samples = Vec::new();
        for quantum in 0..quanta {
            let at = frame_at(quantum);
            for (_, command) in script.iter().filter(|(due, _)| *due == quantum) {
                player.apply(
                    at,
                    words::command(command).expect("the scene sends commands"),
                );
            }
            let roll = player.begin_quantum(at, QUANTUM, None);
            match roll {
                Some(rolled) => {
                    player.end_quantum(rolled);
                    samples.extend_from_slice(player.output());
                }
                None => samples.resize(samples.len() + CHANNELS * QUANTUM, 0.0),
            }
            work(&mut player);
            player.drain_events(|_, _| {});
        }
        samples
    }

    fn kind(kind: PlayerCommandKind) -> f64 {
        f64::from(kind as u8)
    }

    fn same_bits(left: &[f32], right: &[f32]) -> bool {
        left.len() == right.len()
            && left
                .iter()
                .zip(right)
                .all(|(one, other)| one.to_bits() == other.to_bits())
    }

    #[test]
    fn plays_the_same_samples_whenever_its_work_is_done() {
        use PlayerCommandKind as Kind;
        let script = vec![
            (0, vec![kind(Kind::Mount), 192_000.0]),
            (0, vec![kind(Kind::SetTempo), 0.3]),
            (0, vec![kind(Kind::SetVoice), 1.0, 1.0]),
            (9, vec![kind(Kind::Play), 1.0, 1.0, 0.0, 0.0, 0.0]),
            (100, vec![kind(Kind::Seek), 2.0, 2.0, 90_000.0]),
            (150, vec![kind(Kind::SetTempo), 0.75]),
            (170, vec![kind(Kind::SetTranspose), 3.0]),
            (203, vec![kind(Kind::Seek), 3.0, 3.0, 50_000.0]),
        ];
        let never = play(&script, 300, &mut |_| {});
        let after_each = play(&script, 300, &mut |player| player.work(Queued::default()));
        let mut turn = 0;
        let unevenly = play(&script, 300, &mut |player| {
            turn += 1;
            let queued = [(0, 0), (1_000, 0), (128, 128), (0, 5_000)][turn * 7 % 11 % 4];
            for _ in 0..turn % 3 {
                player.work(Queued {
                    frames: queued.0,
                    most: queued.1,
                });
            }
        });
        assert!(never.iter().any(|sample| *sample != 0.0));
        assert!(same_bits(&never, &after_each), "after each quantum");
        assert!(same_bits(&never, &unevenly), "unevenly");
    }

    #[test]
    fn plays_nothing_of_a_block_prepared_at_rest_and_left() {
        use PlayerCommandKind as Kind;
        const PLAY: usize = 60;
        let after = |settings: Vec<(usize, Vec<f64>)>| {
            let common = vec![
                (0, vec![kind(Kind::Mount), 192_000.0]),
                (0, vec![kind(Kind::Seek), 1.0, 1.0, 30_000.0]),
                (PLAY, vec![kind(Kind::SetVoice), 0.0, 1.0]),
                (PLAY, vec![kind(Kind::SetTempo), 1.0]),
                (PLAY, vec![kind(Kind::Play), 2.0, 2.0, 0.0, 0.0, 0.0]),
                (PLAY + 300, vec![kind(Kind::SetTempo), 0.75]),
                (PLAY + 400, vec![kind(Kind::SetVoice), 1.0, 1.0]),
            ];
            let script = settings.into_iter().chain(common).collect();
            play(&script, PLAY + 500, &mut |player| {
                player.work(Queued::default());
            })
        };
        let plain = after(vec![]);
        let tempo = after(vec![(0, vec![kind(Kind::SetTempo), 0.75])]);
        let voice = after(vec![(0, vec![kind(Kind::SetVoice), 1.0, 1.0])]);
        let key = after(vec![
            (0, vec![kind(Kind::SetTranspose), 4.0]),
            (PLAY, vec![kind(Kind::SetTranspose), 0.0]),
        ]);
        assert!(plain.iter().any(|sample| *sample != 0.0));
        assert!(same_bits(&plain, &tempo), "the tempo at rest");
        assert!(same_bits(&plain, &voice), "the voice at rest");
        assert!(same_bits(&plain, &key), "the key at rest");
    }

    #[test]
    fn plays_nothing_of_a_stretch_the_song_left_when_it_comes_to_one_again() {
        use PlayerCommandKind as Kind;
        const LEFT: usize = 150;
        let up_again = |settings: Vec<(usize, Vec<f64>)>, up: Vec<f64>| {
            let common = vec![
                (0, vec![kind(Kind::Mount), 192_000.0]),
                (0, vec![kind(Kind::Play), 1.0, 1.0, 0.0, 0.0, 0.0]),
                (LEFT + 150, up),
            ];
            let script = settings.into_iter().chain(common).collect();
            play(&script, LEFT + 300, &mut |player| {
                player.work(Queued::default());
            })
        };
        for (what, passage, up, back) in [
            (
                "the key",
                2,
                vec![kind(Kind::SetTranspose), 4.0],
                vec![kind(Kind::SetTranspose), 0.0],
            ),
            (
                "the voice",
                36,
                vec![kind(Kind::SetVoice), 1.0, 1.0],
                vec![kind(Kind::SetVoice), 0.0, 1.0],
            ),
        ] {
            let plain = up_again(vec![], up.clone());
            let left = up_again(vec![(50, up.clone()), (LEFT, back)], up);
            let from = CHANNELS * QUANTUM * (LEFT + passage);
            assert!(plain[from..].iter().any(|sample| *sample != 0.0), "{what}");
            assert!(same_bits(&plain[from..], &left[from..]), "{what}");
        }
    }

    #[test]
    fn starts_as_if_nothing_was_prepared_at_rest_when_the_block_is_of_another_setting() {
        use PlayerCommandKind as Kind;
        const PLAY: usize = 60;
        let after = |at_rest: Option<Vec<f64>>, at_play: &[f64]| {
            let mut script = vec![
                (0, vec![kind(Kind::Mount), 192_000.0]),
                (0, vec![kind(Kind::Seek), 1.0, 1.0, 30_000.0]),
                (PLAY, at_play.to_vec()),
                (PLAY, vec![kind(Kind::Play), 2.0, 2.0, 0.0, 0.0, 0.0]),
            ];
            script.extend(at_rest.map(|setting| (1, setting)));
            play(&script, PLAY + 200, &mut |player| {
                player.work(Queued::default());
            })
        };
        for (what, rested, played) in [
            (
                "a tempo",
                [kind(Kind::SetTempo), 0.75],
                [kind(Kind::SetTempo), 0.9],
            ),
            (
                "a key",
                [kind(Kind::SetTranspose), 4.0],
                [kind(Kind::SetTranspose), 2.0],
            ),
        ] {
            let plain = after(None, &played);
            assert!(plain.iter().any(|sample| *sample != 0.0), "{what}");
            assert!(
                same_bits(&plain, &after(Some(rested.to_vec()), &played)),
                "{what}"
            );
        }
    }
}
