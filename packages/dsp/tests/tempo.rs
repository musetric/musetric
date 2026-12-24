#[cfg(test)]
mod tests {
    use musetric_dsp::{
        page_mix::PageShape,
        player::{Command, Event, Input, Latency, Player, PlayheadLine, Setting, Transport},
        render::{CHANNELS, Piece, QUANTUM, STEM_COUNT, js_round},
        stretch::Queued,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const FRAMES_PER_MS: usize = 48;
    const SONG_FRAMES: usize = 48_000;
    const TURN: usize = 90;
    const TAIL: usize = 120;
    const PHASES: [usize; 3] = [0, 4, 8];
    const AFTER_MS: [usize; 5] = [30, 60, 80, 120, 150];
    const FARTHEST_MS: f64 = 6.5;
    const AGAIN: usize = 12;
    const ENTRY_OFFSET: usize = 71;

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of the test is far below the f64 mantissa"
    )]
    const fn real(frame: usize) -> f64 {
        frame as f64
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a place of the cursor is a small frame that is not negative"
    )]
    fn whole(frame: f64) -> usize {
        js_round(frame) as usize
    }

    #[derive(Clone, Copy)]
    struct Change {
        from: f64,
        to: f64,
        semitones: i32,
        sung: Option<f64>,
        then: Option<f64>,
        entry_ms: Option<usize>,
    }

    impl Change {
        const fn of(from: f64, to: f64, semitones: i32, sung: Option<f64>) -> Self {
            Self {
                from,
                to,
                semitones,
                sung,
                then: None,
                entry_ms: None,
            }
        }
    }

    struct Heard {
        sound: Vec<f32>,
        lines: Vec<(usize, PlayheadLine)>,
    }

    impl Heard {
        fn keep(&mut self, at: usize, event: &Event) {
            if let Event::Playhead { line, .. } = event {
                self.lines.push((at, *line));
            }
        }

        fn cursor(&self, at: usize) -> f64 {
            let known = self.lines.partition_point(|(sent, _)| *sent <= at);
            let (_, line) = &self.lines[known - 1];
            line.frame + (real(at) - line.output_frame) * line.rate
        }

        fn middle(&self) -> f64 {
            let power = |sample: &f32| f64::from(sample.powi(2));
            let sum: f64 = self.sound.iter().map(power).sum();
            let weighed = self.sound.iter().map(power).enumerate();
            let middle: f64 = weighed.map(|(at, found)| real(at) * found).sum();
            assert!(sum > 0.01, "the click should sound");
            middle / sum
        }
    }

    fn lay_track(player: &mut Player, (track, channels): (usize, usize), click: Option<usize>) {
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
        page.fill(0.0);
        if let Some(at) = click {
            let clicks = page.iter_mut().skip(at).step_by(SONG_FRAMES);
            clicks.for_each(|sample| *sample = 1.0);
        }
    }

    fn lay_click(player: &mut Player, change: Change, (click, start): (Option<f64>, f64)) {
        let in_song = click.filter(|_| change.sung.is_none()).map(whole);
        for stem in 0..STEM_COUNT {
            lay_track(player, (stem, CHANNELS), in_song.filter(|_| stem == 0));
        }
        let Some(tempo) = change.sung else {
            return;
        };
        let in_take = click.map(|place| whole((place - start) / tempo));
        lay_track(player, (STEM_COUNT, 1), in_take);
        let piece = Piece {
            song_start: start,
            tempo,
            transpose: change.semitones,
            octave: 0,
            gain_db: 0.0,
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
            track: STEM_COUNT,
            frame_count: SONG_FRAMES,
        };
        player.renderer().set_takes(vec![piece]).unwrap();
    }

    fn play(change: Change, turn: usize, laid: (Option<f64>, f64)) -> Heard {
        let mut player = Player::new(RATE);
        lay_click(&mut player, change, laid);
        let start = [
            Command::Mount {
                frame_count: real(SONG_FRAMES),
            },
            Command::Transport(Transport::Set(Setting::Tempo(change.from))),
            Command::Transport(Transport::Set(Setting::Transpose(change.semitones))),
            Command::Transport(Transport::Play {
                command: 1.0,
                revision: 1.0,
                latency: Latency::new(0.0, 0.0).unwrap(),
                pauses: 0.0,
            }),
        ];
        for command in start {
            player.apply(0.0, command);
        }
        let mut heard = Heard {
            sound: Vec::new(),
            lines: Vec::new(),
        };
        for quantum in 0..turn + TAIL {
            let at = quantum * QUANTUM;
            let tempo = match quantum - turn.min(quantum) {
                0 if quantum == turn => Some(change.to),
                AGAIN => change.then,
                _ => None,
            };
            if let Some(next) = tempo {
                player.apply(
                    real(at),
                    Command::Transport(Transport::Set(Setting::Tempo(next))),
                );
            }
            let roll = player
                .begin_quantum(real(at), QUANTUM, None)
                .expect("the song should play");
            player.end_quantum(roll);
            player.work(Queued::default());
            heard.sound.extend_from_slice(&player.output()[..QUANTUM]);
            player.drain_events(|event, _| heard.keep(at, event));
        }
        heard
    }

    fn farthest(change: Change) -> f64 {
        let mut farthest = 0.0_f64;
        for phase in PHASES {
            let turn = TURN + phase;
            let silent = play(change, turn, (None, 0.0));
            let start = change.entry_ms.map_or(0.0, |ms| {
                silent.cursor(turn * QUANTUM + ms * FRAMES_PER_MS + ENTRY_OFFSET)
            });
            for since in AFTER_MS {
                let at = turn * QUANTUM + since * FRAMES_PER_MS;
                let place = silent.cursor(at);
                let heard = play(change, turn, (Some(place), start));
                let off = (heard.middle() - real(at)) / real(FRAMES_PER_MS);
                farthest = farthest.max(off.abs());
            }
        }
        farthest
    }

    fn follows(changes: &[Change]) {
        for change in changes {
            let found = farthest(*change);
            let Change { from, to, .. } = change;
            assert!(found < FARTHEST_MS, "{from} to {to}: {found:.1} ms");
        }
    }

    fn follows_each(changes: &[(f64, f64, i32, Option<f64>)]) {
        let each = changes.iter();
        let found: Vec<Change> = each.map(|&(a, b, c, d)| Change::of(a, b, c, d)).collect();
        follows(&found);
    }

    #[test]
    fn turns_the_cursor_when_the_next_tempo_is_heard() {
        follows_each(&[
            (0.9, 1.25, 0, None),
            (1.25, 0.5, 0, None),
            (0.5, 0.75, 0, None),
            (0.75, 1.0, 3, None),
            (0.75, 1.0, 0, None),
            (1.0, 0.75, 0, None),
        ]);
    }

    #[test]
    fn keeps_a_take_with_the_cursor_at_the_next_tempo() {
        follows_each(&[
            (0.9, 1.25, 0, Some(0.9)),
            (0.9, 1.25, 0, Some(1.25)),
            (1.25, 0.5, 0, Some(1.0)),
            (0.75, 1.0, 0, Some(0.75)),
            (0.75, 1.0, 0, Some(1.0)),
            (1.0, 0.75, 0, Some(1.0)),
            (1.0, 0.75, 0, Some(0.75)),
        ]);
    }

    #[test]
    fn follows_a_tempo_that_changes_again_before_it_is_heard() {
        follows(&[
            Change {
                then: Some(1.25),
                ..Change::of(0.75, 0.5, 0, None)
            },
            Change {
                then: Some(0.9),
                ..Change::of(0.9, 1.25, 3, Some(1.0))
            },
            Change {
                then: Some(1.0),
                ..Change::of(1.0, 0.75, 0, None)
            },
        ]);
    }

    #[test]
    fn keeps_a_take_that_starts_while_a_tempo_is_on_its_way() {
        follows(&[
            Change {
                entry_ms: Some(20),
                ..Change::of(0.8, 0.5, 0, Some(1.0))
            },
            Change {
                entry_ms: Some(20),
                ..Change::of(0.8, 1.25, 0, Some(1.0))
            },
        ]);
    }

    fn loudest(found: (f32, f64), (event, samples): (&Event, &[f32]), tempo: f64) -> (f32, f64) {
        let Event::RecordingChunk {
            start_frame,
            offset,
            first_sample,
            length,
            ..
        } = event
        else {
            return found;
        };
        let chunk = samples[*first_sample..first_sample + length]
            .iter()
            .enumerate();
        let places = chunk
            .map(|(index, sample)| (sample.abs(), start_frame + (offset + real(index)) * tempo));
        places.fold(
            found,
            |best, next| if next.0 > best.0 { next } else { best },
        )
    }

    fn record_a_click(to: f64, after: usize) -> f64 {
        let mut player = Player::new(RATE);
        lay_click(&mut player, Change::of(0.8, to, 0, None), (None, 0.0));
        let start = [
            Command::Mount {
                frame_count: real(SONG_FRAMES),
            },
            Command::Transport(Transport::Set(Setting::Tempo(0.8))),
            Command::Transport(Transport::Play {
                command: 1.0,
                revision: 1.0,
                latency: Latency::new(0.0, 0.0).unwrap(),
                pauses: 0.0,
            }),
        ];
        for command in start {
            player.apply(0.0, command);
        }
        let recorded = TURN + after;
        let click = (recorded + 60) * QUANTUM + 37;
        let mut heard = Heard {
            sound: Vec::new(),
            lines: Vec::new(),
        };
        let mut placed = (0.0_f32, 0.0);
        for quantum in 0..recorded + 100 {
            let at = quantum * QUANTUM;
            let sent = match quantum {
                TURN => Some(Transport::Set(Setting::Tempo(to))),
                _ if quantum == recorded => Some(Transport::StartRecording {
                    take: 1.0,
                    revision: 1.0,
                    latency: Latency::new(0.0, 0.0).unwrap(),
                    frame: 0.0,
                    pass: false,
                    played: false,
                }),
                _ => None,
            };
            if let Some(order) = sent {
                player.apply(real(at), Command::Transport(order));
            }
            let mut input = [0.0_f32; QUANTUM];
            if let Some(sample) = input.get_mut(click.wrapping_sub(at)) {
                *sample = 0.9;
            }
            if let Some(roll) = player.begin_quantum(real(at), QUANTUM, Some(Input::mono(&input))) {
                player.end_quantum(roll);
                player.work(Queued::default());
            }
            player.drain_events(|event, samples| {
                heard.keep(at, event);
                placed = loudest(placed, (event, samples), to);
            });
        }
        (placed.1 - heard.cursor(click)) / real(FRAMES_PER_MS)
    }

    #[test]
    fn places_a_take_started_while_a_tempo_is_on_its_way() {
        for to in [1.25, 0.5] {
            for after in [1, 20, 200] {
                let off = record_a_click(to, after);
                assert!(
                    off.abs() < 0.5,
                    "0.8 to {to}, recorded {after} quanta later: {off:.1} ms"
                );
            }
        }
    }
}
