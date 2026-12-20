use musetric_db::{RecordingLayer, RecordingPiece, RecordingRun};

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

pub(super) fn keep_runs(
    stored: Vec<RecordingRun>,
    fresh_applied: bool,
    base: &[RecordingPiece],
) -> Vec<RecordingRun> {
    let held: Vec<RecordingRun> = stored
        .into_iter()
        .filter(|run| fresh_applied || run.piece.layer == RecordingLayer::Base)
        .map(|mut run| {
            run.piece.layer = RecordingLayer::Base;
            run
        })
        .collect();
    let spans: Vec<Span> = held.iter().map(|run| span_of(&run.piece)).collect();
    let heard: Vec<Span> = base
        .iter()
        .filter(|piece| piece.song_reaches_microphone)
        .map(span_of)
        .collect();
    held.into_iter()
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
    use musetric_db::{RecordingLayer, RecordingPiece, RecordingRun};

    use super::keep_runs;

    fn piece(blob_id: &str, layer: RecordingLayer, start: i64, frames: i64) -> RecordingPiece {
        RecordingPiece {
            blob_id: blob_id.to_owned(),
            layer,
            song_start_frame: start,
            frame_count: frames,
            tempo: 0.5,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: true,
        }
    }

    fn run(blob_id: &str, layer: RecordingLayer, start: i64, frames: i64) -> RecordingRun {
        RecordingRun {
            piece: piece(blob_id, layer, start, frames),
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
            run("hidden", RecordingLayer::Base, 1_000, 400),
            run("partly", RecordingLayer::Base, 0, 4_000),
            run("over", RecordingLayer::Base, 900, 600),
        ];
        let base = [
            piece("partly", RecordingLayer::Base, 0, 1_800),
            piece("over", RecordingLayer::Base, 900, 600),
        ];

        assert_eq!(kept(&keep_runs(stored, true, &base)), ["partly", "over"]);
    }

    #[test]
    fn drops_a_run_whose_song_was_sung_over_in_headphones() {
        let stored = vec![run("covered", RecordingLayer::Base, 0, 2_000)];
        let headphones = RecordingPiece {
            song_reaches_microphone: false,
            ..piece("headphones", RecordingLayer::Base, 0, 2_000)
        };

        assert_eq!(kept(&keep_runs(stored, true, &[headphones])), [""; 0]);
    }

    #[test]
    fn makes_the_applied_take_part_of_the_base_and_forgets_the_undone_one() {
        let stored = || {
            vec![
                run("older", RecordingLayer::Base, 0, 1_000),
                run("newer", RecordingLayer::Fresh, 4_000, 1_000),
            ]
        };
        let base = [
            piece("older", RecordingLayer::Base, 0, 1_000),
            piece("newer", RecordingLayer::Base, 4_000, 1_000),
        ];

        let applied = keep_runs(stored(), true, &base);
        assert_eq!(kept(&applied), ["older", "newer"]);
        assert!(
            applied
                .iter()
                .all(|run| run.piece.layer == RecordingLayer::Base)
        );
        assert_eq!(kept(&keep_runs(stored(), false, &base)), ["older"]);
    }

    #[test]
    fn keeps_legacy_versions_when_a_new_take_leaves_audible_parts() {
        let mut old = run("old", RecordingLayer::Base, 0, 4_000);
        old.cleaned = true;
        old.cleaned_blob_id = Some("old-cleaned".to_owned());
        old.voice_blob_id = Some("old-voice".to_owned());
        old.voice_shown = true;
        let mut fresh = run("fresh", RecordingLayer::Fresh, 1_000, 4_000);
        fresh.cleaned = true;
        fresh.cleaned_blob_id = Some("fresh-cleaned".to_owned());
        fresh.voice_blob_id = Some("fresh-voice".to_owned());
        fresh.voice_shown = true;
        let base = [piece("old-shown", RecordingLayer::Base, 0, 7_000)];

        let applied = keep_runs(vec![old.clone(), fresh.clone()], true, &base);
        assert_eq!(applied.len(), 2);
        assert_eq!(applied[0], old);
        fresh.piece.layer = RecordingLayer::Base;
        assert_eq!(applied[1], fresh);

        fresh.piece.layer = RecordingLayer::Fresh;
        let undone = keep_runs(vec![old.clone(), fresh], false, &base);
        assert_eq!(undone.len(), 1);
        assert_eq!(undone[0], old);
    }
}
