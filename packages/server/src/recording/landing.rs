use std::{
    collections::BTreeMap,
    io::{ErrorKind, SeekFrom},
    path::{Path, PathBuf},
};

use musetric_db::{BoxedError, RecordingPiece, blob_path};
use musetric_dsp::join::{FADE, SCORES, TAIL_FRAMES, find_lag};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt},
};

use crate::wav::{BYTES_PER_SAMPLE, HEADER_BYTE_LENGTH};

pub(crate) const HEAD_FRAMES: usize = FADE + TAIL_FRAMES;

const FULL_SCALE: f32 = 32768.0;

pub(crate) struct Layer {
    pub(crate) path: PathBuf,
    pub(crate) song_start_frame: f64,
    pub(crate) frame_count: i64,
    pub(crate) tempo: f64,
}

impl Layer {
    #[expect(
        clippy::cast_precision_loss,
        reason = "frame positions stay far below 2^53"
    )]
    pub(crate) fn of_piece(blobs_path: &Path, piece: &RecordingPiece) -> Self {
        Self {
            path: blob_path(blobs_path, &piece.blob_id),
            song_start_frame: piece.song_start_frame as f64,
            frame_count: piece.frame_count,
            tempo: piece.tempo,
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "frame positions stay far below 2^53"
    )]
    fn at(&self, song_frame: f64) -> Option<i64> {
        let at = ((song_frame - self.song_start_frame) / self.tempo).round() as i64;
        (0..self.frame_count).contains(&at).then_some(at)
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a run's head lasts a few thousand frames"
)]
fn song_frame(start_frame: f64, tempo: f64, frame: usize) -> f64 {
    start_frame + frame as f64 * tempo
}

async fn read_range(path: &Path, from: i64, to: i64) -> Result<Vec<i16>, BoxedError> {
    let mut file = match File::open(path).await {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let sample = i64::from(BYTES_PER_SAMPLE);
    let start = i64::try_from(HEADER_BYTE_LENGTH)? + from * sample;
    file.seek(SeekFrom::Start(u64::try_from(start)?)).await?;
    let mut bytes = Vec::with_capacity(usize::try_from((to - from) * sample)?);
    file.take(u64::try_from((to - from) * sample)?)
        .read_to_end(&mut bytes)
        .await?;
    Ok(bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| i16::from_le_bytes(*pair))
        .collect())
}

async fn sound_under(
    layers: &[Layer],
    start_frame: f64,
    tempo: f64,
    frames: usize,
) -> Result<Vec<f32>, BoxedError> {
    let found: Vec<Option<(usize, i64)>> = (0..frames)
        .map(|frame| {
            let song = song_frame(start_frame, tempo, frame);
            layers
                .iter()
                .enumerate()
                .rev()
                .find_map(|(index, layer)| layer.at(song).map(|at| (index, at)))
        })
        .collect();
    let mut spans: BTreeMap<usize, (i64, i64)> = BTreeMap::new();
    for (index, at) in found.iter().flatten() {
        spans
            .entry(*index)
            .and_modify(|(first, last)| {
                *first = (*first).min(*at);
                *last = (*last).max(*at);
            })
            .or_insert((*at, *at));
    }
    let mut read = BTreeMap::new();
    for (index, (first, last)) in spans {
        let samples = read_range(&layers[index].path, first, last + 1).await?;
        read.insert(index, (first, samples));
    }
    Ok(found
        .iter()
        .map(|layer| {
            layer
                .and_then(|(index, at)| {
                    let (first, samples) = read.get(&index)?;
                    samples.get(usize::try_from(at - first).ok()?).copied()
                })
                .map_or(0.0, |sample| f32::from(sample) / FULL_SCALE)
        })
        .collect())
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "a shift lasts a few hundred frames"
)]
pub(crate) async fn find_shift(
    head: &[f32],
    (start_frame, tempo): (f64, f64),
    layers: &[Layer],
) -> Result<i64, BoxedError> {
    let frames = head.len().min(HEAD_FRAMES);
    if frames <= FADE {
        return Ok(0);
    }
    let under = sound_under(layers, start_frame, tempo, frames).await?;
    if under[..FADE].iter().all(|sample| *sample == 0.0) {
        return Ok(0);
    }
    let mut scores = Vec::with_capacity(SCORES);
    let lag = find_lag(&under[FADE..frames], &head[FADE..frames], 0, &mut scores);
    Ok((lag.shift() as f64 * tempo).round() as i64)
}
