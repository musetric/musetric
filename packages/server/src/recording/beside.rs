use musetric_db::{RecordingPiece, RecordingRun};

type Span = (f64, f64);

#[expect(
    clippy::cast_precision_loss,
    reason = "frame positions stay far below 2^53"
)]
fn span_of(piece: &RecordingPiece) -> Span {
    let start = piece.song_start_frame as f64;
    (start, start + piece.frame_count as f64 * piece.take.tempo)
}

fn uncovered(span: Span, later: &[Span]) -> Vec<Span> {
    let mut left = vec![span];
    for &(cut_start, cut_end) in later {
        left = left
            .into_iter()
            .flat_map(|(start, end)| [(start, end.min(cut_start)), (start.max(cut_end), end)])
            .filter(|(start, end)| start < end)
            .collect();
    }
    left
}

fn meets(span: Span, other: Span) -> bool {
    span.0 < other.1 && other.0 < span.1
}

pub(super) fn keep_runs(stored: Vec<RecordingRun>, pieces: &[RecordingPiece]) -> Vec<RecordingRun> {
    let kept: Vec<bool> = stored
        .iter()
        .enumerate()
        .map(|(index, run)| {
            let take_id = &run.piece.take.id;
            let later: Vec<Span> = stored[index + 1..]
                .iter()
                .filter(|other| &other.piece.take.id == take_id)
                .map(|other| span_of(&other.piece))
                .collect();
            uncovered(span_of(&run.piece), &later)
                .into_iter()
                .any(|shown| {
                    pieces
                        .iter()
                        .any(|piece| &piece.take.id == take_id && meets(shown, span_of(piece)))
                })
        })
        .collect();
    stored
        .into_iter()
        .zip(kept)
        .filter_map(|(run, sounds)| sounds.then_some(run))
        .collect()
}

#[cfg(test)]
mod tests {
    use musetric_db::{RecordingPiece, RecordingRun, RecordingTake};

    use super::keep_runs;

    fn piece(blob_id: &str, start: i64, frames: i64) -> RecordingPiece {
        RecordingPiece {
            take: RecordingTake {
                id: "take".to_owned(),
                tempo: 0.5,
                transpose: 0,
                octave: 0,
                gain_db: 0.0,
                correction_db: 0.0,
                moved_frames: 0,
                song_reaches_microphone: true,
            },
            blob_id: blob_id.to_owned(),
            song_start_frame: start,
            frame_count: frames,
        }
    }

    fn run(blob_id: &str, start: i64, frames: i64) -> RecordingRun {
        RecordingRun {
            piece: piece(blob_id, start, frames),
            played_blob_id: format!("{blob_id} played"),
            cleaned: false,
        }
    }

    fn kept(runs: &[RecordingRun]) -> Vec<&str> {
        runs.iter().map(|run| run.piece.blob_id.as_str()).collect()
    }

    #[test]
    fn keeps_a_run_while_some_of_it_still_sounds_on_the_speaker() {
        let stored = vec![
            run("hidden", 1_000, 400),
            run("partly", 0, 4_000),
            run("over", 900, 600),
        ];
        let base = [piece("partly", 0, 1_800), piece("over", 900, 600)];

        assert_eq!(kept(&keep_runs(stored, &base)), ["partly", "over"]);
    }

    #[test]
    fn drops_a_run_sung_over_by_another_take() {
        let stored = vec![run("covered", 0, 2_000), run("partly", 2_000, 2_000)];
        let mut over = piece("over", 0, 2_500);
        over.take.id = "another take".to_owned();
        let left = piece("left", 2_250, 1_500);

        assert_eq!(kept(&keep_runs(stored, &[over, left])), ["partly"]);
    }
}
