#[cfg(test)]
mod tests {
    use musetric_dsp::{
        page_mix::PageShape,
        player::{
            Beats, Command, Event, Latency, Loop, PlayRange, Player, PlayheadLine, Transport,
        },
        render::{CHANNELS, QUANTUM, STEM_COUNT},
        stretch::Queued,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const SONG_FRAMES: usize = 48_000;
    const LATENCY: f64 = 1_024.0;
    const FADE: f64 = 256.0;
    const START: f64 = 19_200.0;
    const LOOP: Loop = Loop {
        from: 9_600.0,
        to: 24_000.0,
    };
    const QUANTA_BEFORE: [usize; 6] = [20, 36, 38, 42, 45, 60];
    const QUANTA_AFTER: usize = 30;

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of the test is far below the f64 mantissa"
    )]
    const fn real(frame: usize) -> f64 {
        frame as f64
    }

    #[derive(Default)]
    struct Told {
        line: Option<PlayheadLine>,
        command: Option<f64>,
    }

    impl Told {
        const fn follow(&mut self, event: &Event) {
            if let Event::Playhead { line, command } = event {
                self.line = Some(*line);
                self.command = Some(*command);
            }
        }
    }

    struct Stage {
        player: Player,
        at: f64,
        told: Told,
        places: Vec<f64>,
    }

    impl Stage {
        fn play(range: Option<PlayRange>) -> Self {
            let mut player = Player::new(48_000);
            for track in 0..STEM_COUNT {
                let mixer = player.renderer().mixer();
                mixer.set_track(track, 48_000, &[0]).unwrap();
                let page = mixer.page_input(PageShape {
                    track,
                    index: 0,
                    frames: SONG_FRAMES,
                    channels: CHANNELS,
                });
                page.unwrap().fill(0.0);
            }
            let orders = [
                Transport::SetRange {
                    command: 1.0,
                    range,
                },
                Transport::Seek {
                    command: 2.0,
                    revision: 1.0,
                    frame: START,
                },
                Transport::Play {
                    command: 3.0,
                    revision: 1.0,
                    latency: Latency::new(LATENCY, 0.0).unwrap(),
                    pauses: 0.0,
                },
            ];
            let frame_count = real(SONG_FRAMES);
            player.apply(0.0, Command::Mount { frame_count });
            for order in orders {
                player.apply(0.0, Command::Transport(order));
            }
            Self {
                player,
                at: 0.0,
                told: Told::default(),
                places: Vec::new(),
            }
        }

        fn step(&mut self) {
            if let Some(roll) = self.player.begin_quantum(self.at, QUANTUM, None) {
                self.player.end_quantum(roll);
                self.player.work(Queued::default());
            }
            self.at += real(QUANTUM);
            let told = &mut self.told;
            self.player.drain_events(|event, _| told.follow(event));
            let heard = self.at - LATENCY;
            let place = self.told.line.map(|line| line.heard_at(heard));
            self.places.extend(place);
        }

        fn run(&mut self, quanta: usize) {
            for _ in 0..quanta {
                self.step();
            }
        }

        fn stop(&mut self) {
            let order = Transport::Stop {
                command: 4.0,
                revision: 1.0,
                frame: self.places.last().copied().unwrap(),
            };
            self.player.apply(self.at, Command::Transport(order));
        }
    }

    fn farthest_back(places: &[f64]) -> f64 {
        let steps = places.windows(2).map(|pair| pair[1] - pair[0]);
        let length = LOOP.to - LOOP.from;
        let passed = steps.map(|step| {
            if step < -length / 2.0 {
                step + length
            } else {
                step
            }
        });
        passed.fold(0.0, f64::min)
    }

    fn rest_after(range: Option<PlayRange>, quanta: usize) -> f64 {
        let mut stage = Stage::play(range);
        stage.run(quanta);
        stage.stop();
        stage.run(QUANTA_AFTER);
        let back = farthest_back(&stage.places);
        assert!(back.abs() < 1.0, "{back} frames back after {quanta} quanta");
        stage.told.line.expect("the player told a line").frame
    }

    #[test]
    fn rests_where_the_sound_ended_across_the_turn_of_a_loop() {
        for quanta in QUANTA_BEFORE {
            let rest = rest_after(PlayRange::new(LOOP, true, None), quanta);
            let sounded = START + real(quanta * QUANTUM) + FADE;
            let ended = LOOP.wrap(sounded);
            assert!(
                (rest - ended).abs() < 1.0,
                "rests at {rest} and not at {ended} after {quanta} quanta"
            );
        }
    }

    #[test]
    fn rests_where_the_sound_ended_in_a_song() {
        for quanta in QUANTA_BEFORE {
            let rest = rest_after(None, quanta);
            let ended = START + real(quanta * QUANTUM) + FADE;
            assert!(
                (rest - ended).abs() < 1.0,
                "rests at {rest} and not at {ended} after {quanta} quanta"
            );
        }
    }

    fn expect_faded_click(quanta: usize) {
        let mut stopped = Stage::play(None);
        let mut rolling = Stage::play(None);
        for stage in [&mut stopped, &mut rolling] {
            stage
                .player
                .metronome()
                .install_beats(Beats::new(vec![24_000], vec![0]));
            stage.player.set_metronome(true, 0.6);
            stage.run(quanta);
        }
        stopped.stop();
        let mut clicked = false;
        for block in 0..2 {
            stopped.step();
            rolling.step();
            let reference = rolling.player.output();
            let output = stopped.player.output();
            for (index, &sample) in reference.iter().enumerate() {
                clicked |= sample != 0.0;
                let frame = block * QUANTUM + index % QUANTUM;
                let gain = 1.0 - f32::from(u16::try_from(frame).unwrap()) / 256.0;
                assert_eq!(output[index].to_bits(), (sample * gain).to_bits());
            }
        }
        assert!(clicked);
    }

    #[test]
    fn fades_a_click_that_starts_before_or_during_a_stop() {
        for quanta in [36, 37, 38] {
            expect_faded_click(quanta);
        }
    }

    #[test]
    fn tells_the_command_a_line_knows() {
        let mut stage = Stage::play(None);
        stage.run(40);
        assert_eq!(stage.told.command, Some(3.0));
        stage.stop();
        stage.run(1);
        assert_eq!(stage.told.command, Some(3.0), "the sound has not faded out");
        stage.run(2);
        assert_eq!(stage.told.command, Some(4.0));
        assert_eq!(
            stage.told.line.map(|line| line.end_frame),
            Some(START + real(40 * QUANTUM) + FADE)
        );
    }
}
