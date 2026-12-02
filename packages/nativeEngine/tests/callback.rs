#[cfg(test)]
mod tests {
    use musetric_dsp::{
        page_mix::PageShape,
        player::{Beats, Command, Player, PlayerCommandKind, PlayerEventKind, words},
        render::{CHANNELS, Piece, QUANTUM, STEM_COUNT},
    };
    use musetric_native_engine::{Engine, Refusal, Refused, open};

    const RATE: u32 = 48_000;
    const SONG_FRAMES: usize = 96_000;
    const PAGE_STARTS: [i64; 3] = [0, 30_011, 61_440];
    const QUANTA: usize = 420;
    const SIZES: [usize; 7] = [1, 37, 96, 128, 192, 1_000, 4_096];
    const TAKE_FRAMES: [usize; 2] = [40_000, 20_000];
    const TAKE_PAGE_STARTS: [i64; 2] = [0, 19_200];
    const TRACKS: usize = STEM_COUNT + 2;
    const SLOTS: usize = STEM_COUNT * PAGE_STARTS.len() + 2 * TAKE_PAGE_STARTS.len();

    fn noise(length: usize, seed: u32) -> Vec<f32> {
        let mut state = seed.wrapping_mul(2_654_435_761) | 1;
        let scale = f32::from(u16::MAX);
        std::iter::repeat_with(|| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            let high = u16::try_from(state >> 16).expect("the high half is 16 bits");
            f32::from(high) / scale - 0.5
        })
        .take(length)
        .collect()
    }

    fn kind(kind: PlayerCommandKind) -> f64 {
        f64::from(kind as u8)
    }

    fn script() -> Vec<(usize, Vec<f64>)> {
        use PlayerCommandKind as Kind;
        vec![
            (0, vec![kind(Kind::SetLatency), 2_400.0, 0.0]),
            (300, vec![kind(Kind::Play), 1.0, 1.0, 2_400.0, 0.0]),
            (9_001, vec![kind(Kind::Seek), 2.0, 2.0, 50_000.0]),
            (14_000, vec![kind(Kind::SetTempo), 0.75]),
            (14_000, vec![kind(Kind::SetTranspose), 3.0]),
            (
                21_337,
                vec![
                    kind(Kind::SetRange),
                    3.0,
                    1.0,
                    20_000.0,
                    60_000.0,
                    0.0,
                    0.0,
                    0.0,
                ],
            ),
            (30_500, vec![kind(Kind::SetFrozen), 4.0, 1.0]),
            (33_000, vec![kind(Kind::SetFrozen), 5.0, 0.0]),
            (40_960, vec![kind(Kind::Stop), 6.0, 3.0, 40_000.0]),
            (44_100, vec![kind(Kind::Play), 7.0, 4.0, 2_400.0, 0.0]),
            (50_000, vec![kind(Kind::SetVoice), 1.0, 1.0]),
        ]
    }

    struct Song {
        stems: Vec<[Vec<f32>; CHANNELS]>,
        takes: Vec<Vec<f32>>,
        beats: Vec<i32>,
        downbeats: Vec<u8>,
    }

    fn song() -> Song {
        let stems = (0..STEM_COUNT)
            .map(|stem| {
                let seed = u32::try_from(stem * CHANNELS).expect("a seed fits u32");
                [noise(SONG_FRAMES, seed + 1), noise(SONG_FRAMES, seed + 2)]
            })
            .collect();
        Song {
            stems,
            takes: vec![noise(TAKE_FRAMES[0], 11), noise(TAKE_FRAMES[1], 12)],
            beats: (0..19).map(|beat| beat * 5_000 + 77).collect(),
            downbeats: (0..19).map(|beat| u8::from(beat % 4 == 0)).collect(),
        }
    }

    fn pieces() -> Vec<Piece> {
        vec![
            Piece {
                song_start: 30_000.0,
                tempo: 0.8,
                transpose: 2,
                octave: -1,
                track: STEM_COUNT,
                frame_count: TAKE_FRAMES[0],
            },
            Piece {
                song_start: 50_000.0,
                tempo: 1.0,
                transpose: 0,
                octave: 0,
                track: STEM_COUNT + 1,
                frame_count: TAKE_FRAMES[1],
            },
        ]
    }

    struct Laid<'song> {
        track: usize,
        starts: &'static [i64],
        channels: &'song [Vec<f32>],
    }

    fn tracks(song: &Song) -> Vec<Laid<'_>> {
        let stems = song.stems.iter().enumerate().map(|(track, channels)| Laid {
            track,
            starts: &PAGE_STARTS,
            channels,
        });
        let takes = song.takes.iter().enumerate().map(|(take, samples)| Laid {
            track: STEM_COUNT + take,
            starts: &TAKE_PAGE_STARTS,
            channels: std::slice::from_ref(samples),
        });
        stems.chain(takes).collect()
    }

    fn pages(laid: &Laid<'_>) -> Vec<(PageShape, Vec<f32>)> {
        let frames = laid.channels[0].len();
        let starts: Vec<usize> = laid
            .starts
            .iter()
            .map(|start| usize::try_from(*start).expect("a start fits"))
            .collect();
        starts
            .iter()
            .enumerate()
            .map(|(index, from)| {
                let to = starts.get(index + 1).copied().unwrap_or(frames);
                let samples = laid
                    .channels
                    .iter()
                    .flat_map(|channel| channel[*from..to].iter().copied())
                    .collect();
                let shape = PageShape {
                    track: laid.track,
                    index,
                    frames: to - from,
                    channels: laid.channels.len(),
                };
                (shape, samples)
            })
            .collect()
    }

    fn frame_count(laid: &Laid<'_>) -> i64 {
        i64::try_from(laid.channels[0].len()).expect("a track fits i64")
    }

    fn mount(engine: &mut Engine, song: &Song) {
        let data = &mut engine.control;
        data.reserve(SLOTS, TRACKS).expect("the room is sent");
        for laid in tracks(song) {
            data.set_track(laid.track, frame_count(&laid), laid.starts.to_vec())
                .expect("the layout is sent");
            for (shape, samples) in pages(&laid) {
                data.put_page(shape, samples).expect("the page is sent");
            }
        }
        data.set_takes(pieces()).expect("the takes are sent");
        data.set_beats(song.beats.clone(), song.downbeats.clone())
            .expect("the beats are sent");
        data.set_metronome(true, 0.6)
            .expect("the metronome is sent");
        data.apply(Command::Mount {
            frame_count: 96_000.0,
        })
        .expect("the mount is sent");
    }

    fn reference_player(song: &Song) -> Player {
        let mut player = Player::new(RATE);
        let mixer = player.renderer().mixer();
        mixer.reserve_pages(SLOTS);
        for laid in tracks(song) {
            mixer
                .set_track(laid.track, frame_count(&laid), laid.starts)
                .expect("the layout fits");
            for (shape, samples) in pages(&laid) {
                mixer
                    .page_input(shape)
                    .expect("the page fits")
                    .copy_from_slice(&samples);
            }
        }
        player
            .renderer()
            .set_takes(pieces())
            .expect("the takes lie past the stems");
        player
            .metronome()
            .install_beats(Beats::new(song.beats.clone(), song.downbeats.clone()));
        player.set_metronome(true, 0.6);
        player
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of the scene is far below the f64 mantissa"
    )]
    const fn frame_at(quantum: usize) -> f64 {
        (quantum * QUANTUM) as f64
    }

    fn applied_quantum(due: usize, size: usize) -> usize {
        (due.div_ceil(size) * size).div_ceil(QUANTUM)
    }

    fn reference(song: &Song, size: usize) -> (Vec<f32>, Vec<f64>) {
        let mut player = reference_player(song);
        let mut script = script()
            .into_iter()
            .map(|(due, command)| (applied_quantum(due, size), command))
            .peekable();
        let mut samples = Vec::with_capacity(QUANTA * CHANNELS * QUANTUM);
        let mut posted = Vec::new();
        for quantum in 0..QUANTA {
            let at = frame_at(quantum);
            if quantum == 0 {
                let mount = Command::Mount {
                    frame_count: 96_000.0,
                };
                player.apply(at, mount);
            }
            while let Some((_, command)) = script.next_if(|(applied, _)| *applied == quantum) {
                let decoded = words::command(&command).expect("the scene sends commands");
                player.apply(at, decoded);
            }
            play_quantum(&mut player, at, &mut samples, &mut posted);
        }
        (samples, posted)
    }

    fn play_quantum(player: &mut Player, at: f64, samples: &mut Vec<f32>, posted: &mut Vec<f64>) {
        let roll = player.begin_quantum(at, QUANTUM, None);
        player.drain_events(|event, chunk| words::event(posted, event, chunk));
        match roll {
            Some(rolled) => {
                player.end_quantum(rolled);
                let [left, right] = player.output().as_chunks::<QUANTUM>().0 else {
                    panic!("the player renders two channels");
                };
                samples.extend(left.iter().zip(right).flat_map(|(l, r)| [*l, *r]));
            }
            None => samples.resize(samples.len() + CHANNELS * QUANTUM, 0.0),
        }
        player.drain_events(|event, chunk| words::event(posted, event, chunk));
    }

    fn engine_run(song: &Song, size: usize) -> (Vec<f32>, Vec<f64>) {
        let mut engine = open(RATE);
        mount(&mut engine, song);
        let total = QUANTA * QUANTUM;
        let mut script = script().into_iter().peekable();
        let mut samples = vec![0.0; total * CHANNELS];
        let mut posted = Vec::new();
        for (call, output) in samples.chunks_mut(size * CHANNELS).enumerate() {
            let frame = call * size;
            while let Some((_, command)) = script.next_if(|(due, _)| *due <= frame) {
                engine
                    .control
                    .send_words(&command)
                    .expect("the command is sent");
            }
            engine.callback.fill(output);
            assert!(!engine.events.read(&mut posted), "the engine failed");
        }
        assert_eq!(engine.control.take_refusals(), Vec::new());
        (samples, posted)
    }

    #[test]
    fn plays_what_the_player_renders_quantum_by_quantum_at_every_callback_size() {
        let song = song();
        for size in SIZES {
            let (expected, expected_words) = reference(&song, size);
            let (samples, posted) = engine_run(&song, size);
            assert!(expected.iter().any(|sample| *sample != 0.0));
            let differing = samples
                .iter()
                .zip(&expected)
                .filter(|(got, want)| got.to_bits() != want.to_bits())
                .count();
            assert_eq!((size, samples.len(), differing), (size, expected.len(), 0));
            assert_eq!(posted, expected_words, "the events at size {size}");
        }
    }

    fn play(engine: &mut Engine, command: f64, revision: f64) {
        let words = [
            kind(PlayerCommandKind::Play),
            command,
            revision,
            2_400.0,
            0.0,
        ];
        engine.control.send_words(&words).expect("the play is sent");
    }

    fn loud(samples: &[f32]) -> bool {
        samples.iter().any(|sample| *sample != 0.0)
    }

    fn event_kind(kind: PlayerEventKind) -> f64 {
        f64::from(kind as u8)
    }

    fn acked(posted: &[f64], command: f64) -> bool {
        let ack = event_kind(PlayerEventKind::Ack);
        posted
            .windows(2)
            .any(|words| words[0].total_cmp(&ack).is_eq() && words[1].total_cmp(&command).is_eq())
    }

    fn fill_for(engine: &mut Engine, callbacks: usize) -> Vec<f32> {
        let mut output = vec![0.0; 96 * CHANNELS];
        for _ in 0..callbacks {
            engine.callback.fill(&mut output);
        }
        output
    }

    fn failed_engine(song: &Song) -> Engine {
        let mut engine = open(RATE);
        mount(&mut engine, song);
        play(&mut engine, 1.0, 1.0);
        assert!(loud(&fill_for(&mut engine, 100)));
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted));
        engine.control.inject_fault().expect("the fault is sent");
        let mut failed = false;
        for _ in 0..3 {
            fill_for(&mut engine, 1);
            failed |= engine.events.read(&mut posted);
        }
        assert!(failed, "the fault was not reported");
        engine
    }

    #[test]
    fn goes_silent_after_a_fault_until_it_is_restarted() {
        let song = song();
        let mut engine = failed_engine(&song);
        let mut posted = Vec::new();
        for _ in 0..100 {
            assert!(
                !loud(&fill_for(&mut engine, 1)),
                "the engine played after its fault"
            );
        }
        play(&mut engine, 2.0, 2.0);
        assert!(
            !loud(&fill_for(&mut engine, 4)),
            "a command reached the failed player"
        );
        assert!(!engine.events.read(&mut posted));
        engine.control.restart().expect("the restart is sent");
        mount(&mut engine, &song);
        play(&mut engine, 3.0, 3.0);
        assert!(
            loud(&fill_for(&mut engine, 100)),
            "the restarted engine stayed silent"
        );
        assert!(!engine.events.read(&mut posted));
        assert!(acked(&posted, 3.0), "the restarted engine did not ack Play");
    }

    #[test]
    fn applies_an_unmount_and_a_mount_in_the_order_sent() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        assert!(!loud(&fill_for(&mut engine, 4)));
        engine
            .control
            .send_words(&[kind(PlayerCommandKind::Unmount)])
            .expect("the unmount is sent");
        mount(&mut engine, &song);
        play(&mut engine, 1.0, 1.0);
        assert!(
            loud(&fill_for(&mut engine, 100)),
            "the song was unmounted after its mount"
        );
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted));
        assert!(acked(&posted, 1.0));
    }

    #[test]
    fn keeps_playing_while_nobody_reads_its_events() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        let range = [
            kind(PlayerCommandKind::SetRange),
            1.0,
            1.0,
            20_000.0,
            60_000.0,
            0.0,
            0.0,
            0.0,
        ];
        engine
            .control
            .send_words(&range)
            .expect("the range is sent");
        play(&mut engine, 2.0, 1.0);
        let mut output = vec![0.0; 1_024 * CHANNELS];
        let callbacks = 12 * 60 * usize::try_from(RATE).expect("a rate fits") / 1_024;
        for _ in 0..callbacks {
            engine.callback.fill(&mut output);
        }
        assert!(
            loud(&output),
            "the engine stopped while its events went unread"
        );
        assert!(
            engine.events.dropped_lines() > 0,
            "no line of the playhead was dropped"
        );
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted), "the engine failed");
        let stop = [kind(PlayerCommandKind::Stop), 3.0, 1.0, 0.0];
        engine.control.send_words(&stop).expect("the stop is sent");
        fill_for(&mut engine, 8);
        posted.clear();
        assert!(!engine.events.read(&mut posted));
        assert!(
            acked(&posted, 3.0),
            "the stop was not acked after the events were read again"
        );
    }

    #[test]
    fn refuses_a_track_beyond_its_room_and_plays_on() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        play(&mut engine, 1.0, 1.0);
        engine
            .control
            .set_track(TRACKS + 3, 1_000, vec![0])
            .expect("the layout is sent");
        assert!(
            loud(&fill_for(&mut engine, 100)),
            "the engine stopped at a refused track"
        );
        assert_eq!(
            engine.control.take_refusals(),
            vec![Refusal::Track(TRACKS + 3)]
        );
        let mut posted = Vec::new();
        assert!(
            !engine.events.read(&mut posted),
            "a refused track failed the engine"
        );
    }

    #[test]
    fn refuses_words_that_are_not_a_command() {
        let mut engine = open(RATE);
        let play = kind(PlayerCommandKind::Play);
        let range = kind(PlayerCommandKind::SetRange);
        let refused = [
            vec![],
            vec![99.0],
            vec![play, 1.0, 1.0, 2_400.0],
            vec![play, 1.0, 1.0, 2_400.0, 0.5],
            vec![play, f64::NAN, 1.0, 2_400.0, 0.0],
            vec![kind(PlayerCommandKind::SetTranspose), 1.5],
            vec![kind(PlayerCommandKind::SetTranspose), 7.0],
            vec![kind(PlayerCommandKind::SetVoice), 2.0, 1.0],
            vec![kind(PlayerCommandKind::SetTempo), 64.0],
            vec![kind(PlayerCommandKind::SetTempo), 1e12],
            vec![kind(PlayerCommandKind::SetTempo), 0.1],
            vec![kind(PlayerCommandKind::SetVolumes), 0.5, -0.5, 0.5],
            vec![kind(PlayerCommandKind::SetRecordingVolume), -0.1],
            vec![range, 1.0, 1.0, 60_000.0, 20_000.0, 0.0, 0.0, 0.0],
        ];
        for words in refused {
            assert_eq!(
                engine.control.send_words(&words),
                Err(Refused::Unknown),
                "{words:?}"
            );
        }
        let record = [
            kind(PlayerCommandKind::StartRecording),
            1.0,
            1.0,
            2_400.0,
            0.0,
            0.0,
            0.0,
        ];
        assert_eq!(engine.control.send_words(&record), Err(Refused::Recording));
        let loudest = 7.943_282_347_242_815;
        let volumes = [kind(PlayerCommandKind::SetVolumes), loudest, 0.0, 1.0];
        assert_eq!(engine.control.send_words(&volumes), Ok(()));
        assert_eq!(
            engine.control.send_words(&[play, 1.0, 1.0, 2_400.0, 0.0]),
            Ok(())
        );
    }
}
