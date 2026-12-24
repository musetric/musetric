#[cfg(test)]
mod tests {
    use musetric_dsp::{
        page_mix::PageShape,
        player::{
            Beats, Command, Load, Player, PlayerCommandKind, PlayerEventKind, Remote, Transport,
            words,
        },
        render::{CHANNELS, Piece, QUANTUM, STEM_COUNT},
    };
    use musetric_native_engine::{Engine, Refusal, Refused, open};

    const RATE: u32 = 48_000;
    const SONG_FRAMES: usize = 96_000;
    const PAGE_STARTS: [i64; 3] = [0, 30_011, 61_440];
    const QUANTA: usize = 420;
    const SIZES: [usize; 4] = [1, 96, 1_000, 4_096];
    const TAKE_FRAMES: [usize; 2] = [40_000, 20_000];
    const TAKE_PAGE_STARTS: [i64; 2] = [0, 19_200];
    const BURST: usize = 96;
    const FADE_FRAMES: usize = 240;
    const TRACKS: usize = STEM_COUNT + 2;
    const SLOTS: usize = STEM_COUNT * PAGE_STARTS.len() + 2 * TAKE_PAGE_STARTS.len();
    const RING_WORDS: usize = 1 << 17;
    const HELD_WORDS: usize = 1 << 15;
    const EVENT_LENGTHS: [(PlayerEventKind, usize); 5] = [
        (PlayerEventKind::Ack, 9),
        (PlayerEventKind::Mounted, 1),
        (PlayerEventKind::Playhead, 14),
        (PlayerEventKind::RequestWindow, 5),
        (PlayerEventKind::LoopTurned, 5),
    ];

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
            (300, vec![kind(Kind::Play), 1.0, 1.0, 2_400.0, 0.0, 0.0]),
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
            (44_100, vec![kind(Kind::Play), 7.0, 4.0, 2_400.0, 0.0, 0.0]),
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
                gain_db: 0.0,
                correction_db: 0.0,
                take: 0,
                moved: 0.0,
                track: STEM_COUNT,
                frame_count: TAKE_FRAMES[0],
            },
            Piece {
                song_start: 50_000.0,
                tempo: 1.0,
                transpose: 0,
                octave: 0,
                gain_db: 0.0,
                correction_db: 0.0,
                take: 0,
                moved: 0.0,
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
    const fn frames(count: usize) -> f64 {
        count as f64
    }

    const fn frame_at(quantum: usize) -> f64 {
        frames(quantum * QUANTUM)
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

    fn play_after(engine: &mut Engine, command: f64, revision: f64, pauses: f64) {
        let words = [
            kind(PlayerCommandKind::Play),
            command,
            revision,
            2_400.0,
            0.0,
            pauses,
        ];
        engine.control.send_words(&words).expect("the play is sent");
    }

    fn play(engine: &mut Engine, command: f64, revision: f64) {
        play_after(engine, command, revision, 0.0);
    }

    fn order(engine: &mut Engine, order: Remote) -> Result<(), Refused> {
        engine
            .control
            .apply(Command::Transport(Transport::Remote(order)))
    }

    fn loud(samples: &[f32]) -> bool {
        samples.iter().any(|sample| *sample != 0.0)
    }

    fn event_kind(kind: PlayerEventKind) -> f64 {
        f64::from(kind as u8)
    }

    fn split_events(posted: &[f64]) -> Vec<&[f64]> {
        let mut rest = posted;
        let mut events = Vec::new();
        while let Some(first) = rest.first() {
            let (_, length) = EVENT_LENGTHS
                .iter()
                .find(|(kind, _)| event_kind(*kind).total_cmp(first).is_eq())
                .expect("the engine posts no other event");
            let (event, after) = rest.split_at(*length);
            events.push(event);
            rest = after;
        }
        events
    }

    fn of_kind(posted: &[f64], kind: PlayerEventKind) -> Vec<&[f64]> {
        let wanted = event_kind(kind);
        split_events(posted)
            .into_iter()
            .filter(|event| event[0].total_cmp(&wanted).is_eq())
            .collect()
    }

    fn acked(posted: &[f64], command: f64) -> bool {
        of_kind(posted, PlayerEventKind::Ack)
            .iter()
            .any(|ack| ack[1].total_cmp(&command).is_eq())
    }

    fn quanta_to_ack(engine: &mut Engine, command: f64) -> usize {
        let mut output = vec![0.0; QUANTUM * CHANNELS];
        let mut posted = Vec::new();
        for quantum in 1..=64 {
            engine.callback.fill(&mut output);
            assert!(!engine.events.read(&mut posted), "the engine failed");
            if acked(&posted, command) {
                return quantum;
            }
        }
        panic!("the command {command} was never acked");
    }

    fn seek(engine: &mut Engine, id: u32) {
        let command = f64::from(id);
        let words = [
            kind(PlayerCommandKind::Seek),
            command,
            command,
            1_000.0 + command,
        ];
        engine.control.send_words(&words).expect("the seek is sent");
    }

    fn fill_for(engine: &mut Engine, callbacks: usize) -> Vec<f32> {
        let mut output = vec![0.0; 96 * CHANNELS];
        for _ in 0..callbacks {
            engine.callback.fill(&mut output);
        }
        output
    }

    fn fill_bursts(engine: &mut Engine, bursts: usize) -> Vec<f32> {
        let mut samples = vec![0.0; bursts * BURST * CHANNELS];
        for output in samples.chunks_mut(BURST * CHANNELS) {
            engine.callback.fill(output);
        }
        samples
    }

    #[test]
    fn tells_the_host_it_is_busy_only_while_the_song_plays() {
        use std::sync::atomic::Ordering::Relaxed;

        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        fill_bursts(&mut engine, 4);
        assert!(!engine.busy.load(Relaxed), "a song laid out is not busy");
        play(&mut engine, 7.0, 3.0);
        assert!(loud(&fill_bursts(&mut engine, 20)));
        assert!(engine.busy.load(Relaxed), "a playing song is busy");
        order(&mut engine, Remote::Pause).expect("the pause is sent");
        fill_bursts(&mut engine, 20);
        assert!(!engine.busy.load(Relaxed), "a paused song is not");
    }

    #[test]
    fn pauses_for_the_system_where_the_sound_stopped() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        play(&mut engine, 7.0, 3.0);
        assert!(loud(&fill_bursts(&mut engine, 100)));
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted));
        posted.clear();
        order(&mut engine, Remote::Pause).expect("the pause is sent");
        let samples = fill_bursts(&mut engine, 40);
        assert!(!engine.events.read(&mut posted));
        let last = samples
            .iter()
            .rposition(|sample| *sample != 0.0)
            .expect("the fade sounds");
        assert!(last / CHANNELS < BURST + QUANTUM + FADE_FRAMES);
        let acks = of_kind(&posted, PlayerEventKind::Ack);
        let [ack] = acks[..] else {
            panic!("the stop gives one ack");
        };
        assert_eq!((ack[1], ack[2], ack[5], ack[6]), (7.0, 0.0, 3.0, 0.0));
        let sounded = 100 * BURST + last / CHANNELS;
        let [from, to] = [sounded, sounded + QUANTUM].map(frames);
        assert!((from..=to).contains(&ack[4]), "{} past {from}", ack[4]);

        let place = ack[4];
        posted.clear();
        let stop = [kind(PlayerCommandKind::Stop), 8.0, 3.0, place + 12_000.0];
        engine.control.send_words(&stop).expect("the stop is sent");
        fill_bursts(&mut engine, 4);
        assert!(!engine.events.read(&mut posted));
        let replies = of_kind(&posted, PlayerEventKind::Ack);
        let [reply] = replies[..] else {
            panic!("the page's stop gives one ack");
        };
        assert_eq!((reply[1], reply[2]), (8.0, 0.0));
        assert!(
            (reply[4] - place).abs() < 0.5,
            "{} is not {place}",
            reply[4]
        );
    }

    #[test]
    fn page_stop_silences_native_callback_after_the_fade() {
        let song = song();
        for before in [99, 100, 101] {
            let mut engine = open(RATE);
            mount(&mut engine, &song);
            play(&mut engine, 7.0, 3.0);
            assert!(loud(&fill_bursts(&mut engine, before)));
            let stop = [kind(PlayerCommandKind::Stop), 8.0, 3.0, 0.0];
            engine.control.send_words(&stop).expect("the stop is sent");
            let output = fill_bursts(&mut engine, 40);
            let ten_ms = usize::try_from(RATE / 100).expect("ten milliseconds fit");
            assert!(!loud(&output[ten_ms * CHANNELS..]));
            assert!(!loud(&fill_bursts(&mut engine, 10)));
            let mut posted = Vec::new();
            assert!(!engine.events.read(&mut posted));
            assert!(acked(&posted, 8.0), "the stop was not acked");
        }
    }

    fn last_ack(engine: &mut Engine) -> Vec<f64> {
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted));
        let acks = of_kind(&posted, PlayerEventKind::Ack);
        acks.last().expect("an ack is posted").to_vec()
    }

    #[test]
    fn plays_for_the_system_as_it_plays_for_the_page() {
        let song = song();
        let [from_page, from_system] = [false, true].map(|system| {
            let mut engine = open(RATE);
            mount(&mut engine, &song);
            fill_bursts(&mut engine, 4);
            if system {
                order(&mut engine, Remote::Play).expect("the play is sent");
            } else {
                play(&mut engine, 1.0, 1.0);
            }
            fill_bursts(&mut engine, 200)
        });
        assert!(loud(&from_page));
        assert_eq!(from_page, from_system);
    }

    #[test]
    fn refuses_the_system_without_a_song() {
        let song = song();
        let mut engine = open(RATE);
        let refused = Err(Refused::Unmounted);
        assert_eq!(order(&mut engine, Remote::Play), refused);
        mount(&mut engine, &song);
        assert_eq!(order(&mut engine, Remote::Play), Ok(()));
        assert!(loud(&fill_bursts(&mut engine, 100)));
        let unmount = [kind(PlayerCommandKind::Unmount)];
        assert_eq!(engine.control.send_words(&unmount), Ok(()));
        assert_eq!(order(&mut engine, Remote::Play), refused);
    }

    #[test]
    fn plays_nothing_by_a_play_that_the_page_sent_before_it_heard_of_the_pause() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        play(&mut engine, 1.0, 1.0);
        assert!(loud(&fill_bursts(&mut engine, 100)));
        order(&mut engine, Remote::Pause).expect("the pause is sent");
        play(&mut engine, 2.0, 1.0);
        fill_bursts(&mut engine, 40);
        let refused = last_ack(&mut engine);
        assert_eq!((refused[1], refused[2], refused[8]), (2.0, 0.0, 1.0));
        assert!(!loud(&fill_bursts(&mut engine, 100)));

        play_after(&mut engine, 3.0, 1.0, refused[8]);
        assert!(loud(&fill_bursts(&mut engine, 100)));
        let taken = last_ack(&mut engine);
        assert_eq!((taken[1], taken[2]), (3.0, 1.0));
    }

    #[test]
    fn plays_and_pauses_by_one_button_however_fast_it_is_pressed() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        fill_bursts(&mut engine, 4);
        let mut pressed = |times: usize| {
            for _ in 0..times {
                order(&mut engine, Remote::Toggle).expect("the press is sent");
            }
            fill_bursts(&mut engine, 40);
            let playing = last_ack(&mut engine)[2];
            (playing, loud(&fill_bursts(&mut engine, 40)))
        };
        assert_eq!(pressed(1), (1.0, true));
        assert_eq!(pressed(2), (1.0, true));
        assert_eq!(pressed(1), (0.0, false));
        assert_eq!(pressed(2), (0.0, false));
        assert_eq!(pressed(3), (1.0, true));
    }

    #[test]
    fn seeks_for_the_system_within_the_song_and_the_range() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        play(&mut engine, 1.0, 5.0);
        fill_bursts(&mut engine, 100);
        let mut sought = |frame: f64| {
            order(&mut engine, Remote::Seek { frame }).expect("the seek is sent");
            fill_bursts(&mut engine, 100);
            let ack = last_ack(&mut engine);
            (ack[2], ack[5], (ack[4] - frame).abs() < 1_000.0)
        };
        assert_eq!(sought(50_000.0), (1.0, 6.0, true));
        assert_eq!(sought(1e9), (0.0, 7.0, false), "the song ends at once");
        let range = kind(PlayerCommandKind::SetRange);
        let words = [range, 2.0, 1.0, 20_000.0, 60_000.0, 0.0, 0.0, 0.0];
        engine
            .control
            .send_words(&words)
            .expect("the range is sent");
        order(&mut engine, Remote::Pause).expect("the pause is sent");
        fill_bursts(&mut engine, 100);
        for (frame, place) in [(-5.0, 20_000.0), (1e9, 59_999.0)] {
            order(&mut engine, Remote::Seek { frame }).expect("the seek is sent");
            fill_bursts(&mut engine, 10);
            let found = last_ack(&mut engine)[4];
            assert!((found - place).abs() < 0.5, "{found} is not {place}");
        }
    }

    #[test]
    fn plays_a_range_in_a_circle_for_the_system_after_it_was_played_once() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        let range = kind(PlayerCommandKind::SetRange);
        let once = [range, 1.0, 1.0, 0.0, 9_600.0, 1.0, 0.0, 0.0];
        engine.control.send_words(&once).expect("the range is sent");
        play(&mut engine, 2.0, 1.0);
        assert!(loud(&fill_bursts(&mut engine, 200)));
        let ended = last_ack(&mut engine);
        assert_eq!((ended[2], ended[5], ended[6]), (0.0, 1.0, 1.0));

        order(&mut engine, Remote::Play).expect("the play is sent");
        fill_bursts(&mut engine, 200);
        assert!(loud(&fill_bursts(&mut engine, 100)));
        let playing = last_ack(&mut engine);
        assert_eq!(
            (playing[2], playing[5], playing[6]),
            (1.0, 2.0, 0.0),
            "the page counts a revision for the end, and the engine does too"
        );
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
        mount(&mut engine, &song);
        assert!(
            !loud(&fill_for(&mut engine, 4)),
            "a command reached the failed player"
        );
        assert!(!engine.events.read(&mut posted));
        assert_eq!(
            engine.control.take_refusals(),
            Vec::new(),
            "what the failed engine drops is not refused"
        );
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
        let callbacks = 8 * 60 * usize::try_from(RATE).expect("a rate fits") / 1_024;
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
        let stop = [kind(PlayerCommandKind::Stop), 3.0, 1.0, 0.0];
        engine.control.send_words(&stop).expect("the stop is sent");
        for _ in 0..usize::try_from(RATE).expect("a rate fits") / 1_024 {
            engine.callback.fill(&mut output);
        }
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted), "the engine failed");
        assert!(acked(&posted, 3.0), "the stop was not acked");
        let lines = of_kind(&posted, PlayerEventKind::Playhead);
        let last = lines.last().expect("the engine posted lines");
        assert!(
            last[6].abs() < f64::EPSILON,
            "the line at rest after a full queue was dropped"
        );
    }

    #[test]
    fn applies_a_stop_behind_a_hundred_pages_as_soon_as_one_sent_alone() {
        let song = song();
        let stop = [kind(PlayerCommandKind::Stop), 2.0, 2.0, 0.0];
        let laid = tracks(&song);
        let replaced: Vec<_> = laid.iter().flat_map(pages).collect();
        let mut quanta = Vec::new();
        for pages_before in [0, 100] {
            let mut engine = open(RATE);
            mount(&mut engine, &song);
            play(&mut engine, 1.0, 1.0);
            assert!(loud(&fill_for(&mut engine, 100)));
            let mut posted = Vec::new();
            assert!(!engine.events.read(&mut posted));
            for (shape, samples) in replaced.iter().cycle().take(pages_before) {
                engine
                    .control
                    .put_page(*shape, samples.clone())
                    .expect("the page is sent");
            }
            engine.control.send_words(&stop).expect("the stop is sent");
            quanta.push(quanta_to_ack(&mut engine, 2.0));
            assert_eq!(engine.control.take_refusals(), Vec::new());
        }
        assert_eq!(quanta[0], quanta[1], "the stop waited behind the pages");
    }

    #[test]
    fn posts_what_the_player_acked_before_a_restart_in_the_same_quantum() {
        let song = song();
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        fill_for(&mut engine, 4);
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted));
        seek(&mut engine, 2);
        engine.control.restart().expect("the restart is sent");
        fill_for(&mut engine, 4);
        posted.clear();
        assert!(!engine.events.read(&mut posted));
        assert!(
            acked(&posted, 2.0),
            "the restart dropped the ack of the seek before it"
        );
    }

    const FIRST_SEEK: u32 = 10_000;

    fn seek_batch(engine: &mut Engine, batch: u32) {
        for index in 0..8 {
            seek(engine, FIRST_SEEK + batch * 8 + index);
        }
        let mut output = vec![0.0; QUANTUM * CHANNELS];
        engine.callback.fill(&mut output);
    }

    fn batches_past_the_queue(song: &Song) -> u32 {
        let mut engine = open(RATE);
        mount(&mut engine, song);
        fill_for(&mut engine, 4);
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted));
        posted.clear();
        let mut batch = 0;
        while posted.len() < RING_WORDS + HELD_WORDS / 2 {
            seek_batch(&mut engine, batch);
            assert!(!engine.events.read(&mut posted), "the engine failed");
            batch += 1;
        }
        batch
    }

    #[test]
    fn posts_no_word_of_the_failed_player_after_its_restart() {
        let song = song();
        let batches = batches_past_the_queue(&song);
        let mut engine = open(RATE);
        mount(&mut engine, &song);
        fill_for(&mut engine, 4);
        let mut posted = Vec::new();
        assert!(!engine.events.read(&mut posted));
        for batch in 0..batches {
            seek_batch(&mut engine, batch);
        }
        engine.control.inject_fault().expect("the fault is sent");
        fill_for(&mut engine, 4);
        posted.clear();
        assert!(
            engine.events.read(&mut posted),
            "the fault was not reported"
        );
        let longest = EVENT_LENGTHS
            .iter()
            .map(|(_, length)| *length)
            .max()
            .expect("the engine posts events");
        assert!(
            posted.len() + longest > RING_WORDS,
            "the queue of events was not full at the fault"
        );
        assert!(
            engine.events.lost_words() > 0,
            "the words held at the fault were not counted"
        );
        engine.control.restart().expect("the restart is sent");
        mount(&mut engine, &song);
        play(&mut engine, 1.0, 1.0);
        assert!(loud(&fill_for(&mut engine, 100)));
        posted.clear();
        assert!(
            !engine.events.read(&mut posted),
            "the restarted engine failed"
        );
        assert!(acked(&posted, 1.0));
        let old = f64::from(FIRST_SEEK);
        assert!(
            of_kind(&posted, PlayerEventKind::Ack)
                .iter()
                .all(|ack| ack[1] < old),
            "the failed player's events came after its restart"
        );
    }

    #[test]
    fn tells_how_much_the_player_does() {
        use PlayerCommandKind as Kind;
        let mut engine = open(RATE);
        mount(&mut engine, &song());
        let takes = engine.control.set_takes(Vec::new());
        takes.expect("the takes are sent");
        let steps = [
            (vec![kind(Kind::SetTempo), 0.75], Load::Idle),
            (
                vec![kind(Kind::Play), 1.0, 1.0, 2_400.0, 0.0, 0.0],
                Load::Stretched,
            ),
            (vec![kind(Kind::SetTempo), 1.0], Load::Plain),
            (vec![kind(Kind::SetTranspose), 3.0], Load::Stretched),
            (vec![kind(Kind::Stop), 2.0, 2.0, 10_000.0], Load::Idle),
        ];
        for (words, expected) in steps {
            let sent = engine.control.send_words(&words);
            sent.expect("the command is sent");
            fill_for(&mut engine, 20);
            assert_eq!(engine.callback.load(), expected, "after {words:?}");
        }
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
        let sent = 300;
        for track in 0..sent {
            engine
                .control
                .set_track(TRACKS + 3 + track, 1_000, vec![0])
                .expect("the layout is sent");
        }
        assert!(loud(&fill_for(&mut engine, 4)));
        let kept = engine.control.take_refusals().len();
        assert!(kept < sent, "the refusals grew without bound");
        assert_eq!(kept + engine.control.lost_refusals(), sent);
    }

    #[test]
    fn refuses_words_that_are_not_a_command() {
        let mut engine = open(RATE);
        let play = kind(PlayerCommandKind::Play);
        let range = kind(PlayerCommandKind::SetRange);
        let refused = [
            vec![],
            vec![99.0],
            vec![play, 1.0, 1.0, 2_400.0, 0.0],
            vec![play, 1.0, 1.0, 2_400.0, 0.5, 0.0],
            vec![play, f64::NAN, 1.0, 2_400.0, 0.0, 0.0],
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
        assert_eq!(
            engine.control.send_words(&record),
            Err(Refused::MicrophoneClosed)
        );
        let loudest = 7.943_282_347_242_815;
        let volumes = [kind(PlayerCommandKind::SetVolumes), loudest, 0.0, 1.0];
        assert_eq!(engine.control.send_words(&volumes), Ok(()));
        assert_eq!(
            engine
                .control
                .send_words(&[play, 1.0, 1.0, 2_400.0, 0.0, 0.0]),
            Ok(())
        );
    }
}
