use std::{
    f64::consts::TAU,
    fs::{create_dir_all, write},
    path::Path,
    sync::mpsc::sync_channel,
};

use musetric_db::{BoxedError, MasterType, StemLoudness, blob_path};
use musetric_media::{PcmChunks, PcmRequest, SymphoniaPcm, analyze_loudness};

use super::{Stream, add_next, measure_once};
use crate::{test_workspace::Workspace, wav::create_header};

const SAMPLE_RATE: u32 = 44_100;
const FRAMES: u32 = 88_200;
const OLD_SOURCE_LUFS: f64 = -9.0;
const OLD_SOURCE_PEAK_DB: f64 = 1.0;
const ROUNDING_DB: f64 = 1e-4;

fn chunks_of(parts: &[&[f32]]) -> PcmChunks {
    let (sender, chunks) = sync_channel(parts.len());
    for part in parts {
        sender
            .send(Ok(part.to_vec()))
            .expect("the chunk should be queued");
    }
    chunks
}

fn sum_of(chunks: Vec<PcmChunks>) -> Result<Vec<f32>, BoxedError> {
    let mut streams: Vec<Stream> = chunks.into_iter().map(Stream::new).collect();
    let mut sum = Vec::new();
    let mut total = Vec::new();
    while add_next(&mut streams, &mut sum)? {
        total.extend_from_slice(&sum);
    }
    Ok(total)
}

#[test]
fn sums_streams_of_uneven_chunks_and_lengths() -> Result<(), BoxedError> {
    let total = sum_of(vec![
        chunks_of(&[&[1.0, 1.0, 1.0, 1.0], &[1.0, 1.0]]),
        chunks_of(&[&[2.0, 2.0], &[2.0, 2.0], &[2.0, 2.0], &[2.0, 2.0]]),
        chunks_of(&[&[4.0, 4.0]]),
    ])?;

    assert_eq!(total, [7.0, 7.0, 3.0, 3.0, 3.0, 3.0, 2.0, 2.0]);
    Ok(())
}

#[test]
fn stops_at_the_first_failure_of_a_stream() {
    let (sender, failing) = sync_channel(1);
    sender
        .send(Err("the stem could not be decoded".into()))
        .expect("the failure should be queued");

    let summed = sum_of(vec![chunks_of(&[&[1.0, 1.0]]), failing]);

    assert!(summed.is_err());
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a tone under full scale fits a 16-bit sample"
)]
fn tone(amplitude: f64, frequency: f64) -> Vec<i16> {
    (0..FRAMES)
        .map(|frame| {
            let phase = TAU * frequency * f64::from(frame) / f64::from(SAMPLE_RATE);
            (amplitude * 32_767.0 * libm::sin(phase)).round() as i16
        })
        .collect()
}

fn write_wav(path: &Path, samples: &[i16]) {
    let frames = u32::try_from(samples.len()).expect("the samples should fit a header");
    let mut bytes = create_header(frames, SAMPLE_RATE);
    bytes.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
    create_dir_all(path.parent().expect("a file should have a folder"))
        .expect("the folder should be created");
    write(path, bytes).expect("the file should be written");
}

fn seed_project(workspace: &Workspace, project_id: i64, separation: &str) {
    create_dir_all(workspace.work_path()).expect("the work folder should be created");
    workspace.seed(&format!(
        "INSERT INTO Project (id, name, sampleRate, frameCount) VALUES ({project_id}, 'Song', {SAMPLE_RATE}, {FRAMES});
         INSERT INTO ProcessingStep (projectId, step, status) VALUES ({project_id}, 'separation', '{separation}');
         INSERT INTO StemLoudness (projectId, stemType, integratedLufs, truePeakDb) VALUES ({project_id}, 'source', {OLD_SOURCE_LUFS}, {OLD_SOURCE_PEAK_DB});
         INSERT INTO AudioMaster (projectId, type, blobId) VALUES ({project_id}, 'source', 'source-{project_id}');
         INSERT INTO AudioMaster (projectId, type, blobId) VALUES ({project_id}, 'instrumental', 'instrumental-{project_id}');
         INSERT INTO AudioMaster (projectId, type, blobId) VALUES ({project_id}, 'lead', 'lead-{project_id}');
         INSERT INTO AudioMaster (projectId, type, blobId) VALUES ({project_id}, 'backing', 'backing-{project_id}');"
    ));
}

fn write_stems(workspace: &Workspace, project_id: i64) -> Vec<i16> {
    let stems = [
        ("instrumental", tone(0.4, 110.0)),
        ("lead", tone(0.25, 440.0)),
        ("backing", tone(0.1, 660.0)),
    ];
    let mut sum = vec![0_i16; stems[0].1.len()];
    for (name, samples) in &stems {
        write_wav(
            &blob_path(&workspace.blobs_path(), &format!("{name}-{project_id}")),
            samples,
        );
        for (total, sample) in sum.iter_mut().zip(samples) {
            *total += sample;
        }
    }
    sum
}

fn source_row(workspace: &Workspace, project_id: i64) -> Option<StemLoudness> {
    workspace
        .create_storage()
        .database
        .stem_loudness(project_id)
        .ok()?
        .into_iter()
        .find(|row| row.stem == MasterType::Source)
}

#[tokio::test]
async fn measures_the_source_of_a_separated_project_on_the_sum_of_its_stems()
-> Result<(), BoxedError> {
    let workspace = Workspace::new();
    seed_project(&workspace, 1, "done");
    let sum = write_stems(&workspace, 1);
    let sum_path = workspace.work_path().join("sum.wav");
    write_wav(&sum_path, &sum);
    let expected = analyze_loudness(
        &SymphoniaPcm,
        PcmRequest {
            from: &sum_path,
            sample_rate: SAMPLE_RATE,
        },
    )
    .await?;

    measure_once(&workspace.create_storage()).await?;

    let row = source_row(&workspace, 1).ok_or("the source row should stay")?;
    assert!(
        (row.integrated_lufs - expected.integrated_loudness_db).abs() < ROUNDING_DB,
        "the row holds {} LUFS, the sum {} LUFS",
        row.integrated_lufs,
        expected.integrated_loudness_db
    );
    assert!(
        (row.true_peak_db - expected.true_peak_db).abs() < ROUNDING_DB,
        "the row holds {} dBTP, the sum {} dBTP",
        row.true_peak_db,
        expected.true_peak_db
    );
    assert!(row.integrated_lufs < OLD_SOURCE_LUFS - 1.0);
    assert_eq!(row.p95_rms_db, None);
    Ok(())
}

#[tokio::test]
async fn leaves_a_project_whose_separation_is_not_done() -> Result<(), BoxedError> {
    let workspace = Workspace::new();
    seed_project(&workspace, 2, "pending");
    write_stems(&workspace, 2);

    measure_once(&workspace.create_storage()).await?;

    let row = source_row(&workspace, 2).ok_or("the source row should stay")?;
    assert!((row.integrated_lufs - OLD_SOURCE_LUFS).abs() < 1e-12);
    assert!((row.true_peak_db - OLD_SOURCE_PEAK_DB).abs() < 1e-12);
    Ok(())
}

#[tokio::test]
async fn measures_once_per_storage() -> Result<(), BoxedError> {
    let workspace = Workspace::new();
    seed_project(&workspace, 3, "done");
    write_stems(&workspace, 3);
    let storage = workspace.create_storage();
    measure_once(&storage).await?;
    workspace.seed(&format!(
        "UPDATE StemLoudness SET integratedLufs = {OLD_SOURCE_LUFS} WHERE projectId = 3 AND stemType = 'source';"
    ));

    measure_once(&storage).await?;

    let row = source_row(&workspace, 3).ok_or("the source row should stay")?;
    assert!((row.integrated_lufs - OLD_SOURCE_LUFS).abs() < 1e-12);
    Ok(())
}

#[tokio::test]
async fn goes_on_past_a_project_whose_stems_cannot_be_read() -> Result<(), BoxedError> {
    let workspace = Workspace::new();
    seed_project(&workspace, 4, "done");
    seed_project(&workspace, 5, "done");
    write_stems(&workspace, 5);

    measure_once(&workspace.create_storage()).await?;

    let unread = source_row(&workspace, 4).ok_or("the source row should stay")?;
    let measured = source_row(&workspace, 5).ok_or("the source row should stay")?;
    assert!((unread.integrated_lufs - OLD_SOURCE_LUFS).abs() < 1e-12);
    assert!(measured.integrated_lufs < OLD_SOURCE_LUFS - 1.0);
    Ok(())
}
