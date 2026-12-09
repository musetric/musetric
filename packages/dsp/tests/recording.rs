#[cfg(test)]
mod tests {
    use std::{collections::VecDeque, ops::Range};

    use musetric_dsp::{
        player::{
            Command, Event, Input, Latency, Loop, PlayRange, Player, Remote, Roll, Shape, Transport,
        },
        render::QUANTUM,
    };

    const RATE: u32 = 48_000;
    const SONG_FRAMES: f64 = 480_000.0;
    const INPUT_LATENCY: f64 = 1_900.0;
    const ROUND_TRIP: f64 = 4_800.0;
    const SCALE: f32 = 1_048_576.0;
    const FADE_QUANTA: usize = 2;
    const SILENT: f32 = -0.5;
    const LOUDER: f32 = 0.25;

    struct Run {
        from: f64,
        sung: Vec<f64>,
    }

    impl Run {
        fn places(&self) -> impl Iterator<Item = f64> {
            (0..self.sung.len()).map(|index| self.from + to_frames(index))
        }

        fn ends_exactly(&self) -> bool {
            let last = self.from + to_frames(self.sung.len()) - 1.0;
            self.sung
                .last()
                .is_some_and(|sung| (sung - last).abs() < 0.1)
        }
    }

    struct Singer {
        player: Player,
        at: f64,
        song: f64,
        revision: f64,
        commands: f64,
        heard: VecDeque<Option<f64>>,
        played: Vec<f64>,
        runs: Vec<Run>,
        flushed: bool,
        lift: f32,
        passes_begun: usize,
        passes_ended: Vec<bool>,
        cursor: f64,
    }

    impl Singer {
        fn new() -> Self {
            let mut singer = Self::resting();
            singer.record();
            singer.play();
            singer
        }

        fn resting() -> Self {
            let mut player = Player::new(RATE);
            player.apply(
                0.0,
                Command::Mount {
                    frame_count: SONG_FRAMES,
                },
            );
            Self {
                player,
                at: 0.0,
                song: 0.0,
                revision: 0.0,
                commands: 0.0,
                heard: VecDeque::from(vec![None; round_trip()]),
                played: Vec::new(),
                runs: Vec::new(),
                flushed: false,
                lift: 0.0,
                passes_begun: 0,
                passes_ended: Vec::new(),
                cursor: 0.0,
            }
        }

        fn record(&mut self) {
            self.arm(false);
        }

        fn arm(&mut self, pass: bool) {
            self.runs.clear();
            self.flushed = false;
            self.order(Transport::StartRecording {
                take: 1.0,
                revision: self.revision,
                latency: latency(),
                frame: self.song,
                pass,
            });
        }

        fn play(&mut self) {
            let command = self.next_command();
            self.order(Transport::Play {
                pauses: 0.0,
                command,
                revision: self.revision,
                latency: latency(),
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

        fn sing(&self) -> Vec<f32> {
            self.heard
                .iter()
                .take(QUANTUM)
                .map(|heard| heard.map_or(SILENT, to_voice) + self.lift)
                .collect()
        }

        fn pass(&mut self, quanta: usize) {
            for _ in 0..quanta {
                let voice = self.sing();
                let begun = self
                    .player
                    .begin_quantum(self.at, QUANTUM, Some(Input::mono(&voice)));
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
                passes_begun,
                passes_ended,
                cursor,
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
                Event::RecordingFlushed { .. } => *flushed = true,
                Event::RecordingPassStarted => *passes_begun += 1,
                Event::RecordingPassEnded { complete } => passes_ended.push(complete),
                Event::Playhead(line) if line.shape == Shape::Held => *cursor = line.frame,
                _ => {}
            });
        }

        fn expect_all_in_place(&self, sung: Range<usize>) {
            self.expect_in_place(&[sung]);
        }

        fn expect_in_place(&self, sung: &[Range<usize>]) {
            assert!(self.flushed, "the take has ended");
            let places: Vec<f64> = self.runs.iter().flat_map(Run::places).collect();
            let heard = self.runs.iter().flat_map(|run| &run.sung);
            let misplaced = heard
                .zip(&places)
                .find(|(frame, place)| (*frame - *place).abs() > 1.0);
            assert_eq!(misplaced, None, "the frame that was sung and its place");
            assert!(
                self.runs.iter().all(Run::ends_exactly),
                "a run ends a frame off its place"
            );
            let played: Vec<f64> = sung
                .iter()
                .flat_map(|range| &self.played[range.clone()])
                .copied()
                .collect();
            assert_eq!(places.len(), played.len(), "the take has what was sung");
            assert_eq!(places, played, "each frame has its turn");
        }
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

    fn latency() -> Latency {
        Latency::new(ROUND_TRIP, INPUT_LATENCY).expect("the latency is whole")
    }

    fn pending(later: f64) -> usize {
        to_count(ROUND_TRIP - INPUT_LATENCY + later)
    }

    fn round_trip() -> usize {
        to_count(ROUND_TRIP)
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

    fn to_song(voice: f32) -> f64 {
        f64::from(voice * SCALE)
    }

    fn expect_whole_take(singer: &mut Singer) {
        expect_take_from(singer, 0);
    }

    fn expect_take_from(singer: &mut Singer, first: usize) {
        singer.stop();
        singer.flush();
        singer.pass(40);
        singer.expect_all_in_place(first..singer.played.len());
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
            assert_eq!(singer.runs.len(), 1, "a hold moves nothing");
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
            let end = singer
                .runs
                .last()
                .map(|run| run.from + to_frames(run.sung.len()));
            assert_eq!(
                end,
                Some(singer.cursor),
                "the take ends where the cursor stops"
            );
        }
    }

    #[test]
    fn ends_a_take_flushed_while_the_song_goes_on_where_the_cursor_is() {
        let mut singer = Singer::new();
        singer.pass(200);
        let heard = to_frames(singer.played.len() - pending(0.0));
        singer.flush();
        singer.pass(40);
        assert!(singer.flushed, "the take has ended");
        let end = singer
            .runs
            .last()
            .map_or(0.0, |run| run.from + to_frames(run.sung.len()));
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
        singer.stop();
        singer.flush();
        singer.pass(40);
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
        assert_eq!(singer.runs.len(), 1);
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
            singer.stop();
            singer.flush();
            singer.pass(40);
            singer.expect_all_in_place(0..singer.played.len());
            assert_eq!(singer.runs.len(), 1);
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
                singer.stop();
                singer.flush();
                singer.pass(40);
                let end = singer.played.len();
                singer.expect_in_place(&[0..stopped, stopped..end]);
                assert_eq!(singer.runs.len(), 2, "the Play begins a run");
            }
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
    fn fades_the_step_where_a_held_run_goes_on_and_nowhere_else() {
        let mut singer = Singer::new();
        singer.pass(200);
        singer.freeze(true);
        singer.pass(100);
        singer.lift = LOUDER;
        singer.freeze(false);
        singer.pass(200);
        singer.seek(96_000.0);
        singer.pass(100);
        singer.stop();
        singer.flush();
        singer.pass(40);
        let step = to_song(LOUDER);
        let held = &singer.runs[0];
        let lifts: Vec<f64> = held
            .sung
            .iter()
            .zip(held.places())
            .map(|(sung, place)| sung - place)
            .collect();
        let steepest = lifts
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .fold(0.0, f64::max);
        assert!(
            steepest < 0.02 * step,
            "the louder voice steps by {steepest}"
        );
        assert!(lifts.first().is_some_and(|lift| lift.abs() < 1.0));
        assert!(lifts.last().is_some_and(|lift| (lift - step).abs() < 1.0));
        let sought = &singer.runs[1];
        assert!((sought.sung[0] - sought.from - step).abs() < 1.0);
    }
}
