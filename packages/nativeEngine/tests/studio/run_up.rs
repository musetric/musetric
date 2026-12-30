use std::{
    io::Cursor,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::{
    BoxedError,
    flac::FlacWriter,
    flac_pages::FlacPages,
    join::FADE,
    player::{
        PlayerCommandKind, PlayerEventKind, PlayheadLine,
        words::{self, Place},
    },
    render::STEM_COUNT,
};
use musetric_native_engine::{
    loop_tries::{LoopTries, LoopTry},
    native::{Mount, StemLayout},
    pages::{Blob, Masters},
    remote::{Card, NowPlaying},
    take::TakeReport,
};

use crate::{
    covered::cover_until,
    fake::{CODE, OUTPUT_LAG, STAGE, Studio, frame_at, held, wait_for},
    loop_tries::{Shown, Told},
};

const RATE: f64 = 48_000.0;
const SONG_FRAMES: i64 = 96_000;
const START: f64 = -60_000.0;
const FROM: f64 = 24_000.0;
const TO: f64 = 60_000.0;
const AROUND_THE_TURN: f64 = 4_800.0;
const LONGEST_APART: f64 = 0.5;

#[derive(Default)]
struct SystemCard(Mutex<Option<(NowPlaying, Instant)>>);

impl SystemCard {
    fn seconds(&self) -> Option<f64> {
        let (now, told) = (*held(&self.0))?;
        let speed = if now.playing { now.speed } else { 0.0 };
        Some(now.seconds + told.elapsed().as_secs_f64() * speed)
    }
}

impl Card for SystemCard {
    fn show(&self, now: &NowPlaying) {
        *held(&self.0) = Some((*now, Instant::now()));
    }

    fn clear(&self) {
        *held(&self.0) = None;
    }
}

struct Count<const N: usize> {
    studio: Studio<N>,
    card: Arc<SystemCard>,
    told: Arc<Told>,
}

struct Song(Vec<u8>);

impl Song {
    fn sounding_from_its_first_frame() -> Self {
        let file = Cursor::new(Vec::new());
        let mut flac = FlacWriter::create(file, 48_000).expect("a song");
        for _ in 0..SONG_FRAMES {
            flac.push(0.25, 0.25);
        }
        Self(flac.finish().expect("the song ends").into_inner())
    }

    fn layout(&self) -> StemLayout {
        let read = FlacPages::read(&self.0).expect("the song is read");
        let pages = read.expect("the header is whole");
        let starts = pages.pages().iter().map(|page| page.first_frame as i64);
        StemLayout {
            frame_count: SONG_FRAMES,
            page_starts: starts.collect(),
        }
    }
}

impl Masters for Song {
    fn read(&self, _: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
        let end = to.map_or(Ok(self.0.len()), usize::try_from)?;
        Ok(self.0[usize::try_from(from)?..end.min(self.0.len())].to_vec())
    }
}

fn count_in<const N: usize>(tempo: f64) -> Count<N> {
    let card = Arc::new(SystemCard::default());
    let shown = Arc::clone(&card) as Arc<dyn Card>;
    let song = Song::sounding_from_its_first_frame();
    let silent = StemLayout {
        frame_count: 0,
        page_starts: Vec::new(),
    };
    let mut stems = vec![silent; STEM_COUNT];
    stems[0] = song.layout();
    let studio = Studio::<N>::open_with(Arc::new(song), Some(shown));
    let latency_frames = studio.listen().expect("the input opens").latency_frames;
    let mounted = studio.native.mount(Mount {
        project: 1,
        frame_count: SONG_FRAMES as f64,
        stems,
        takes: Vec::new(),
        resident_pages: STEM_COUNT * 4,
    });
    mounted.expect("the song is mounted");
    let send = |kind, fields: &[f64]| studio.send(kind, fields).expect("the word is taken");
    send(PlayerCommandKind::SetTempo, &[tempo]);
    let range = [1.0, 1.0, FROM, TO, 0.0, 0.0, 0.0];
    send(PlayerCommandKind::SetRange, &range);
    send(PlayerCommandKind::Seek, &[1.0, 1.0, START]);
    let told = Arc::new(Told::default());
    let page = Box::new(Shown(Arc::clone(&told)));
    let store = Arc::new(LoopTries::default()).record("first".to_owned(), page);
    let started = studio.sing(latency_frames, [START, 1.0], store);
    started.expect("the try starts");
    let played = studio.press_play(latency_frames, 0.0);
    played.expect("the song plays");
    Count { studio, card, told }
}

impl<const N: usize> Count<N> {
    fn lines(&self) -> Vec<PlayheadLine> {
        let events = self.studio.events(PlayerEventKind::Playhead);
        let lines = events
            .iter()
            .filter_map(|event| match words::place(event)? {
                Place::Heard(line) if line.rate > 0.0 => Some(line),
                _ => None,
            });
        lines.collect()
    }

    fn heard_from(&self) -> f64 {
        let clock = held(&self.studio.page.clock).expect("the speaker tells its place");
        frame_at(clock.nanos) - clock.frame
    }

    fn heard_at(&self, song_frame: f64) -> f64 {
        let line = wait_for("the rolling song", || self.lines().first().copied());
        self.heard_from() + line.output_frame + (song_frame - line.frame) / line.rate
    }

    fn song_seconds(&self) -> Option<f64> {
        let heard = (STAGE[N].written_frames() - OUTPUT_LAG) as f64 - self.heard_from();
        let mut lines = self.lines();
        lines.retain(|line| line.output_frame <= heard);
        Some(lines.last()?.heard_at(heard) / RATE)
    }

    fn turns(&self) -> usize {
        self.studio.events(PlayerEventKind::LoopTurned).len()
    }
}

fn ended_pass<const N: usize>(count: &Count<N>) -> Option<Vec<f64>> {
    let mut ends = count.studio.events(PlayerEventKind::RecordingPassEnded);
    ends.pop()
}

fn expect_a_whole_try<const N: usize>(count: &Count<N>, ended: &[f64]) {
    assert!(ended[1] > 0.0, "the pass is whole");
    let flushed = count.studio.send(PlayerCommandKind::FlushRecording, &[]);
    flushed.expect("the try ends");
    let (sung, report) = count.told.end();
    assert_eq!(report, TakeReport::default());
    let LoopTry {
        start_frame,
        samples,
    } = sung.expect("the try has a sound");
    assert_eq!((start_frame, samples.len()), (24_000, 36_000));
    let first = f64::from(samples[FADE]) / f64::from(CODE) - FADE as f64;
    let sung_late = first - count.heard_at(FROM);
    assert!(
        sung_late.abs() < 1.0,
        "it was sung {sung_late} frames after the loop's start"
    );
}

#[test]
fn takes_a_whole_try_counted_in_from_below_zero() {
    let count = count_in::<124>(1.0);
    let ended = wait_for("the end of the pass", || ended_pass(&count));
    expect_a_whole_try(&count, &ended);
    let played = STAGE[124].played_since(0);
    let sounding = played.iter().position(|sample| sample.abs() > 0.0);
    let sounded = sounding.expect("the song sounds") as f64;
    let heard_late = sounded + OUTPUT_LAG as f64 - count.heard_at(0.0);
    assert!(
        (0.0..=1.0).contains(&heard_late),
        "the song began {heard_late} frames after its first frame"
    );
    assert!(held(&count.studio.page.failures).is_empty());
}

#[test]
fn touches_no_count_and_no_try_under_a_cover() {
    let count = count_in::<185>(1.0);
    let ended = cover_until(&count.studio, || ended_pass(&count));
    expect_a_whole_try(&count, &ended);
}

fn expect_the_card_with_the_song<const N: usize>(tempo: f64) {
    let count = count_in::<N>(tempo);
    let begun = Instant::now();
    let seconds = Duration::from_secs_f64((TO - START) / RATE / tempo + 0.5);
    let mut looks = 0;
    while begun.elapsed() < seconds {
        thread::sleep(Duration::from_millis(5));
        let (Some(song), Some(shown)) = (count.song_seconds(), count.card.seconds()) else {
            continue;
        };
        let turned = FROM / RATE..(FROM + AROUND_THE_TURN) / RATE;
        if turned.contains(&song) || song > (TO - AROUND_THE_TURN) / RATE {
            continue;
        }
        let apart = shown - song.max(0.0);
        assert!(
            apart.abs() < LONGEST_APART,
            "the card stood {apart} s from the song at {song} s"
        );
        looks += 1;
    }
    assert!(looks > 50, "the card was looked at {looks} times");
    assert!(count.turns() > 0, "the loop turned");
}

#[test]
fn keeps_the_card_with_a_song_counted_in_from_below_zero() {
    expect_the_card_with_the_song::<125>(1.0);
}

#[test]
fn keeps_the_card_with_a_slower_song_counted_in_from_below_zero() {
    expect_the_card_with_the_song::<126>(0.75);
}
