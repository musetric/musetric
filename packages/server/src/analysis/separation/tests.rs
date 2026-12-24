use std::{
    f64::consts::TAU,
    fs::{create_dir_all, read, write},
};

use musetric_db::{Analysis, BoxedError, MasterType, StemLoudness, blob_path};
use serde_json::{Value, from_slice};

use super::{Separated, SeparatedSong, store};
use crate::{analysis::stage_attempt::StepStems, test_workspace::Workspace, wav::create_header};

const PROJECT: i64 = 1;
const SAMPLE_RATE: u32 = 44_100;
const SUNG_FRAMES: u32 = 2 * SAMPLE_RATE;
const FRAMES: u32 = 3 * SAMPLE_RATE;
const SUNG_BLOCKS: usize = 20;
const GATED_BLOCKS: usize = 4;
const HEARD_POWER: f64 = 0.001;
const ROUNDING_DB: f64 = 0.1;

#[expect(
    clippy::cast_possible_truncation,
    reason = "a tone under full scale fits a 16-bit sample"
)]
fn sung_then_silent(amplitude: f64) -> Vec<u8> {
    let mut bytes = create_header(FRAMES, SAMPLE_RATE);
    bytes.extend((0..FRAMES).flat_map(|frame| {
        let phase = TAU * 440.0 * f64::from(frame) / f64::from(SAMPLE_RATE);
        let level = if frame < SUNG_FRAMES { amplitude } else { 0.0 };
        ((level * 32_767.0 * libm::sin(phase)).round() as i16).to_le_bytes()
    }));
    bytes
}

fn integrated(blocks: &[f64]) -> f64 {
    let (power, count) = blocks
        .windows(GATED_BLOCKS)
        .map(|window| {
            window
                .iter()
                .map(|lufs| libm::exp10(lufs / 10.0))
                .sum::<f64>()
                / 4.0
        })
        .filter(|&power| power > HEARD_POWER)
        .fold((0.0, 0.0), |(sum, count), power| (sum + power, count + 1.0));
    10.0 * libm::log10(power / count)
}

#[tokio::test]
async fn keeps_how_loud_the_lead_is_along_the_song_with_its_stems() -> Result<(), BoxedError> {
    let workspace = Workspace::new();
    workspace.seed(&format!(
        "INSERT INTO Project (id, name, sampleRate, frameCount) VALUES ({PROJECT}, 'Song', {SAMPLE_RATE}, {FRAMES});"
    ));
    let area = workspace.work_path();
    create_dir_all(&area)?;
    let stems = Separated::create(&area, &workspace.blobs_path());
    for blob in stems.staged() {
        write(blob.path(), sung_then_silent(0.25))?;
    }
    let song = SeparatedSong {
        project_id: PROJECT,
        sample_rate: SAMPLE_RATE,
        loudness: StemLoudness {
            stem: MasterType::Source,
            integrated_lufs: -14.0,
            true_peak_db: -1.0,
            p95_rms_db: None,
        },
    };
    let storage = workspace.create_storage();

    assert!(store(&storage, &stems, song).await.is_ok());

    let blob_id = storage
        .database
        .analysis_blob(Analysis::LeadLoudness, PROJECT)?
        .ok_or("the loudness of the lead is not kept")?;
    let kept: Value = from_slice(&read(blob_path(&workspace.blobs_path(), &blob_id))?)?;
    let lufs: Vec<f64> = kept["lufs"]
        .as_array()
        .ok_or("the blocks are missing")?
        .iter()
        .filter_map(Value::as_f64)
        .collect();
    let lead = storage
        .database
        .stem_loudness(PROJECT)?
        .into_iter()
        .find(|measured| measured.stem == MasterType::Lead)
        .ok_or("the lead is not measured")?;

    assert_eq!(kept["blockSeconds"], 0.1);
    assert_eq!(lufs.len(), 30);
    assert!(
        (integrated(&lufs) - lead.integrated_lufs).abs() < ROUNDING_DB,
        "{lufs:?} beside {}",
        lead.integrated_lufs
    );
    assert!(
        lufs[1..SUNG_BLOCKS]
            .iter()
            .all(|block| (block - lufs[1]).abs() < ROUNDING_DB),
        "{lufs:?}"
    );
    assert!(
        lufs[SUNG_BLOCKS + 1..].iter().all(|&block| block < -70.0),
        "{lufs:?}"
    );
    Ok(())
}
