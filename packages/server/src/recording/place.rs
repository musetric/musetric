use std::{path::Path, sync::Arc};

use musetric_db::{BoxedError, RecordingLayer, RecordingPiece, blob_path};

use super::{
    clean::stretches,
    plan::{PlannedPiece, plan_take},
    store::{read_pcm, write_samples},
    swap::{SAME_FRAMES, Swap},
};
use crate::{
    blobs::{StagedBlob, stage_blob},
    storage::Storage,
};

pub(super) struct Placed<'run> {
    pub(super) run: &'run RecordingPiece,
    pub(super) from: &'run [i16],
    pub(super) to: &'run [i16],
}

struct Place {
    piece: usize,
    run: usize,
    count: usize,
}

enum Way {
    Placed(Vec<Place>),
    Searched,
}

fn way_for(plan: &[PlannedPiece], piece: &RecordingPiece, run: &RecordingPiece) -> Option<Way> {
    if piece.layer != RecordingLayer::Fresh {
        return None;
    }
    let Some(planned) = plan.iter().find(|planned| {
        planned.song_start_frame == piece.song_start_frame
            && planned.frame_count == piece.frame_count
            && planned.tempo.to_bits() == piece.tempo.to_bits()
    }) else {
        return Some(Way::Searched);
    };
    let at = places(planned, run);
    (!at.is_empty()).then_some(Way::Placed(at))
}

fn places(planned: &PlannedPiece, run: &RecordingPiece) -> Vec<Place> {
    let mut at = 0;
    let mut found = Vec::new();
    for source in &planned.sources {
        let count = usize::try_from(source.frame_count).unwrap_or(0);
        if source.blob_id == run.blob_id
            && let Ok(start) = usize::try_from(source.start_frame)
        {
            found.push(Place {
                piece: at,
                run: start,
                count,
            });
        }
        at += count;
    }
    found
}

impl Placed<'_> {
    fn holds(&self, place: &Place, index: usize, samples: &[i16]) -> bool {
        samples
            .get(place.piece + index)
            .is_some_and(|sample| self.from.get(place.run + index) == Some(sample))
    }

    fn copy_into(&self, put: &mut [i16], place: &Place, (start, end): (usize, usize)) {
        if let (Some(slot), Some(sound)) = (
            put.get_mut(place.piece + start..place.piece + end),
            self.to.get(place.run + start..place.run + end),
        ) {
            slot.copy_from_slice(sound);
        }
    }

    fn put_into(&self, at: &[Place], samples: &[i16]) -> Option<Vec<i16>> {
        let mut put = samples.to_vec();
        for place in at {
            let same = stretches(place.count, |index| self.holds(place, index, samples));
            let long = same
                .into_iter()
                .filter(|(start, end)| end - start >= SAME_FRAMES);
            for stretch in long {
                self.copy_into(&mut put, place, stretch);
            }
        }
        (put != samples).then_some(put)
    }

    fn put(&self, way: &Way, piece: &RecordingPiece, samples: &[i16]) -> Option<Vec<i16>> {
        match way {
            Way::Placed(at) => self.put_into(at, samples),
            Way::Searched => Swap {
                run: self.run,
                from: self.from,
                to: self.to,
            }
            .put_into(piece, samples),
        }
    }
}

pub(super) async fn place_pieces(
    storage: &Arc<Storage>,
    (area, sample_rate): (&Path, i64),
    (pieces, take): (&[RecordingPiece], &[RecordingPiece]),
    placed: &Placed<'_>,
) -> Result<(Vec<RecordingPiece>, Vec<StagedBlob>), BoxedError> {
    let plan = plan_take(take);
    let mut next = Vec::with_capacity(pieces.len());
    let mut blobs = Vec::new();
    for piece in pieces {
        let way = way_for(&plan, piece, placed.run);
        let samples = if way.is_some() {
            read_pcm(&blob_path(&storage.blobs_path, &piece.blob_id)).await?
        } else {
            None
        };
        let found = way
            .zip(samples)
            .and_then(|(chosen, held)| placed.put(&chosen, piece, &held));
        let Some(put) = found else {
            next.push(piece.clone());
            continue;
        };
        let blob = stage_blob(area, &storage.blobs_path);
        write_samples(&blob, &put, sample_rate).await?;
        next.push(RecordingPiece {
            blob_id: blob.blob_id().to_owned(),
            ..piece.clone()
        });
        blobs.push(blob);
    }
    Ok((next, blobs))
}

#[cfg(test)]
mod tests {
    use musetric_db::{RecordingLayer, RecordingPiece};

    use super::{Placed, Way, way_for};
    use crate::recording::plan::plan_take;

    fn run(blob_id: &str, song_start_frame: i64, frame_count: i64) -> RecordingPiece {
        RecordingPiece {
            blob_id: blob_id.to_owned(),
            layer: RecordingLayer::Fresh,
            song_start_frame,
            frame_count,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: true,
        }
    }

    fn sound(length: usize, silent: std::ops::Range<usize>, sign: i16) -> Vec<i16> {
        (0..length)
            .map(|index| {
                if silent.contains(&index) {
                    0
                } else {
                    sign * (i16::try_from(index % 50).expect("the step should fit") + 1)
                }
            })
            .collect()
    }

    #[test]
    fn puts_a_run_back_only_where_it_lies_even_where_a_later_run_is_silent_too() {
        let first = run("first", 0, 1_000);
        let second = run("second", 500, 1_000);
        let plan = plan_take(&[first.clone(), second.clone()]);
        let shown = run("shown", 0, 1_500);
        let first_voice = sound(1_000, 600..700, 1);
        let second_voice = sound(1_000, 100..200, -1);
        let held: Vec<i16> = first_voice[..500]
            .iter()
            .chain(&second_voice)
            .copied()
            .collect();
        let first_cleaned = vec![7_i16; 1_000];
        let placed = Placed {
            run: &first,
            from: &first_voice,
            to: &first_cleaned,
        };

        let put = placed
            .put(
                &way_for(&plan, &shown, &first).expect("the run should lie in the piece"),
                &shown,
                &held,
            )
            .expect("the first run should go back");

        assert_eq!(put[..500], first_cleaned[..500]);
        assert_eq!(put[500..], held[500..]);
    }

    #[test]
    fn leaves_the_samples_a_run_no_longer_holds() {
        let first = run("first", 0, 1_000);
        let plan = plan_take(std::slice::from_ref(&first));
        let shown = run("shown", 0, 1_000);
        let voice = sound(1_000, 0..0, 1);
        let mut held = voice.clone();
        held[300..340].fill(9);
        let cleaned = vec![7_i16; 1_000];
        let placed = Placed {
            run: &first,
            from: &voice,
            to: &cleaned,
        };

        let put = placed
            .put(
                &way_for(&plan, &shown, &first).expect("the run should lie in the piece"),
                &shown,
                &held,
            )
            .expect("the run should go back");

        assert_eq!(put[..300], cleaned[..300]);
        assert_eq!(put[300..340], held[300..340]);
        assert_eq!(put[340..], cleaned[340..]);
    }

    #[test]
    fn searches_the_run_in_a_piece_the_kept_runs_do_not_plan() {
        let kept = run("kept", 0, 1_000);
        let plan = plan_take(std::slice::from_ref(&kept));
        let shown = run("shown", 0, 1_500);
        let cleaned = sound(1_000, 0..0, 1);
        let lost: Vec<i16> = sound(500, 0..0, -1);
        let held: Vec<i16> = cleaned.iter().chain(&lost).copied().collect();
        let voice = vec![3_i16; 1_000];
        let placed = Placed {
            run: &kept,
            from: &cleaned,
            to: &voice,
        };

        let way = way_for(&plan, &shown, &kept).expect("the piece should be searched");
        assert!(matches!(way, Way::Searched));
        let put = placed
            .put(&way, &shown, &held)
            .expect("the voice should be found by the search");

        assert_eq!(put[..1_000], voice[..]);
        assert_eq!(put[1_000..], lost[..]);
    }
}
