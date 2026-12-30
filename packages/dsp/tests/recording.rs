#[cfg(test)]
mod tests {
    use std::{
        collections::{HashMap, VecDeque},
        f64::consts::{FRAC_1_SQRT_2, PI, SQRT_2, TAU},
        mem,
        ops::Range,
    };

    use musetric_dsp::{
        gap::fade,
        limiter::LIMIT,
        page_mix::{FADE_FRAMES, PageShape},
        player::{
            Beats, Command, Event, Input, Latency, Loop, PlayRange, Player, Remote, Roll, Setting,
            Shape, Tap, Transport,
        },
        render::{CHANNELS, QUANTUM, STEM_COUNT},
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const SONG_FRAMES: f64 = 480_000.0;
    const INPUT_LATENCY: f64 = 1_900.0;
    const ROUND_TRIP: f64 = 4_800.0;
    const SCALE: f32 = 1_048_576.0;
    const FADE_QUANTA: usize = 2;
    const SILENT: f32 = -0.5;
    const LOUDER: f32 = 0.25;
    const LOUDEST: f32 = SILENT.abs() + LOUDER;
    const AMPLITUDE: f64 = 0.3;
    const NOTE: f64 = 520.0;
    const LOW_NOTE: f64 = 110.0;
    const LEAD_NOTE: f64 = 330.0;
    const LEAD_AMPLITUDE: f64 = 0.4;
    const PRESS_SECONDS: f64 = 0.3;
    const AROUND: usize = 2_048;
    const LANDING: f64 = 48_000.0;
    const PRESSES: [f64; 5] = [0.13, 0.3, 0.21, 0.37, 0.17];
    const LEVEL_TOLERANCE: f64 = 0.05;
    const OVER_FULL_SCALE: f64 = 2.0;

    #[derive(Clone, Copy)]
    struct Rejoin {
        at: f64,
        back: f64,
    }

    #[derive(Clone, Copy)]
    struct Tone {
        hertz: f64,
        rejoin: Option<Rejoin>,
    }

    impl Tone {
        const fn steady(hertz: f64) -> Self {
            Self {
                hertz,
                rejoin: None,
            }
        }

        fn sample(&self, frame: f64) -> f32 {
            let (moment, turned) = match self.rejoin {
                Some(rejoin) if frame >= rejoin.at => (frame - rejoin.back, PI),
                _ => (frame, 0.0),
            };
            let phase = TAU * self.hertz * moment / f64::from(RATE) + turned;
            to_sample(AMPLITUDE * libm::sin(phase))
        }

        fn turn(&self) -> f64 {
            2.0 * libm::sin(PI * self.hertz / f64::from(RATE))
        }

        fn step(&self) -> f64 {
            AMPLITUDE * self.turn()
        }

        fn bend(&self) -> f64 {
            AMPLITUDE * self.turn() * self.turn()
        }

        fn period(&self) -> usize {
            to_count((f64::from(RATE) / self.hertz).round())
        }
    }

    #[derive(Clone, Copy)]
    enum Channels {
        Mono,
        SilentSecond,
        SilentFirst,
        Copied,
        Stereo(Tone),
    }

    struct Run {
        from: f64,
        sung: Vec<f64>,
    }

    struct PlayedRun {
        from: f64,
        played: Vec<[f32; CHANNELS]>,
    }

    impl Run {
        fn places(&self) -> impl Iterator<Item = f64> {
            (0..self.sung.len()).map(|index| self.from + to_frames(index))
        }

        fn end(&self) -> f64 {
            self.from + to_frames(self.sung.len())
        }

        fn goes_on_into(&self, next: &Self) -> bool {
            (next.from - self.end()).abs() <= 1.0
        }

        fn voice(&self) -> impl Iterator<Item = f64> {
            self.sung.iter().map(|sung| sung / f64::from(SCALE))
        }
    }

    #[derive(Clone, Copy)]
    struct Edges {
        crossed: bool,
        closed: bool,
    }

    struct Singer {
        player: Player,
        latency: Latency,
        at: f64,
        song: f64,
        revision: f64,
        commands: f64,
        heard: VecDeque<Option<f64>>,
        played: Vec<f64>,
        runs: Vec<Run>,
        flushed: bool,
        tapped: Option<Tap>,
        lift: f32,
        drive: f32,
        tone: Option<Tone>,
        channels: Channels,
        passes_begun: usize,
        passes_ended: Vec<bool>,
        cursor: f64,
        keeps_played: bool,
        sounded: HashMap<usize, [f32; CHANNELS]>,
        sounded_at: HashMap<usize, f64>,
        played_runs: Vec<PlayedRun>,
    }

    impl Singer {
        fn new() -> Self {
            let mut singer = Self::resting();
            singer.record();
            singer.play();
            singer
        }

        fn singing(tone: Tone) -> Self {
            let mut singer = Self::resting();
            singer.tone = Some(tone);
            singer.record();
            singer.play();
            singer
        }

        fn resting() -> Self {
            Self::with_latency(ROUND_TRIP, INPUT_LATENCY)
        }

        fn with_latency(total: f64, input: f64) -> Self {
            let mut player = Player::new(RATE);
            player.apply(
                0.0,
                Command::Mount {
                    frame_count: SONG_FRAMES,
                },
            );
            Self {
                player,
                latency: Latency::new(total, input).expect("the latency is whole"),
                at: 0.0,
                song: 0.0,
                revision: 0.0,
                commands: 0.0,
                heard: VecDeque::from(vec![None; to_count(total)]),
                played: Vec::new(),
                runs: Vec::new(),
                flushed: false,
                tapped: None,
                lift: 0.0,
                drive: 1.0,
                tone: None,
                channels: Channels::Mono,
                passes_begun: 0,
                passes_ended: Vec::new(),
                cursor: 0.0,
                keeps_played: false,
                sounded: HashMap::new(),
                sounded_at: HashMap::new(),
                played_runs: Vec::new(),
            }
        }

        fn click(&mut self) {
            let beats = (0..200).map(|beat| beat * 2_400 + 300).collect();
            let downbeats = (0..200).map(|beat| u8::from(beat % 4 == 0)).collect();
            self.player
                .metronome()
                .install_beats(Beats::new(beats, downbeats));
            self.player.set_metronome(true, 0.6);
        }

        fn lay_lead(&mut self) {
            let frames = to_count(SONG_FRAMES);
            let mixer = self.player.renderer().mixer();
            let length = i64::try_from(frames).expect("the song is short");
            mixer
                .set_track(0, length, &[0])
                .expect("the lead is laid out");
            let shape = PageShape {
                track: 0,
                index: 0,
                frames,
                channels: 1,
            };
            let page = mixer.page_input(shape).expect("the lead fits its page");
            for (frame, sample) in page.iter_mut().enumerate() {
                let phase = TAU * LEAD_NOTE * to_frames(frame) / f64::from(RATE);
                *sample = to_sample(LEAD_AMPLITUDE * libm::sin(phase));
            }
        }

        fn move_lead(&mut self, volume: f32) {
            let mut volumes = [1.0; STEM_COUNT];
            volumes[0] = volume;
            self.order(Transport::Set(Setting::Volumes(volumes)));
        }

        fn record(&mut self) {
            self.arm(false);
        }

        fn arm(&mut self, pass: bool) {
            self.runs.clear();
            self.flushed = false;
            self.tapped = None;
            self.order(Transport::StartRecording {
                take: 1.0,
                revision: self.revision,
                latency: self.latency,
                frame: self.song,
                pass,
                played: self.keeps_played,
            });
        }

        fn play(&mut self) {
            let command = self.next_command();
            self.order(Transport::Play {
                pauses: 0.0,
                command,
                revision: self.revision,
                latency: self.latency,
            });
        }

        fn next_command(&mut self) -> f64 {
            self.commands += 1.0;
            self.commands
        }

        fn order(&mut self, order: Transport) {
            self.player.apply(self.at, Command::Transport(order));
        }

        fn freeze(&mut self, frozen: bool) {
            let command = self.next_command();
            self.order(Transport::SetFrozen { command, frozen });
        }

        fn seek(&mut self, frame: f64) {
            let command = self.next_command();
            self.order(Transport::Seek {
                command,
                revision: self.revision + 1.0,
                frame,
            });
        }

        fn flush(&mut self) {
            self.order(Transport::FlushRecording);
        }

        fn remote(&mut self, order: Remote) {
            self.order(Transport::Remote(order));
        }

        fn stop(&mut self) {
            let command = self.next_command();
            self.order(Transport::Stop {
                command,
                revision: self.revision,
                frame: self.song,
            });
        }

        fn end_take(&mut self) {
            self.stop();
            self.flush();
            self.pass(40);
        }

        fn lose_output(&mut self, stand: Option<f64>) {
            self.player.lose_output_and_end_take(stand);
            self.pass(1);
            if let Some(frame) = stand {
                self.player.stand_at(frame);
            }
            self.remote(Remote::Pause);
            self.flush();
            self.pass(40);
        }

        fn sing(&self) -> Vec<f32> {
            if let Some(tone) = self.tone {
                return (0..QUANTUM)
                    .map(|frame| tone.sample(self.at + to_frames(frame)) * self.drive)
                    .collect();
            }
            self.heard
                .iter()
                .take(QUANTUM)
                .map(|heard| heard.map_or(SILENT, to_voice) + self.lift)
                .collect()
        }

        fn pair(&self, voice: &[f32]) -> Option<(Vec<f32>, Vec<f32>)> {
            let silence = vec![0.0; voice.len()];
            match self.channels {
                Channels::Mono => None,
                Channels::SilentSecond => Some((voice.to_vec(), silence)),
                Channels::SilentFirst => Some((silence, voice.to_vec())),
                Channels::Copied => Some((voice.to_vec(), voice.to_vec())),
                Channels::Stereo(second) => {
                    let sung = (0..voice.len())
                        .map(|frame| second.sample(self.at + to_frames(frame)))
                        .collect();
                    Some((voice.to_vec(), sung))
                }
            }
        }

        fn pass(&mut self, quanta: usize) {
            for _ in 0..quanta {
                let voice = self.sing();
                let pair = self.pair(&voice);
                let input = match &pair {
                    Some((left, right)) => Input::stereo(left, right).expect("the channels match"),
                    None => Input::mono(&voice),
                };
                let begun = self.player.begin_quantum(self.at, QUANTUM, Some(input));
                let rolls = begun.is_some();
                self.render(begun);
                self.read();
                self.hear(rolls);
                self.at += to_frames(QUANTUM);
            }
        }

        fn render(&mut self, begun: Option<Roll>) {
            if let Some(roll) = begun {
                self.player.end_quantum(roll);
            }
        }

        fn hear(&mut self, rolls: bool) {
            self.heard.drain(..QUANTUM);
            if !rolls {
                self.heard.extend([None; QUANTUM]);
                return;
            }
            let played = (0..QUANTUM).map(|frame| self.song + to_frames(frame));
            let output = self.player.output();
            for (frame, song) in played.clone().enumerate() {
                let sample = [output[frame], output[QUANTUM + frame]];
                self.sounded.insert(to_count(song), sample);
                self.sounded_at
                    .insert(to_count(song), self.at + to_frames(frame));
            }
            self.heard.extend(played.clone().map(Some));
            self.played.extend(played);
            self.song += to_frames(QUANTUM);
        }

        fn read(&mut self) {
            let Self {
                player,
                runs,
                song,
                revision,
                flushed,
                tapped,
                passes_begun,
                passes_ended,
                cursor,
                played_runs,
                ..
            } = self;
            player.drain_events(|event, samples| match *event {
                Event::Ack(ack) if ack.revision > *revision => {
                    *revision = ack.revision;
                    *song = ack.frame;
                }
                Event::RecordingChunk {
                    start_frame,
                    offset,
                    first_sample,
                    length,
                    ..
                } => {
                    let run = run_at(runs, start_frame, offset);
                    let sung = samples[first_sample..first_sample + length].iter();
                    run.sung.extend(sung.map(|sample| to_song(*sample)));
                }
                Event::RecordingPlayed {
                    start_frame,
                    offset,
                    first_sample,
                    length,
                    ..
                } => {
                    let interleaved = &samples[first_sample..first_sample + CHANNELS * length];
                    played_at(played_runs, start_frame, offset)
                        .extend(interleaved.as_chunks::<CHANNELS>().0.iter().copied());
                }
                Event::RecordingFlushed { tap, .. } => {
                    *flushed = true;
                    *tapped = tap;
                }
                Event::RecordingPassStarted => *passes_begun += 1,
                Event::RecordingPassEnded { complete } => passes_ended.push(complete),
                Event::Playhead { line, .. } if line.shape == Shape::Held => *cursor = line.frame,
                _ => {}
            });
        }

        fn voice(&self) -> Vec<f64> {
            self.runs.iter().flat_map(Run::voice).collect()
        }

        fn edges(&self, index: usize) -> Edges {
            let run = &self.runs[index];
            let crossed = index
                .checked_sub(1)
                .and_then(|before| self.runs.get(before))
                .is_some_and(|before| before.goes_on_into(run));
            let closed = !self
                .runs
                .get(index + 1)
                .is_some_and(|after| run.goes_on_into(after));
            Edges { crossed, closed }
        }

        fn expect_all_in_place(&self, sung: Range<usize>) {
            self.expect_in_place(&[sung]);
        }

        fn expect_in_place(&self, sung: &[Range<usize>]) {
            assert!(self.flushed, "the take has ended");
            let heard: Vec<f64> = sung
                .iter()
                .flat_map(|range| &self.played[range.clone()])
                .copied()
                .collect();
            let mut next = 0;
            for (index, run) in self.runs.iter().enumerate() {
                let placed = heard[next..]
                    .iter()
                    .zip(run.places())
                    .take_while(|(frame, place)| (*frame - place).abs() < 0.5)
                    .count();
                assert!(placed > 0, "run {index} begins where the song was played");
                let kept = run.sung.len() - placed;
                assert!(
                    kept <= fade_frames(),
                    "run {index} goes on {kept} frames past what was played"
                );
                expect_faded(run, placed, self.edges(index));
                next += placed;
            }
            assert_eq!(next, heard.len(), "the take has what was sung");
        }
    }

    fn expect_faded(run: &Run, placed: usize, edges: Edges) {
        let length = run.sung.len();
        let fade = fade_frames();
        let span = length.min(fade);
        for (frame, (sung, place)) in run.sung.iter().zip(run.places()).enumerate() {
            let fall = if edges.closed && frame + span >= length {
                falling(frame + span - length, span)
            } else {
                1.0
            };
            let rise = if edges.crossed { 1.0 } else { rising(frame) };
            if frame >= placed {
                let bound = to_song(LOUDEST) * fall + 1.0;
                assert!(sung.abs() <= bound, "frame {frame} past the place: {sung}");
            } else if edges.crossed && frame < fade {
                let silent = to_song(SILENT);
                let low = place.min(silent) * fall - 1.0;
                let high = place.max(silent) * fall + 1.0;
                assert!(
                    (low..=high).contains(sung),
                    "frame {frame} of a crossfade: {sung} out of {low}..{high}"
                );
            } else {
                let expected = place * rise * fall;
                assert!(
                    (sung - expected).abs() <= 1.0,
                    "frame {frame} at {place}: {sung} for {expected}"
                );
            }
        }
    }

    fn played_at(runs: &mut Vec<PlayedRun>, from: f64, offset: f64) -> &mut Vec<[f32; CHANNELS]> {
        if offset == 0.0 {
            let played = Vec::new();
            runs.push(PlayedRun { from, played });
        }
        let run = runs.last_mut().expect("a run begins at its offset 0");
        assert_eq!(to_frames(run.played.len()), offset, "a run has no hole");
        &mut run.played
    }

    fn run_at(runs: &mut Vec<Run>, from: f64, offset: f64) -> &mut Run {
        if offset == 0.0 {
            let sung = Vec::new();
            runs.push(Run { from, sung });
        }
        let run = runs.last_mut().expect("a run begins at its offset 0");
        assert_eq!(to_frames(run.sung.len()), offset, "a run has no hole");
        run
    }

    fn pending(later: f64) -> usize {
        to_count(ROUND_TRIP - INPUT_LATENCY + later)
    }

    fn round_trip() -> usize {
        to_count(ROUND_TRIP)
    }

    fn fade_frames() -> usize {
        usize::try_from(FADE_FRAMES).expect("a fade lasts a few hundred frames")
    }

    fn falling(frame: usize, span: usize) -> f64 {
        let at = i64::try_from(frame).expect("a fade lasts a few hundred frames");
        let reach = i64::try_from(span).expect("a fade lasts a few hundred frames");
        f64::from(fade(at, reach))
    }

    fn rising(frame: usize) -> f64 {
        1.0 - falling(frame, fade_frames())
    }

    fn quanta_of(seconds: f64) -> usize {
        to_count((seconds * f64::from(RATE) / to_frames(QUANTUM)).round())
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a scene lasts seconds"
    )]
    const fn to_count(frames: f64) -> usize {
        frames as usize
    }

    #[expect(clippy::cast_precision_loss, reason = "a scene lasts seconds")]
    const fn to_frames(count: usize) -> f64 {
        count as f64
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "a frame of the song is below the mantissa of an f32"
    )]
    fn to_voice(frame: f64) -> f32 {
        frame as f32 / SCALE
    }

    #[expect(clippy::cast_possible_truncation, reason = "a sung sample is an f32")]
    const fn to_sample(value: f64) -> f32 {
        value as f32
    }

    fn to_song(voice: f32) -> f64 {
        f64::from(voice * SCALE)
    }

    fn steepest_step(voice: &[f64]) -> f64 {
        voice
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .fold(0.0, f64::max)
    }

    fn steepest_bend(voice: &[f64]) -> f64 {
        voice
            .windows(3)
            .map(|three| (three[2] - 2.0 * three[1] + three[0]).abs())
            .fold(0.0, f64::max)
    }

    fn loudness(voice: &[f64]) -> f64 {
        let power = voice.iter().map(|sample| sample * sample).sum::<f64>();
        libm::sqrt(power / to_frames(voice.len()))
    }

    fn against_the_tone(loudness: f64) -> f64 {
        20.0 * libm::log10(loudness * SQRT_2 / AMPLITUDE)
    }

    fn deepest_dip(voice: &[f64], starts: Range<usize>, period: usize) -> f64 {
        let quietest = voice[starts.start..starts.end + period]
            .windows(period)
            .map(loudness)
            .fold(f64::INFINITY, f64::min);
        against_the_tone(quietest)
    }

    fn around(join: usize) -> Range<usize> {
        join - AROUND..join + AROUND
    }

    fn expect_whole_take(singer: &mut Singer) {
        expect_take_from(singer, 0);
    }

    fn expect_take_from(singer: &mut Singer, first: usize) {
        singer.end_take();
        singer.expect_all_in_place(first..singer.played.len());
    }

    fn ending(singer: &Singer) -> f64 {
        let written = singer.runs.last().map_or(0.0, Run::end);
        written - to_frames(singer.played.len())
    }

    fn expect_gone_on(singer: &Singer, why: &str) {
        assert_eq!(singer.runs.len(), 2, "{why}");
        assert!(singer.runs[0].goes_on_into(&singer.runs[1]), "{why}");
    }

    fn press_and_go_on(hertz: f64, turned: bool, sought: bool) -> Singer {
        let mut singer = Singer::singing(Tone::steady(hertz));
        singer.pass(200);
        let pressed = singer.at;
        singer.freeze(true);
        singer.pass(quanta_of(PRESS_SECONDS));
        if sought {
            singer.seek(singer.song);
        }
        if turned {
            let caught = pressed + to_frames(FADE_QUANTA * QUANTUM) + ROUND_TRIP;
            let at = singer.at + ROUND_TRIP;
            let rejoin = Some(Rejoin {
                at,
                back: at - caught,
            });
            singer.tone = Some(Tone { hertz, rejoin });
        }
        singer.freeze(false);
        singer.pass(200);
        singer.end_take();
        expect_gone_on(&singer, "the release goes on where the take stopped");
        singer
    }

    fn expect_smooth_join(singer: &Singer, tone: &Tone) {
        expect_smooth_join_at(singer, tone, singer.runs[0].sung.len());
    }

    fn expect_smooth_join_at(singer: &Singer, tone: &Tone, join: usize) {
        let voice = singer.voice();
        let near = &voice[around(join)];
        let step = steepest_step(near);
        let bend = steepest_bend(near);
        let dip = deepest_dip(&voice, around(join), tone.period());
        let own = (tone.step(), tone.bend());
        assert!(
            step <= 1.1 * own.0 && bend <= 2.0 * own.1 && dip > -1.0,
            "the join steps by {step} and bends by {bend} against {own:?}, dips by {dip} dB"
        );
    }

    fn expect_faded_around_a_seek(singer: &Singer) {
        let tone = Tone::steady(NOTE);
        let fade = fade_frames();
        assert_eq!(singer.runs.len(), 2, "the seek begins a run");
        let before: Vec<f64> = singer.runs[0].voice().collect();
        let after: Vec<f64> = singer.runs[1].voice().collect();
        let ending = &before[before.len() - fade..];
        let beginning = &after[..fade];
        for (frame, (out, into)) in ending.iter().zip(beginning).enumerate() {
            let fall = falling(frame, fade);
            assert!(out.abs() <= AMPLITUDE * fall + 1e-6, "{frame}: {out}");
            assert!(
                into.abs() <= AMPLITUDE * rising(frame) + 1e-6,
                "{frame}: {into}"
            );
        }
        let last = ending.last().copied().unwrap_or_default();
        assert!(last.abs() < 1e-3, "the run before the seek ends at {last}");
        assert!(
            after[0].abs() < 1e-3,
            "the run after the seek begins at {}",
            after[0]
        );
        let own = 1.1 * tone.step();
        let out = steepest_step(&before[before.len() - 2 * fade..]);
        let into = steepest_step(&after[..2 * fade]);
        assert!(out <= own && into <= own, "{out} and {into} against {own}");
    }

    fn level_of_a_take(channels: Channels) -> f64 {
        let mut singer = Singer::singing(Tone::steady(NOTE));
        singer.channels = channels;
        singer.pass(200);
        singer.end_take();
        assert_eq!(singer.runs.len(), 1, "the take goes on");
        let voice = singer.voice();
        let fade = fade_frames();
        against_the_tone(loudness(&voice[2 * fade..voice.len() - 2 * fade]))
    }

    fn expect_level(channels: Channels, expected: f64, why: &str) {
        let level = level_of_a_take(channels);
        assert!(
            (level - expected).abs() < LEVEL_TOLERANCE,
            "{why}: the take is at {level} dB against {expected} dB"
        );
    }

    fn played_beside(keeps_played: bool) -> (Singer, f64) {
        let mut singer = Singer::resting();
        singer.lay_lead();
        singer.click();
        singer.keeps_played = keeps_played;
        singer.record();
        singer.play();
        singer.pass(200);
        let moved = singer.song;
        singer.move_lead(0.25);
        singer.pass(150);
        singer.seek(240_000.0);
        singer.pass(200);
        singer.end_take();
        (singer, moved)
    }

    fn lead_level(samples: &[[f32; CHANNELS]]) -> f64 {
        let step = TAU * LEAD_NOTE / f64::from(RATE);
        let (real, imaginary) = samples.iter().enumerate().fold(
            (0.0, 0.0),
            |(real, imaginary): (f64, f64), (frame, pair)| {
                let phase = step * to_frames(frame);
                let sample = f64::from(pair[0]);
                (
                    real + sample * libm::cos(phase),
                    imaginary + sample * libm::sin(phase),
                )
            },
        );
        2.0 * libm::hypot(real, imaginary) / to_frames(samples.len())
    }

    #[test]
    fn keeps_beside_the_take_what_the_speaker_played_while_its_lead_was_moved() {
        let (singer, moved) = played_beside(true);
        assert!(singer.flushed, "the take has ended");
        let places = |from: f64, length: usize| (from, length);
        let taken: Vec<_> = singer
            .runs
            .iter()
            .map(|run| places(run.from, run.sung.len()))
            .collect();
        let kept: Vec<_> = singer
            .played_runs
            .iter()
            .map(|run| places(run.from, run.played.len()))
            .collect();
        assert_eq!(kept, taken, "the played song lies where the take lies");
        let fade = fade_frames();
        let mut compared = 0;
        let mut loudest: f32 = 0.0;
        let pairs = singer
            .runs
            .iter()
            .zip(&singer.played_runs)
            .flat_map(|(run, played)| {
                let inner = fade..run.sung.len().saturating_sub(fade);
                run.sung[inner.clone()].iter().zip(&played.played[inner])
            });
        for (sung, sample) in pairs {
            let frame = sung.round();
            let found = (frame >= 0.0).then(|| singer.sounded.get(&to_count(frame)));
            let Some(Some(sounded)) = found else {
                continue;
            };
            assert_eq!(
                sample, sounded,
                "the song played when frame {frame} was sung"
            );
            loudest = loudest.max(sample[0].abs()).max(sample[1].abs());
            compared += 1;
        }
        assert!(singer.runs.len() > 1, "the seek began another run");
        assert!(compared > 50_000, "{compared} frames compared");
        assert!(loudest > 0.05, "the song sounded at {loudest}");
        let first = &singer.played_runs[0];
        let split = to_count(moved - first.from);
        let settled = round_trip() + fade;
        let before = lead_level(&first.played[fade..split]);
        let after = lead_level(&first.played[split + settled..first.played.len() - fade]);
        assert!(
            (before / after - 4.0).abs() < 0.2,
            "the lead moved from {before} to {after} where it was sung"
        );
    }

    const TURNED: f32 = 0.5;
    const TURN_RAMP: f64 = 192.0;

    fn turned_beside(ahead: f64) -> (Singer, f64) {
        let mut singer = Singer::resting();
        singer.lay_lead();
        singer.keeps_played = true;
        singer.record();
        singer.play();
        singer.pass(200);
        let turned = singer.at + ahead;
        singer.player.turn_system_volume(Some(turned), TURNED);
        singer.pass(200);
        singer.end_take();
        (singer, turned)
    }

    fn expect_turned_from(singer: &Singer, turned: f64) {
        let mut before = 0;
        let mut after = 0;
        let run = &singer.runs[0];
        let played = &singer.played_runs[0];
        let inner = fade_frames()..run.sung.len().saturating_sub(fade_frames());
        for (sung, sample) in run.sung[inner.clone()].iter().zip(&played.played[inner]) {
            let frame = to_count(sung.round());
            let (Some(sounded), Some(at)) =
                (singer.sounded.get(&frame), singer.sounded_at.get(&frame))
            else {
                continue;
            };
            if sounded[0].abs() < 0.01 || (turned..turned + TURN_RAMP).contains(at) {
                continue;
            }
            let ratio = sample[0] / sounded[0];
            if *at < turned {
                assert!(
                    (ratio - 1.0).abs() < 1e-5,
                    "the song before the turn, at {at}, is kept at {ratio}"
                );
                before += 1;
            } else {
                assert!(
                    (ratio - TURNED).abs() < 1e-5,
                    "the song after the turn, at {at}, is kept at {ratio}"
                );
                after += 1;
            }
        }
        assert!(
            before > 10_000 && after > 10_000,
            "{before} frames before the turn, {after} after"
        );
    }

    #[test]
    fn keeps_beside_the_take_the_song_as_the_system_volume_turned_it() {
        let (singer, turned) = turned_beside(1_000.0);
        expect_turned_from(&singer, turned);
    }

    #[test]
    fn turns_the_kept_song_from_its_frame_when_the_word_comes_after_that_frame_played() {
        let (singer, turned) = turned_beside(-to_frames(round_trip() / 2));
        expect_turned_from(&singer, turned);
    }

    #[test]
    fn keeps_nothing_beside_a_take_whose_song_does_not_reach_the_microphone() {
        let (singer, _) = played_beside(false);
        assert!(singer.flushed, "the take has ended");
        assert!(!singer.runs.is_empty(), "the take was written");
        assert!(singer.played_runs.is_empty(), "no song is kept beside it");
    }

    #[test]
    fn keeps_the_level_of_a_voice_heard_in_one_channel() {
        expect_level(Channels::Mono, 0.0, "a mono input");
        expect_level(Channels::SilentSecond, 0.0, "a silent second channel");
        expect_level(Channels::SilentFirst, 0.0, "a silent first channel");
    }

    #[test]
    fn keeps_the_level_of_a_voice_copied_into_both_channels() {
        expect_level(Channels::Copied, 0.0, "a copied channel");
    }

    #[test]
    fn records_a_stereo_input_as_the_average_of_its_channels() {
        let second = Tone::steady(LOW_NOTE);
        let average = 20.0 * libm::log10(FRAC_1_SQRT_2);
        expect_level(Channels::Stereo(second), average, "two voices");
    }

    #[test]
    fn limits_a_take_sung_6_db_over_full_scale_without_clipping_it() {
        let mut singer = Singer::singing(Tone::steady(NOTE));
        singer.drive = to_sample(OVER_FULL_SCALE / AMPLITUDE);
        singer.pass(200);
        singer.end_take();
        assert_eq!(singer.runs.len(), 1, "the take goes on");
        let voice = singer.voice();
        let peak = voice
            .iter()
            .fold(0.0, |most: f64, sample| most.max(sample.abs()));
        let limit = f64::from(LIMIT);
        assert!(peak <= limit, "the take peaks at {peak}, over the limit");
        assert!(
            peak > limit - 0.01,
            "the take peaks at {peak}, under the limit"
        );
        let clamped = voice.iter().filter(|sample| sample.abs() >= 1.0).count();
        assert_eq!(clamped, 0, "{clamped} samples stand at the clamp");
    }

    #[test]
    fn keeps_every_frame_of_a_take_that_goes_on() {
        let mut singer = Singer::new();
        singer.pass(200);
        expect_whole_take(&mut singer);
        assert_eq!(singer.runs.len(), 1);
    }

    #[test]
    fn keeps_what_was_sung_before_the_song_is_held() {
        for held in [1, 20, 200] {
            let mut singer = Singer::new();
            singer.pass(200);
            singer.freeze(true);
            singer.pass(FADE_QUANTA + held);
            singer.freeze(false);
            singer.pass(200);
            expect_whole_take(&mut singer);
            expect_gone_on(&singer, "the release goes on where the take stopped");
        }
    }

    #[test]
    fn keeps_what_was_sung_before_a_seek() {
        for place in [0.0, 12_345.0, 240_000.0] {
            let mut singer = Singer::new();
            singer.pass(200);
            singer.seek(place);
            singer.pass(200);
            expect_whole_take(&mut singer);
            assert_eq!(singer.runs.len(), 2, "a seek begins a run");
            assert_eq!(singer.runs[1].from, place);
        }
    }

    #[test]
    fn keeps_what_was_sung_before_a_seek_under_a_press() {
        for held in [1, 20, 200] {
            let mut singer = Singer::new();
            singer.pass(200);
            singer.freeze(true);
            singer.pass(FADE_QUANTA + held);
            singer.seek(96_000.0);
            singer.pass(1);
            singer.freeze(false);
            singer.pass(200);
            expect_whole_take(&mut singer);
            assert_eq!(singer.runs.len(), 2, "the release begins a run");
        }
    }

    #[test]
    fn keeps_what_was_sung_where_a_release_goes_on_after_a_press() {
        for held in [1, 20, 200] {
            let mut singer = Singer::new();
            singer.pass(200);
            singer.freeze(true);
            singer.pass(FADE_QUANTA + held);
            singer.seek(singer.song);
            singer.freeze(false);
            singer.pass(200);
            expect_whole_take(&mut singer);
            assert_eq!(singer.runs.len(), 2, "the release begins a run");
        }
    }

    #[test]
    fn keeps_every_run_of_seeks_closer_than_the_round_trip() {
        let mut singer = Singer::new();
        singer.pass(200);
        for place in [100_000.0, 200_000.0, 300_000.0] {
            singer.seek(place);
            singer.pass(10);
        }
        singer.pass(200);
        expect_whole_take(&mut singer);
        assert_eq!(singer.runs.len(), 4);
    }

    #[test]
    fn keeps_the_end_of_a_take_when_the_song_is_moved_right_after_the_stop() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.stop();
        singer.flush();
        singer.pass(FADE_QUANTA + 1);
        let played = singer.played.len();
        singer.seek(0.0);
        singer.pass(40);
        singer.expect_all_in_place(0..played);
    }

    #[test]
    fn ends_a_take_where_the_cursor_stops_however_late_it_is_flushed() {
        for late in [1, 10, 100] {
            let mut singer = Singer::new();
            singer.pass(200);
            singer.stop();
            singer.pass(FADE_QUANTA + late);
            singer.flush();
            singer.pass(40);
            singer.expect_all_in_place(0..singer.played.len());
            let end = singer.runs.last().map(Run::end);
            assert_eq!(
                end,
                Some(singer.cursor),
                "the take ends where the cursor stops"
            );
        }
    }

    fn tapped_before_the_end(singer: &Singer) -> Option<f64> {
        let tap = singer.tapped?;
        let end = singer.runs.last()?.end();
        Some(end - (tap.start_frame + tap.offset))
    }

    #[test]
    fn loses_the_output_while_a_stop_is_fading() {
        ends_at_loss_during_fade(Singer::stop);
    }

    #[test]
    fn loses_the_output_while_a_remote_pause_is_fading() {
        ends_at_loss_during_fade(|singer| singer.remote(Remote::Pause));
    }

    fn ends_at_loss_during_fade(pause: fn(&mut Singer)) {
        let mut singer = Singer::new();
        singer.pass(200);
        pause(&mut singer);
        let heard = singer.at - to_frames(pending(-383.0));
        singer.lose_output(Some(heard));
        singer.expect_all_in_place(0..to_count(heard));
        assert_eq!(
            (singer.runs.last().map(Run::end), singer.cursor),
            (Some(heard), heard)
        );
    }

    #[test]
    fn keeps_the_last_heard_place_when_the_lost_output_gives_no_position() {
        let mut singer = Singer::new();
        singer.pass(200);
        let heard = singer.played.len() - pending(0.0);
        singer.lose_output(None);
        assert_eq!(
            (singer.runs.last().map(Run::end), singer.cursor),
            (Some(to_frames(heard)), to_frames(heard))
        );
        singer.expect_all_in_place(0..heard);
    }

    #[test]
    fn keeps_no_voice_when_the_output_was_lost_before_the_first_sound() {
        for (total, input) in [(ROUND_TRIP, INPUT_LATENCY), (1_440.0, 0.0)] {
            loses_before_the_first_sound(total, input);
        }
    }

    fn loses_before_the_first_sound(total: f64, input: f64) {
        for late in [0, 1] {
            let mut singer = Singer::with_latency(total, input);
            singer.keeps_played = true;
            singer.pass(4);
            let start = singer.at;
            singer.record();
            singer.play();
            let pending = total - input;
            singer.pass(to_count(pending) / QUANTUM);
            let heard = singer.at - pending;
            assert!(heard < start);
            singer.pass(late);
            singer.lose_output(Some(heard));
            assert!(singer.flushed);
            assert!(singer.played_runs.is_empty());
            assert_eq!(
                (singer.runs.last().map(Run::end), singer.cursor),
                (None, 0.0)
            );
        }
    }

    #[test]
    fn keeps_the_last_note_even_when_less_than_one_quantum_is_left() {
        for input in [0.0, 1.0, 96.0, 127.0, 128.0, 129.0] {
            ends_with_the_last_note(ROUND_TRIP, input, Some(input));
            ends_with_the_last_note(ROUND_TRIP, input, None);
        }
        for total in [1_440.0, 2_880.0] {
            ends_with_the_last_note(total, 0.0, Some(0.0));
            ends_with_the_last_note(total, 0.0, None);
        }
        ends_with_the_last_note(ROUND_TRIP, INPUT_LATENCY, Some(-1.0));
    }

    fn ends_with_the_last_note(total: f64, input: f64, left: Option<f64>) {
        let mut singer = Singer::with_latency(total, input);
        singer.lay_lead();
        singer.keeps_played = true;
        singer.record();
        singer.play();
        singer.pass(200);
        let heard = singer.at - total + left.unwrap_or(input);
        singer.lose_output(left.map(|_| heard));
        let end = to_count(heard);
        singer.expect_all_in_place(0..end);
        assert_eq!(singer.cursor, heard);
        assert_eq!(singer.runs.len(), 1);
        assert_eq!(singer.runs[0].sung.len(), end);
        assert_eq!(singer.played_runs.len(), 1);
        let kept = &singer.played_runs[0].played;
        assert_eq!(kept.len(), end);
        let fade = fade_frames();
        assert!(
            kept[end - fade..]
                .iter()
                .any(|pair| pair.iter().all(|sample| sample.abs() > 0.01))
        );
        for (at, frame) in (end - fade..end).enumerate() {
            let gain = to_sample(falling(at, fade));
            assert_eq!(kept[frame], singer.sounded[&frame].map(|s| s * gain));
        }
    }

    #[test]
    fn ends_the_take_at_the_last_heard_frame_across_a_tempo_change_and_a_loop() {
        for (tempo, looped) in [(None, false), (Some(0.75), false), (Some(1.5), true)] {
            let mut singer = Singer::resting();
            singer.keeps_played = true;
            let span = Loop {
                from: 0.0,
                to: 16_000.0,
            };
            if looped {
                let command = singer.next_command();
                let range = PlayRange::new(span, true, None);
                singer.order(Transport::SetRange { command, range });
            }
            singer.record();
            singer.play();
            singer.pass(80);
            if let Some(rate) = tempo {
                singer.order(Transport::Set(Setting::Tempo(rate)));
            }
            singer.pass(120);
            let heard = singer.played.len() - pending(-383.0);
            singer.lose_output(Some(to_frames(heard) + 0.25));
            singer.expect_all_in_place(0..heard);
            assert_eq!(singer.runs.len(), 1);
            assert_eq!(singer.runs[0].sung.len(), heard);
            assert_eq!(singer.played_runs[0].played.len(), heard);
            if looped {
                assert!(singer.cursor < span.to);
            } else if tempo.is_some() {
                assert!(singer.cursor < to_frames(heard));
            } else {
                assert_eq!(to_count(singer.cursor), heard);
            }
        }
    }

    #[test]
    fn tells_where_the_singer_tapped_the_stop_one_output_latency_before_the_end() {
        let stops: [fn(&mut Singer); 3] = [
            Singer::stop,
            |singer| singer.remote(Remote::Pause),
            |singer| singer.remote(Remote::Toggle),
        ];
        for stop in stops {
            let mut singer = Singer::new();
            singer.pass(200);
            stop(&mut singer);
            singer.pass(FADE_QUANTA + 1);
            singer.flush();
            singer.pass(40);
            let before = tapped_before_the_end(&singer).expect("the stop is tapped");
            let heard_on = ROUND_TRIP - INPUT_LATENCY + to_frames(fade_frames());
            assert!(
                (before - heard_on).abs() <= to_frames(QUANTUM),
                "tapped {before} frames before the end, heard on for {heard_on}"
            );
        }
    }

    #[test]
    fn tells_no_tap_for_a_take_ended_without_a_stop() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.seek(300_000.0);
        singer.pass(FADE_QUANTA + 1);
        singer.flush();
        singer.pass(40);
        assert!(singer.flushed, "the take has ended");
        assert_eq!(singer.tapped, None);
        let mut going = Singer::new();
        going.pass(200);
        going.flush();
        going.pass(40);
        assert!(going.flushed, "the take has ended");
        assert_eq!(going.tapped, None);
    }

    #[test]
    fn ends_a_take_flushed_while_the_song_goes_on_where_the_cursor_is() {
        let mut singer = Singer::new();
        singer.pass(200);
        let heard = to_frames(singer.played.len() - pending(0.0));
        singer.flush();
        singer.pass(40);
        assert!(singer.flushed, "the take has ended");
        let end = singer.runs.last().map_or(0.0, Run::end);
        let drained = heard..heard + to_frames(QUANTUM);
        assert!(
            drained.contains(&end),
            "the take ends at {end}, the cursor stood at {heard}"
        );
    }

    #[test]
    fn begins_a_take_anew_after_one_that_ended_within_a_round_trip_of_a_seek() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.seek(300_000.0);
        singer.pass(FADE_QUANTA + 1);
        singer.end_take();
        singer.seek(48_000.0);
        singer.pass(1);
        let first = singer.played.len();
        singer.record();
        singer.play();
        singer.pass(200);
        expect_take_from(&mut singer, first);
        assert_eq!(singer.runs.len(), 1);
    }

    #[test]
    fn begins_a_take_anew_while_the_song_goes_on() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.flush();
        singer.pass(40);
        let first = singer.played.len() - pending(0.0);
        singer.record();
        singer.pass(200);
        expect_take_from(&mut singer, first);
        assert_eq!(singer.runs.len(), 1);
    }

    #[test]
    fn begins_a_take_under_a_press_where_the_song_goes_on() {
        for held in [0, 1, 2, 3, 7, 12, 42] {
            let mut singer = Singer::new();
            singer.pass(200);
            singer.flush();
            singer.pass(40);
            singer.freeze(true);
            singer.pass(held);
            let fading = FADE_QUANTA.saturating_sub(held) * QUANTUM;
            let first = singer.played.len() + fading;
            singer.record();
            singer.pass(30);
            singer.freeze(false);
            singer.pass(200);
            expect_take_from(&mut singer, first);
            assert_eq!(singer.runs.len(), 1);
        }
    }

    #[test]
    fn begins_a_take_where_the_song_goes_on_after_an_output_that_was_lost() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.flush();
        singer.pass(40);
        singer.player.lose_output();
        let first = singer.played.len();
        singer.record();
        singer.player.take_output(0.0);
        singer.pass(200);
        expect_take_from(&mut singer, first);
        assert_eq!(singer.runs.len(), 1);
    }

    #[test]
    fn forgets_the_place_a_take_was_moved_to_under_a_press_it_ended_under() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.freeze(true);
        singer.pass(FADE_QUANTA + 1);
        singer.seek(300_000.0);
        singer.flush();
        singer.pass(40);
        singer.freeze(false);
        singer.pass(100);
        let first = singer.played.len() - pending(0.0);
        singer.record();
        singer.pass(100);
        singer.freeze(true);
        singer.pass(50);
        singer.freeze(false);
        singer.pass(100);
        expect_take_from(&mut singer, first);
        expect_gone_on(&singer, "the release goes on where the take stopped");
    }

    #[test]
    fn keeps_a_take_in_place_over_an_output_that_was_lost() {
        for later in [0.0, 1_000.0, -1_000.0] {
            let mut singer = Singer::new();
            singer.pass(200);
            singer.player.lose_output();
            singer.pass(60);
            singer.player.take_output(later);
            singer.pass(200);
            singer.end_take();
            singer.expect_all_in_place(0..singer.played.len());
            expect_gone_on(&singer, "the output goes on where the take stopped");
        }
    }

    #[test]
    fn keeps_a_take_in_place_over_a_pause_and_a_play_of_the_system() {
        let orders = [
            (Remote::Pause, Remote::Play),
            (Remote::Toggle, Remote::Toggle),
        ];
        for (pause, play) in orders {
            for paused in [1, 20, 200] {
                let mut singer = Singer::new();
                singer.pass(200);
                singer.remote(pause);
                singer.pass(FADE_QUANTA + paused);
                let stopped = singer.played.len();
                singer.remote(play);
                singer.pass(200);
                singer.end_take();
                let end = singer.played.len();
                singer.expect_in_place(&[0..stopped, stopped..end]);
                assert_eq!(singer.runs.len(), 2, "the Play begins a run");
            }
        }
    }

    fn close_and_play(order: Remote) -> (Singer, usize) {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.remote(Remote::Pause);
        singer.flush();
        singer.pass(10);
        let stopped = singer.played.len();
        singer.remote(order);
        singer.pass(10);
        assert!(!singer.flushed, "the take still closes");
        assert_eq!(singer.played.len(), stopped, "the song waits for the take");
        (singer, stopped)
    }

    #[test]
    fn plays_for_the_system_once_the_take_that_closes_is_flushed() {
        for order in [Remote::Play, Remote::Toggle] {
            let (mut singer, stopped) = close_and_play(order);
            singer.pass(40);
            singer.expect_all_in_place(0..stopped);
            assert!(singer.played.len() > stopped, "the song plays");
        }
    }

    #[test]
    fn plays_for_the_system_as_soon_as_the_take_is_closed_early() {
        let (mut singer, _) = close_and_play(Remote::Play);
        singer.player.close_recording();
        assert!(singer.player.playing());
    }

    #[test]
    fn plays_nothing_when_the_waiting_play_of_the_system_is_taken_back() {
        let backs: [fn(&mut Singer); 3] = [
            |singer| singer.remote(Remote::Pause),
            |singer| singer.remote(Remote::Toggle),
            Singer::stop,
        ];
        for take_back in backs {
            let (mut singer, _) = close_and_play(Remote::Play);
            take_back(&mut singer);
            singer.pass(60);
            assert!(singer.flushed);
            assert!(!singer.player.playing());
        }
    }

    #[test]
    fn begins_a_pass_armed_at_rest_when_the_system_plays_the_song() {
        let mut singer = Singer::resting();
        let command = singer.next_command();
        let span = Loop {
            from: 0.0,
            to: 48_000.0,
        };
        let range = PlayRange::new(span, true, None);
        singer.order(Transport::SetRange { command, range });
        singer.arm(true);
        singer.remote(Remote::Play);
        singer.pass(500);
        assert_eq!(singer.passes_begun, 1);
        assert_eq!(singer.passes_ended, [true], "the pass ends whole");
    }

    #[test]
    fn crosses_into_a_louder_voice_where_a_held_run_goes_on_and_nowhere_else() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.freeze(true);
        singer.pass(100);
        singer.lift = LOUDER;
        singer.freeze(false);
        singer.pass(200);
        singer.seek(96_000.0);
        singer.pass(100);
        singer.end_take();
        let step = to_song(LOUDER);
        let fade = fade_frames();
        assert_eq!(
            singer.runs.len(),
            3,
            "the release and the seek begin a run each"
        );
        assert!(singer.runs[0].goes_on_into(&singer.runs[1]));
        let lifts = |run: &Run| -> Vec<f64> {
            run.sung
                .iter()
                .zip(run.places())
                .map(|(sung, place)| sung - place)
                .take(run.sung.len() - fade)
                .collect()
        };
        let before = lifts(&singer.runs[0]);
        let after = lifts(&singer.runs[1]);
        assert!(before.iter().skip(fade).all(|lift| lift.abs() < 1.0));
        assert!(
            after
                .iter()
                .skip(fade)
                .all(|lift| (lift - step).abs() < 1.0)
        );
        let sought = &singer.runs[2];
        let unfaded = sought.sung[fade] - sought.from - to_frames(fade);
        assert!((unfaded - step).abs() < 1.0);
    }

    #[test]
    fn joins_a_held_note_where_the_release_goes_on_without_a_step() {
        for sought in [true, false] {
            let singer = press_and_go_on(NOTE, false, sought);
            expect_smooth_join(&singer, &Tone::steady(NOTE));
        }
    }

    #[test]
    fn joins_a_note_that_goes_on_turned_by_half_a_period_without_a_dip() {
        for sought in [true, false] {
            let singer = press_and_go_on(NOTE, true, sought);
            expect_smooth_join(&singer, &Tone::steady(NOTE));
        }
    }

    #[test]
    fn joins_a_low_note_that_goes_on_turned_by_half_a_period_without_a_dip() {
        for sought in [true, false] {
            let singer = press_and_go_on(LOW_NOTE, true, sought);
            expect_smooth_join(&singer, &Tone::steady(LOW_NOTE));
        }
    }

    #[test]
    fn joins_ten_presses_in_a_row_where_each_stopped_without_moving_the_voice() {
        for hertz in [NOTE, LOW_NOTE] {
            let tone = Tone::steady(hertz);
            let mut singer = Singer::singing(tone);
            singer.pass(200);
            let presses = [0.13, 0.3, 0.21, 0.37, 0.17, 0.26, 0.11, 0.33, 0.19, 0.29];
            for seconds in presses {
                singer.freeze(true);
                singer.pass(quanta_of(seconds));
                singer.freeze(false);
                singer.pass(150);
            }
            singer.end_take();
            assert_eq!(
                singer.runs.len(),
                presses.len() + 1,
                "each release begins a run"
            );
            let mut join = 0;
            for pair in singer.runs.windows(2) {
                assert!(
                    pair[0].goes_on_into(&pair[1]),
                    "a release goes on where its press stopped"
                );
                join += pair[0].sung.len();
                expect_smooth_join_at(&singer, &tone, join);
            }
            let mut still = Singer::singing(tone);
            still.pass(200 + 150 * presses.len());
            still.end_take();
            let moved = ending(&singer) - ending(&still);
            let half = to_frames(tone.period()) / 2.0;
            assert!(
                moved.abs() <= half + 1.0,
                "the voice moved {moved} frames from where it was sung, past half a period"
            );
        }
    }

    const LANDING_RUN: f64 = 1.0;

    fn land(singer: &mut Singer) -> f64 {
        singer.pass(200);
        singer.freeze(true);
        singer.pass(quanta_of(PRESS_SECONDS));
        singer.seek(LANDING);
        singer.freeze(false);
        singer.pass(80);
        assert_eq!(singer.runs.len(), 2, "the drag back begins a run");
        LANDING_RUN
    }

    fn move_run(singer: &mut Singer, run: f64, shift: f64) {
        singer
            .player
            .apply(singer.at, Command::MoveRun { run, shift });
    }

    fn press_in_place(singer: &mut Singer, seconds: f64) {
        singer.freeze(true);
        singer.pass(quanta_of(seconds));
        singer.freeze(false);
        singer.pass(150);
    }

    fn lies_after_landing(tone: Tone, shift: f64, late: usize) -> f64 {
        let mut singer = Singer::singing(tone);
        let root = land(&mut singer);
        for seconds in &PRESSES[..late] {
            press_in_place(&mut singer, *seconds);
        }
        move_run(&mut singer, root, shift);
        for seconds in &PRESSES[late..] {
            press_in_place(&mut singer, *seconds);
        }
        singer.end_take();
        assert_eq!(
            singer.runs.len(),
            PRESSES.len() + 2,
            "each release begins a run"
        );
        for pair in singer.runs[1..].windows(2) {
            assert!(
                pair[0].goes_on_into(&pair[1]),
                "a release goes on where its press stopped"
            );
        }
        let mut still = Singer::singing(tone);
        let still_root = land(&mut still);
        move_run(&mut still, still_root, shift);
        still.pass(150 * PRESSES.len());
        still.end_take();
        ending(&singer) - ending(&still) + shift
    }

    #[test]
    fn keeps_the_voice_within_half_a_period_after_releases_that_follow_a_moved_landing() {
        for hertz in [NOTE, LOW_NOTE] {
            let tone = Tone::steady(hertz);
            let half = to_frames(tone.period()) / 2.0;
            for share in [-0.45, 0.45] {
                let shift = (share * to_frames(tone.period())).round();
                let lies = lies_after_landing(tone, shift, 0);
                assert!(
                    lies.abs() <= half + 1.0,
                    "at {hertz} Hz moved by {shift}, the voice lies {lies} frames from where it was sung, past half a period"
                );
            }
        }
    }

    #[test]
    fn brings_the_voice_back_within_half_a_period_at_the_release_after_a_late_shift() {
        for hertz in [NOTE, LOW_NOTE] {
            let tone = Tone::steady(hertz);
            let half = to_frames(tone.period()) / 2.0;
            for share in [-0.45, 0.45] {
                let shift = (share * to_frames(tone.period())).round();
                let lies = lies_after_landing(tone, shift, 1);
                assert!(
                    lies.abs() <= half + 1.0,
                    "at {hertz} Hz moved by {shift} after a release, the voice lies {lies} frames from where it was sung"
                );
            }
        }
    }

    #[test]
    fn ignores_a_shift_for_a_run_that_no_longer_begins_the_take_s_chain() {
        let tone = Tone::steady(NOTE);
        let mut singer = Singer::singing(tone);
        let mut moved = Singer::singing(tone);
        let root = land(&mut moved);
        land(&mut singer);
        for run in [&mut singer, &mut moved] {
            run.freeze(true);
            run.pass(quanta_of(PRESS_SECONDS));
            run.seek(LANDING);
            run.freeze(false);
            run.pass(80);
            assert_eq!(
                run.runs[2].from, run.runs[1].from,
                "the second drag back lands where the first did"
            );
        }
        let shift = (0.9 * to_frames(tone.period())).round();
        move_run(&mut moved, root, shift);
        for run in [&mut singer, &mut moved] {
            for seconds in PRESSES {
                press_in_place(run, seconds);
            }
            run.end_take();
        }
        assert!(
            (ending(&singer) - ending(&moved)).abs() < 0.5,
            "a shift of a run the writer has left moves nothing"
        );
    }

    #[test]
    fn fades_a_take_out_and_in_around_a_seek_under_a_press() {
        let mut singer = Singer::singing(Tone::steady(NOTE));
        singer.pass(200);
        singer.freeze(true);
        singer.pass(quanta_of(PRESS_SECONDS));
        singer.seek(96_000.0);
        singer.freeze(false);
        singer.pass(200);
        singer.end_take();
        expect_faded_around_a_seek(&singer);
    }

    #[test]
    fn fades_a_take_out_and_in_around_a_seek_while_the_song_rolls() {
        let mut singer = Singer::singing(Tone::steady(NOTE));
        singer.pass(200);
        singer.seek(96_000.0);
        singer.pass(200);
        singer.end_take();
        expect_faded_around_a_seek(&singer);
    }

    #[test]
    fn joins_two_takes_that_abut_without_a_step() {
        let tone = Tone::steady(NOTE);
        let fade = fade_frames();
        let mut singer = Singer::singing(tone);
        singer.pass(200);
        singer.end_take();
        let first = mem::take(&mut singer.runs);
        let end = first.last().map_or(0.0, Run::end);
        singer.seek(end);
        singer.pass(1);
        singer.record();
        singer.play();
        singer.pass(200);
        singer.end_take();
        assert_eq!(singer.runs[0].from, end, "the takes abut");
        let mut voice: Vec<f64> = first.iter().flat_map(Run::voice).collect();
        let join = voice.len();
        voice.extend(singer.voice());
        let step = steepest_step(&voice[around(join)]);
        assert!(step <= 1.1 * tone.step(), "the takes step by {step}");
        let period = tone.period();
        let before = deepest_dip(&voice, join - AROUND..join - fade - period, period);
        let after = deepest_dip(&voice, join + fade..join + AROUND, period);
        assert!(
            before > -1.0 && after > -1.0,
            "the takes dip by {before} and {after} dB past their fades"
        );
        let edge = voice[join - 1].abs().max(voice[join].abs());
        assert!(edge < 1e-3, "the takes meet at {edge}");
    }
}
