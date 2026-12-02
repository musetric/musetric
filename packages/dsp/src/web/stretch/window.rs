use wasm_bindgen::prelude::wasm_bindgen;

use crate::{
    page_window::{Aim, Placement, TakePages, Window, resident_stem_pages, resident_take_pages},
    player::Loop,
    render::StemLayout,
};

#[expect(
    clippy::cast_possible_truncation,
    reason = "a frame of a layout from JavaScript is a whole number far below i64::MAX"
)]
const fn to_frame(value: f64) -> i64 {
    value as i64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a count of pages from JavaScript is a small whole number"
)]
const fn to_count(value: f64) -> usize {
    value as usize
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a page index is far below u32::MAX"
)]
const fn to_index(value: usize) -> u32 {
    value as u32
}

fn window(words: &[f64]) -> Option<Window> {
    let &[frame, set, from, to] = words else {
        return None;
    };
    let loop_span = match set {
        0.0 => None,
        1.0 => Some(Loop { from, to }),
        _ => return None,
    };
    Some(Window { frame, loop_span })
}

fn layout(words: &[f64]) -> Option<StemLayout> {
    let (&frame_count, starts) = words.split_first()?;
    Some(StemLayout {
        frame_count: to_frame(frame_count),
        page_starts: starts.iter().map(|start| to_frame(*start)).collect(),
    })
}

struct Planned {
    aim: Aim,
    layout: StemLayout,
    place: Placement,
}

fn plan(aim: &[f64], track: &[f64]) -> Option<Planned> {
    if !aim.iter().chain(track).all(|word| word.is_finite()) {
        return None;
    }
    let (&[sample_rate], targets) = aim.split_first_chunk::<1>()?;
    let (target, played) = targets.split_at_checked(4)?;
    let (&[take, song_start, tempo], layout_words) = track.split_first_chunk::<3>()?;
    let place = match take {
        0.0 => Placement::STEM,
        1.0 => Placement::take(song_start, tempo, *layout_words.first()?, sample_rate),
        _ => return None,
    };
    Some(Planned {
        aim: Aim::new(window(target)?, window(played)?, sample_rate),
        layout: layout(layout_words)?,
        place,
    })
}

fn indexes(pages: Vec<usize>) -> Vec<u32> {
    pages.into_iter().map(to_index).collect()
}

#[wasm_bindgen(js_name = pageWindowWanted)]
#[must_use]
pub fn page_window_wanted(aim: &[f64], track: &[f64]) -> Option<Vec<u32>> {
    plan(aim, track).map(|planned| indexes(planned.aim.wanted(&planned.layout, &planned.place)))
}

#[wasm_bindgen(js_name = pageWindowOrder)]
#[must_use]
pub fn page_window_order(aim: &[f64], track: &[f64], pages: &[u32]) -> Option<Vec<u32>> {
    let planned = plan(aim, track)?;
    let found: Vec<usize> = pages.iter().map(|page| *page as usize).collect();
    if found
        .iter()
        .any(|page| *page >= planned.layout.page_starts.len())
    {
        return None;
    }
    Some(indexes(planned.aim.order(
        &planned.layout,
        &planned.place,
        found,
    )))
}

#[wasm_bindgen(js_name = pageWindowKept)]
#[must_use]
pub fn page_window_kept(aim: &[f64], track: &[f64]) -> Option<Vec<u32>> {
    plan(aim, track).map(|planned| indexes(planned.aim.kept(&planned.layout, &planned.place)))
}

#[wasm_bindgen(js_name = residentStemPages)]
#[must_use]
pub fn resident_stem_pages_of(sample_rate: f64, layout_words: &[f64]) -> Option<usize> {
    layout(layout_words).map(|laid| resident_stem_pages(&laid, sample_rate))
}

#[wasm_bindgen(js_name = residentTakePages)]
#[must_use]
pub fn resident_take_pages_of(sample_rate: f64, page_frames: f64, takes: &[f64]) -> Option<usize> {
    let (pairs, rest) = takes.as_chunks::<2>();
    if !rest.is_empty() {
        return None;
    }
    let found: Vec<TakePages> = pairs
        .iter()
        .map(|&[count, tempo]| TakePages {
            count: to_count(count),
            tempo,
        })
        .collect();
    Some(resident_take_pages(&found, page_frames, sample_rate))
}
