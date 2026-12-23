use musetric_db::{RecordingPiece, RecordingRun};

type Span = (f64, f64);

#[expect(
    clippy::cast_precision_loss,
    reason = "frame positions stay far below 2^53"
)]
fn span_of(piece: &RecordingPiece) -> Span {
    let start = piece.song_start_frame as f64;
    (start, start + piece.frame_count as f64 * piece.tempo)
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
    let spans: Vec<Span> = stored.iter().map(|run| span_of(&run.piece)).collect();
    let heard: Vec<Span> = pieces
        .iter()
        .filter(|piece| piece.song_reaches_microphone)
        .map(span_of)
        .collect();
    stored
        .into_iter()
        .enumerate()
        .filter(|(index, _)| {
            uncovered(spans[*index], &spans[index + 1..])
                .into_iter()
                .any(|shown| heard.iter().any(|piece| meets(shown, *piece)))
        })
        .map(|(_, run)| run)
        .collect()
}

#[cfg(test)]
mod tests {
    use musetric_db::{RecordingPiece, RecordingRun};

    use super::keep_runs;

    fn piece(blob_id: &str, start: i64, frames: i64) -> RecordingPiece {
        RecordingPiece {
            blob_id: blob_id.to_owned(),
            song_start_frame: start,
            frame_count: frames,
            tempo: 0.5,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: true,
        }
    }

    fn run(blob_id: &str, start: i64, frames: i64) -> RecordingRun {
        RecordingRun {
            piece: piece(blob_id, start, frames),
            played_blob_id: format!("{blob_id} played"),
            cleaned: false,
            cleaned_blob_id: None,
            voice_blob_id: None,
            voice_shown: false,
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
    fn drops_a_run_whose_song_was_sung_over_in_headphones() {
        let stored = vec![run("covered", 0, 2_000)];
        let headphones = RecordingPiece {
            song_reaches_microphone: false,
            ..piece("headphones", 0, 2_000)
        };

        assert_eq!(kept(&keep_runs(stored, &[headphones])), [""; 0]);
    }

    #[test]
    fn keeps_legacy_versions_when_a_new_take_leaves_audible_parts() {
        let mut old = run("old", 0, 4_000);
        old.cleaned = true;
        old.cleaned_blob_id = Some("old-cleaned".to_owned());
        old.voice_blob_id = Some("old-voice".to_owned());
        old.voice_shown = true;
        let mut newer = run("newer", 1_000, 4_000);
        newer.cleaned = true;
        newer.cleaned_blob_id = Some("newer-cleaned".to_owned());
        newer.voice_blob_id = Some("newer-voice".to_owned());
        newer.voice_shown = true;
        let base = [piece("old-shown", 0, 7_000)];

        let kept = keep_runs(vec![old.clone(), newer.clone()], &base);
        assert_eq!(kept, [old, newer]);
    }
}
