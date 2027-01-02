#[cfg(test)]
mod tests {
    use std::f64::consts::TAU;

    use musetric_dsp::{
        page_mix::PageShape,
        player::{Command, Latency, Player, Setting, Transport},
        render::{CHANNELS, Piece, QUANTUM, STEM_COUNT},
        stretch::Queued,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const SONG_FRAMES: usize = 48_000;
    const TONE_HZ: f64 = 125.0;

    #[expect(clippy::cast_precision_loss, reason = "a frame of the test is small")]
    const fn real(frame: usize) -> f64 {
        frame as f64
    }

    #[expect(clippy::cast_possible_truncation, reason = "a sample is an f32")]
    fn tone(frame: usize) -> f32 {
        (0.5 * libm::cos(real(frame) * TONE_HZ * TAU / f64::from(RATE))) as f32
    }

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Heard {
        Stem,
        Take,
    }

    fn lay(player: &mut Player, (track, channels): (usize, usize), sounds: bool) {
        let mixer = player.renderer().mixer();
        mixer.set_track(track, 48_000, &[0]).unwrap();
        let page = mixer
            .page_input(PageShape {
                track,
                index: 0,
                frames: SONG_FRAMES,
                channels,
            })
            .unwrap();
        for (at, sample) in page.iter_mut().enumerate() {
            *sample = if sounds { tone(at % SONG_FRAMES) } else { 0.0 };
        }
    }

    fn open(heard: Heard, tempo: f64) -> Player {
        open_with_take_gain(heard, tempo, 0.0)
    }

    fn open_with_take_gain(heard: Heard, tempo: f64, take_gain_db: f64) -> Player {
        let mut player = Player::new(RATE);
        for stem in 0..STEM_COUNT {
            lay(
                &mut player,
                (stem, CHANNELS),
                heard == Heard::Stem && stem == 0,
            );
        }
        lay(&mut player, (STEM_COUNT, 1), heard == Heard::Take);
        let piece = Piece {
            song_start: 0.0,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: take_gain_db,
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
            track: STEM_COUNT,
            frame_count: SONG_FRAMES,
        };
        player.renderer().set_takes(vec![piece]).unwrap();
        for command in [
            Command::Mount {
                frame_count: real(SONG_FRAMES),
            },
            Command::Transport(Transport::Set(Setting::Tempo(tempo))),
        ] {
            player.apply(0.0, command);
        }
        player
    }

    fn turn(player: &mut Player, at: usize, heard: Heard, volume: f32) {
        let setting = match heard {
            Heard::Stem => Setting::Volumes([volume, 1.0, 1.0]),
            Heard::Take => Setting::RecordingVolume(volume),
        };
        player.apply(real(at), Command::Transport(Transport::Set(setting)));
    }

    fn play(player: &mut Player, at: usize) {
        player.apply(
            real(at),
            Command::Transport(Transport::Play {
                command: 1.0,
                revision: 0.0,
                latency: Latency::new(0.0, 0.0).unwrap(),
                pauses: 0.0,
            }),
        );
    }

    fn pass(player: &mut Player, quanta: std::ops::Range<usize>, sound: &mut Vec<f32>) {
        for quantum in quanta {
            if let Some(roll) = player.begin_quantum(real(quantum * QUANTUM), QUANTUM, None) {
                player.end_quantum(roll);
                sound.extend_from_slice(&player.output()[..QUANTUM]);
            } else {
                sound.extend([0.0; QUANTUM]);
            }
            player.work(Queued::default());
        }
    }

    fn widest(sound: &[f32]) -> f32 {
        sound
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .fold(0.0, f32::max)
    }

    fn turned(heard: Heard, volumes: &[f32]) -> (f32, f32) {
        let mut player = open(heard, 1.0);
        play(&mut player, 0);
        let mut sound = Vec::new();
        pass(&mut player, 0..45, &mut sound);
        for (index, volume) in volumes.iter().enumerate() {
            let from = 45 + index;
            turn(&mut player, from * QUANTUM, heard, *volume);
            pass(&mut player, from..from + 1, &mut sound);
        }
        let last = 45 + volumes.len();
        pass(&mut player, last..last + 9, &mut sound);
        let settled = &sound[(last + 1) * QUANTUM..];
        let peak = settled
            .iter()
            .fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
        (widest(&sound[40 * QUANTUM..]), peak)
    }

    const TONE_STEP: f32 = 0.0083;
    const TURN_STEP: f32 = 0.5 / 192.0;

    #[test]
    fn a_volume_turns_without_a_jump() {
        for heard in [Heard::Stem, Heard::Take] {
            for volume in [0.0, 0.25, 2.0_f32] {
                let (step, peak) = turned(heard, &[volume]);
                let most = TONE_STEP * volume.max(1.0) + TURN_STEP;
                assert!(step < most, "{heard:?} to {volume}: {step:.4}");
                assert!(
                    (peak - 0.5 * volume).abs() < 1e-4,
                    "{heard:?} to {volume}: {peak:.4}"
                );
            }
        }
    }

    #[test]
    fn holds_a_loud_take_under_full_scale_with_every_volume_at_full() {
        let mut player = open_with_take_gain(Heard::Take, 1.0, 12.0);
        play(&mut player, 0);
        let mut sound = Vec::new();
        pass(&mut player, 0..45, &mut sound);
        let peak = sound
            .iter()
            .fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
        assert!(peak <= 1.0, "{peak}");
        assert!(peak > 0.9, "{peak}");
    }

    #[test]
    fn a_dragged_volume_goes_on_from_where_it_stands() {
        for heard in [Heard::Stem, Heard::Take] {
            let (step, peak) = turned(heard, &[0.0, 1.0, 0.0, 1.0, 0.2, 0.4, 0.6, 0.8]);
            assert!(step < TONE_STEP + TURN_STEP, "{heard:?}: {step:.4}");
            assert!((peak - 0.4).abs() < 1e-4, "{heard:?}: {peak:.4}");
        }
    }

    fn started(heard: Heard, turned_at: usize) -> Vec<f32> {
        let mut player = open(heard, 1.0);
        play(&mut player, 0);
        let mut sound = Vec::new();
        for at in 0..60 {
            if at == turned_at {
                turn(&mut player, at * QUANTUM, heard, 0.25);
            }
            if at == 20 {
                let seek = Transport::Seek {
                    command: 2.0,
                    revision: 1.0,
                    frame: 9_600.0,
                };
                player.apply(real(at * QUANTUM), Command::Transport(seek));
            }
            pass(&mut player, at..at + 1, &mut sound);
        }
        sound.split_off(22 * QUANTUM)
    }

    #[test]
    fn a_start_begins_at_the_volume_that_was_set() {
        for heard in [Heard::Stem, Heard::Take] {
            let long_before = started(heard, 5);
            assert!(long_before.iter().any(|sample| *sample != 0.0));
            for turned_at in [0, 20, 21] {
                assert_eq!(long_before, started(heard, turned_at), "{turned_at}");
            }
        }
    }
}
