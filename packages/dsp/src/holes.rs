use std::ops::Range;

const HOLE_FRAMES: usize = 128;

pub(crate) fn holes(samples: &[f32], channels: usize) -> impl Iterator<Item = Range<usize>> {
    let mut end = 0;
    samples
        .chunk_by(|&left, &right| (left == 0.0) == (right == 0.0))
        .filter_map(move |run| {
            end += run.len();
            let hole = run[0] == 0.0 && run.len() >= HOLE_FRAMES * channels;
            hole.then_some(end - run.len()..end)
        })
}

pub(crate) fn hole_frames(samples: &[f32], channels: usize) -> usize {
    holes(samples, channels)
        .map(|hole| hole.len() / channels)
        .sum()
}
