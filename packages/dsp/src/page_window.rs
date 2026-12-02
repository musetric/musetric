use crate::{page_mix::CROSSFADE_FRAMES, player::Loop, render::StemLayout};

const BEHIND_SECONDS: f64 = 4.0;
const AHEAD_SECONDS: f64 = 8.0;
const KEEP_SECONDS: f64 = 4.0;
const LOOP_PIN_SECONDS: f64 = 4.0;
const TAKE_LEAD_SECONDS: f64 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Span {
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Window {
    pub frame: f64,
    pub loop_span: Option<Loop>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub song_start: f64,
    pub tempo: f64,
    pub heard: Span,
}

impl Placement {
    pub const STEM: Self = Self {
        song_start: 0.0,
        tempo: 1.0,
        heard: Span {
            from: f64::NEG_INFINITY,
            to: f64::INFINITY,
        },
    };

    #[must_use]
    pub fn take(song_start: f64, tempo: f64, frame_count: f64, sample_rate: f64) -> Self {
        Self {
            song_start,
            tempo,
            heard: Span {
                from: song_start - TAKE_LEAD_SECONDS * sample_rate,
                to: song_start + frame_count * tempo,
            },
        }
    }

    fn track_frame(&self, song_frame: f64) -> f64 {
        (song_frame - self.song_start) / self.tempo
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of a track and a count of pages are far below the f64 mantissa"
)]
const fn to_f64(value: i64) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a count of pages is far below the f64 mantissa"
)]
const fn count_to_f64(value: usize) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a count of pages is whole and positive"
)]
const fn to_count(value: f64) -> usize {
    value as usize
}

fn page_start(layout: &StemLayout, index: usize) -> f64 {
    to_f64(layout.page_starts[index])
}

fn page_end(layout: &StemLayout, index: usize) -> f64 {
    to_f64(
        layout
            .page_starts
            .get(index + 1)
            .copied()
            .unwrap_or(layout.frame_count),
    )
}

fn ahead(frame: f64, frame_count: f64, loop_span: Option<Loop>, spans: &mut Vec<Span>) {
    let to = frame + frame_count;
    match loop_span {
        Some(span) if frame < span.to && to > span.to => {
            spans.push(Span {
                from: frame,
                to: span.to,
            });
            spans.push(Span {
                from: span.from,
                to: span.from + (to - span.to),
            });
        }
        _ => spans.push(Span { from: frame, to }),
    }
}

fn pages_of(layout: &StemLayout, place: &Placement, spans: &[Span]) -> Vec<usize> {
    let mut found = vec![false; layout.page_starts.len()];
    for span in spans {
        let from = place
            .track_frame(span.from.max(place.heard.from))
            .floor()
            .max(0.0);
        let to = place
            .track_frame(span.to.min(place.heard.to))
            .ceil()
            .min(to_f64(layout.frame_count));
        for (index, slot) in found.iter_mut().enumerate() {
            if page_start(layout, index) < to && page_end(layout, index) > from {
                *slot = true;
            }
        }
    }
    found
        .iter()
        .enumerate()
        .filter_map(|(index, slot)| slot.then_some(index))
        .collect()
}

fn play_distance(layout: &StemLayout, place: &Placement, index: usize, target: &Window) -> f64 {
    let frame = place.track_frame(target.frame);
    let start = page_start(layout, index);
    let end = page_end(layout, index);
    let near = (start - frame).max(frame + 1.0 - end).max(0.0);
    let Some(span) = target.loop_span else {
        return near;
    };
    let from = place.track_frame(span.from);
    let to = place.track_frame(span.to);
    if frame >= to || end <= from {
        return near;
    }
    near.min(to - frame + (start - from).max(0.0))
}

pub struct Aim {
    target: Window,
    want: Vec<Span>,
    keep: Vec<Span>,
}

impl Aim {
    #[must_use]
    pub fn new(target: Window, played: Window, sample_rate: f64) -> Self {
        let frame = target.frame;
        let mut want = vec![Span {
            from: frame - BEHIND_SECONDS * sample_rate,
            to: frame,
        }];
        ahead(
            frame,
            AHEAD_SECONDS * sample_rate,
            target.loop_span,
            &mut want,
        );
        if let Some(span) = target.loop_span {
            want.push(Span {
                from: span.from - to_f64(CROSSFADE_FRAMES),
                to: span.to.min(span.from + LOOP_PIN_SECONDS * sample_rate),
            });
        }
        let mut keep = want.clone();
        keep.push(Span {
            from: frame - (BEHIND_SECONDS + KEEP_SECONDS) * sample_rate,
            to: frame + (AHEAD_SECONDS + KEEP_SECONDS) * sample_rate,
        });
        ahead(
            played.frame,
            AHEAD_SECONDS * sample_rate,
            played.loop_span,
            &mut keep,
        );
        Self { target, want, keep }
    }

    #[must_use]
    pub fn order(
        &self,
        layout: &StemLayout,
        place: &Placement,
        mut pages: Vec<usize>,
    ) -> Vec<usize> {
        pages.sort_by(|left, right| {
            play_distance(layout, place, *left, &self.target)
                .total_cmp(&play_distance(layout, place, *right, &self.target))
                .then(left.cmp(right))
        });
        pages
    }

    #[must_use]
    pub fn wanted(&self, layout: &StemLayout, place: &Placement) -> Vec<usize> {
        self.order(layout, place, pages_of(layout, place, &self.want))
    }

    #[must_use]
    pub fn kept(&self, layout: &StemLayout, place: &Placement) -> Vec<usize> {
        pages_of(layout, place, &self.keep)
    }
}

fn span_pages(layout: &StemLayout, frame_count: f64) -> f64 {
    let shortest = (0..layout.page_starts.len().saturating_sub(1))
        .map(|index| page_end(layout, index) - page_start(layout, index))
        .reduce(f64::min);
    shortest.map_or(count_to_f64(layout.page_starts.len()), |found| {
        (frame_count / found).ceil() + 1.0
    })
}

#[must_use]
pub fn resident_stem_pages(layout: &StemLayout, sample_rate: f64) -> usize {
    let window = (BEHIND_SECONDS + AHEAD_SECONDS + 2.0 * KEEP_SECONDS) * sample_rate;
    let pages = span_pages(layout, window) + span_pages(layout, AHEAD_SECONDS * sample_rate);
    to_count(count_to_f64(layout.page_starts.len()).min(pages))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TakePages {
    pub count: usize,
    pub tempo: f64,
}

#[must_use]
pub fn resident_take_pages(takes: &[TakePages], page_frames: f64, sample_rate: f64) -> usize {
    let Some(slowest) = takes.iter().map(|take| take.tempo).reduce(f64::min) else {
        return 0;
    };
    let pages: usize = takes.iter().map(|take| take.count).sum();
    let window = (BEHIND_SECONDS + 2.0 * AHEAD_SECONDS + 2.0 * KEEP_SECONDS + LOOP_PIN_SECONDS)
        * sample_rate
        + TAKE_LEAD_SECONDS * sample_rate;
    let held = (window / (slowest * page_frames)).ceil() + count_to_f64(2 * takes.len());
    to_count(count_to_f64(pages).min(held))
}
