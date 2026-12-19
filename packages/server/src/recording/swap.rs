use std::{path::Path, sync::Arc};

use musetric_db::{BoxedError, RecordingPiece, blob_path};

use super::{
    clean::stretches,
    store::{read_pcm, write_samples},
};
use crate::{
    blobs::{StagedBlob, stage_blob},
    storage::Storage,
};

pub(super) const SAME_FRAMES: usize = 32;
const OFFSET_REACH: i64 = 2;

pub(super) struct Swap<'run> {
    pub(super) run: &'run RecordingPiece,
    pub(super) from: &'run [i16],
    pub(super) to: &'run [i16],
}

impl Swap<'_> {
    fn place(&self, offset: i64, index: usize) -> Option<usize> {
        let at = usize::try_from(offset + i64::try_from(index).ok()?).ok()?;
        (at < self.from.len()).then_some(at)
    }

    fn holds_at(&self, offset: i64, index: usize, sample: i16) -> bool {
        self.place(offset, index)
            .is_some_and(|at| self.from[at] == sample)
    }

    pub(super) fn holds_sound_of(&self, piece: &RecordingPiece) -> bool {
        let run = self.run;
        piece.song_reaches_microphone
            && piece.tempo.to_bits() == run.tempo.to_bits()
            && piece.transpose == run.transpose
            && piece.octave == run.octave
    }

    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        reason = "frame positions stay far below 2^53, and the offset is rounded before it is used"
    )]
    fn offset_in(&self, piece: &RecordingPiece, samples: &[i16]) -> Option<i64> {
        let run = self.run;
        let expected =
            ((piece.song_start_frame - run.song_start_frame) as f64 / run.tempo).round() as i64;
        (expected - OFFSET_REACH..=expected + OFFSET_REACH)
            .map(|offset| {
                let same = (0..samples.len())
                    .filter(|index| self.holds_at(offset, *index, samples[*index]))
                    .count();
                (same, offset)
            })
            .max()
            .filter(|(same, _)| *same >= SAME_FRAMES)
            .map(|(_, offset)| offset)
    }

    pub(super) fn put_into(&self, piece: &RecordingPiece, samples: &[i16]) -> Option<Vec<i16>> {
        if !self.holds_sound_of(piece) {
            return None;
        }
        let offset = self.offset_in(piece, samples)?;
        let mut put = samples.to_vec();
        let same = stretches(samples.len(), |index| {
            self.holds_at(offset, index, samples[index])
        });
        for (start, end) in same {
            let Some(from) = self.place(offset, start) else {
                continue;
            };
            if end - start >= SAME_FRAMES {
                put[start..end].copy_from_slice(&self.to[from..from + end - start]);
            }
        }
        (put != samples).then_some(put)
    }
}

pub(super) async fn swap_pieces(
    storage: &Arc<Storage>,
    (area, sample_rate): (&Path, i64),
    pieces: Vec<RecordingPiece>,
    swap: &Swap<'_>,
) -> Result<(Vec<RecordingPiece>, Vec<StagedBlob>), BoxedError> {
    let mut swapped = Vec::with_capacity(pieces.len());
    let mut blobs = Vec::new();
    for piece in pieces {
        let samples = if swap.holds_sound_of(&piece) {
            read_pcm(&blob_path(&storage.blobs_path, &piece.blob_id)).await?
        } else {
            None
        };
        let Some(put) = samples.and_then(|held| swap.put_into(&piece, &held)) else {
            swapped.push(piece);
            continue;
        };
        let blob = stage_blob(area, &storage.blobs_path);
        write_samples(&blob, &put, sample_rate).await?;
        swapped.push(RecordingPiece {
            blob_id: blob.blob_id().to_owned(),
            ..piece
        });
        blobs.push(blob);
    }
    Ok((swapped, blobs))
}
