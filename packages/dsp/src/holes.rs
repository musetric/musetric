const HOLE_FRAMES: usize = 128;

pub(crate) fn hole_frames(samples: &[f32], channels: usize) -> usize {
    samples
        .chunk_by(|&left, &right| (left == 0.0) == (right == 0.0))
        .filter(|run| run[0] == 0.0 && run.len() >= HOLE_FRAMES * channels)
        .map(|run| run.len() / channels)
        .sum()
}
