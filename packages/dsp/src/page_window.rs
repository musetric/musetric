use std::ops::Range;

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
    pub end: f64,
}

impl Placement {
    pub const STEM: Self = Self {
        song_start: 0.0,
        tempo: 1.0,
        end: f64::INFINITY,
    };

    #[must_use]
    pub fn take(song_start: f64, tempo: f64, frame_count: f64) -> Self {
        Self {
            song_start,
            tempo,
            end: song_start + frame_count * tempo,
        }
    }

    fn track_frame(&self, song_frame: f64) -> f64 {
        (song_frame - self.song_start) / self.tempo
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of a track is far below the f64 mantissa"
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
pub(crate) const fn to_count(value: f64) -> usize {
    value as usize
}

fn behind(frame: f64, sample_rate: f64) -> Span {
    Span {
        from: frame - BEHIND_SECONDS * sample_rate,
        to: frame,
    }
}

fn ahead(frame: f64, frame_count: f64, loop_span: Option<Loop>) -> (Span, Option<Span>) {
    let to = frame + frame_count;
    match loop_span {
        Some(span) if frame < span.to && to > span.to => (
            Span {
                from: frame,
                to: span.to,
            },
            Some(Span {
                from: span.from,
                to: span.from + (to - span.to),
            }),
        ),
        _ => (Span { from: frame, to }, None),
    }
}

fn push_ahead(spans: &mut Vec<Span>, (first, wrapped): (Span, Option<Span>)) {
    spans.push(first);
    spans.extend(wrapped);
}

fn span_pages(layout: &StemLayout, place: &Placement, span: Span) -> Range<usize> {
    let from = place.track_frame(span.from).floor().max(0.0);
    let to = place
        .track_frame(span.to.min(place.end))
        .ceil()
        .min(to_f64(layout.frame_count));
    let starts = &layout.page_starts;
    let first = starts
        .partition_point(|start| to_f64(*start) <= from)
        .saturating_sub(1);
    let below = starts.partition_point(|start| to_f64(*start) < to);
    let last = if to_f64(layout.frame_count) > from {
        below
    } else {
        below.min(starts.len().saturating_sub(1))
    };
    first..last.max(first)
}

fn pages_of(layout: &StemLayout, place: &Placement, spans: &[Span]) -> Vec<usize> {
    let mut ranges: Vec<Range<usize>> = spans
        .iter()
        .map(|span| span_pages(layout, place, *span))
        .filter(|range| !range.is_empty())
        .collect();
    ranges.sort_by_key(|range| range.start);
    let mut pages: Vec<usize> = Vec::new();
    for page in ranges.into_iter().flatten() {
        if pages.last().is_none_or(|last| *last < page) {
            pages.push(page);
        }
    }
    pages
}

fn play_distance(layout: &StemLayout, place: &Placement, index: usize, target: &Window) -> f64 {
    let Some(start) = layout.page_starts.get(index).copied().map(to_f64) else {
        return f64::INFINITY;
    };
    let frame = place.track_frame(target.frame);
    let end = to_f64(layout.page_end(index));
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
        let mut want = vec![behind(frame, sample_rate)];
        push_ahead(
            &mut want,
            ahead(frame, AHEAD_SECONDS * sample_rate, target.loop_span),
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
        push_ahead(
            &mut keep,
            ahead(played.frame, AHEAD_SECONDS * sample_rate, played.loop_span),
        );
        Self { target, want, keep }
    }

    #[must_use]
    pub fn distance(&self, layout: &StemLayout, place: &Placement, index: usize) -> f64 {
        play_distance(layout, place, index, &self.target) * place.tempo
    }

    #[must_use]
    pub fn order(
        &self,
        layout: &StemLayout,
        place: &Placement,
        mut pages: Vec<usize>,
    ) -> Vec<usize> {
        pages.sort_by(|left, right| {
            self.distance(layout, place, *left)
                .total_cmp(&self.distance(layout, place, *right))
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

#[must_use]
pub fn playing_pages(
    frame: f64,
    sample_rate: f64,
    layout: &StemLayout,
    place: &Placement,
) -> Option<Range<usize>> {
    let span = Span {
        from: behind(frame, sample_rate).from,
        to: frame + AHEAD_SECONDS * sample_rate,
    };
    Some(span_pages(layout, place, span)).filter(|pages| !pages.is_empty())
}

fn span_page_count(layout: &StemLayout, frame_count: f64) -> f64 {
    let shortest = (0..layout.page_starts.len().saturating_sub(1))
        .map(|index| to_f64(layout.page_end(index) - layout.page_starts[index]))
        .reduce(f64::min);
    shortest.map_or(count_to_f64(layout.page_starts.len()), |found| {
        (frame_count / found).ceil() + 1.0
    })
}

#[must_use]
pub fn resident_stem_pages(layout: &StemLayout, sample_rate: f64) -> usize {
    let window = (BEHIND_SECONDS + AHEAD_SECONDS + 2.0 * KEEP_SECONDS) * sample_rate;
    let pages =
        span_page_count(layout, window) + span_page_count(layout, AHEAD_SECONDS * sample_rate);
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
