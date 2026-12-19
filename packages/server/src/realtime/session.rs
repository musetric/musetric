use std::{
    collections::BTreeMap,
    io::SeekFrom,
    path::{Path, PathBuf},
    sync::Arc,
};

use musetric_db::{BoxedError, RecordingAudio, RecordingLayer, RecordingPiece, blob_path};
use musetric_dsp::{gap::Gap, mix::decibels_to_gain, peaks::WAVE_PEAK_COUNT, render::CHANNELS};
use tokio::{
    fs::{File, OpenOptions},
    io::{AsyncSeekExt, AsyncWriteExt},
};

use crate::{
    blobs::{StagedBlob, stage_blob},
    realtime::TakeTap,
    recording::{
        FinishedTake, HEAD_FRAMES, History, Layer, ManifestPlayed, ManifestRun, RunTap, TakeArea,
        TakeFormat, TakeManifest, TakeRun, commit_take, ensure_recording, find_shift,
        frames_per_peak, peak_index, read_sounding, require_earlier_takes, sample_value,
        settle_played, write_manifest,
    },
    storage::{Storage, read_database},
    wav::{BYTES_PER_SAMPLE, HEADER_BYTE_LENGTH, create_header, create_stereo_header},
};

const FULL_SCALE: f64 = 32768.0;
const POSITIVE_SCALE: f64 = 32767.0;

pub(crate) struct PeakPatch {
    pub(crate) start_peak_index: usize,
    pub(crate) peaks: Vec<f32>,
}

#[derive(Clone, Copy, Default)]
struct RunEnd {
    frame_count: i64,
    last: f32,
}

struct Run {
    start_frame: i64,
    shift: i64,
    head: Option<Vec<f32>>,
    blob: StagedBlob,
    audio: File,
    end: RunEnd,
}

impl Run {
    #[expect(
        clippy::cast_precision_loss,
        reason = "frame positions stay far below 2^53"
    )]
    fn goes_on_into(&self, start_frame: i64, tempo: f64) -> bool {
        let end = self.start_frame as f64 + self.end.frame_count as f64 * tempo;
        (end - start_frame as f64).abs() < 1.0
    }

    fn keep_head(&mut self, offset: i64, samples: &[f32]) {
        let Some(head) = self.head.as_mut() else {
            return;
        };
        let Ok(first) = usize::try_from(offset) else {
            return;
        };
        for (at, sample) in (first..HEAD_FRAMES).zip(samples) {
            head[at] = *sample;
        }
    }

    async fn write(&mut self, offset: i64, samples: &[f32]) -> Result<(), BoxedError> {
        self.keep_head(offset, samples);
        let mut chunk = Vec::with_capacity(samples.len() * usize::from(BYTES_PER_SAMPLE));
        for sample in samples {
            chunk.extend_from_slice(&to_pcm(*sample).to_le_bytes());
        }
        self.audio
            .seek(SeekFrom::Start(frame_offset(offset)?))
            .await?;
        self.audio.write_all(&chunk).await?;
        self.audio.flush().await?;
        let frame_count = offset + i64::try_from(samples.len())?;
        if frame_count >= self.end.frame_count {
            self.end = RunEnd {
                frame_count,
                last: samples.last().copied().unwrap_or(self.end.last),
            };
        }
        Ok(())
    }

    async fn bridge(&mut self, offset: i64, next: f32) -> Result<(), BoxedError> {
        let RunEnd { frame_count, last } = self.end;
        let gap = Gap {
            frames: offset - frame_count,
            before: last,
            after: next,
        };
        if gap.frames <= 0 {
            return Ok(());
        }
        let bridge: Vec<f32> = (0..gap.frames).map(|frame| gap.sample(frame)).collect();
        self.write(frame_count, &bridge).await
    }
}

struct Played {
    start_frame: i64,
    blob: StagedBlob,
    audio: Option<File>,
}

impl Played {
    async fn write(&mut self, offset: i64, samples: &[f32]) -> Result<(), BoxedError> {
        let Some(audio) = self.audio.as_mut() else {
            return Ok(());
        };
        let mut chunk = Vec::with_capacity(samples.len() * usize::from(BYTES_PER_SAMPLE));
        for sample in samples {
            chunk.extend_from_slice(&to_pcm(*sample).to_le_bytes());
        }
        let frame_length = i64::from(BYTES_PER_SAMPLE) * i64::try_from(CHANNELS)?;
        let at = i64::try_from(HEADER_BYTE_LENGTH)? + offset * frame_length;
        audio.seek(SeekFrom::Start(u64::try_from(at)?)).await?;
        audio.write_all(&chunk).await?;
        audio.flush().await?;
        Ok(())
    }

    fn listed(&self) -> Option<ManifestPlayed> {
        self.audio.as_ref()?;
        Some(ManifestPlayed {
            blob_id: self.blob.blob_id().to_owned(),
            start_frame: self.start_frame,
        })
    }
}

struct LivePeak {
    low: f32,
    high: f32,
    run: usize,
}

impl LivePeak {
    fn add(&mut self, value: f32, run: usize) {
        if self.run == run {
            self.low = self.low.min(value);
            self.high = self.high.max(value);
        } else {
            *self = Self {
                low: value,
                high: value,
                run,
            };
        }
    }
}

pub(crate) struct HeldRun {
    pub(crate) start_frame: i64,
    pub(crate) frame_count: i64,
    pub(crate) shift: i64,
}

#[derive(Clone, Copy)]
pub(crate) struct MovedRun {
    pub(crate) run: usize,
    pub(crate) start_frame: i64,
    pub(crate) shift: i64,
}

pub(crate) struct Session {
    take_id: Option<String>,
    project_id: i64,
    recording_id: i64,
    song_frame_count: i64,
    sample_rate: i64,
    tempo: f64,
    transpose: i64,
    octave: i64,
    gain_db: f64,
    song_reaches_microphone: bool,
    area: TakeArea,
    storage: Arc<Storage>,
    blobs_path: PathBuf,
    runs: Vec<Run>,
    played: Vec<Played>,
    moved: Vec<MovedRun>,
    tap: Option<RunTap>,
    wave: File,
    live_peaks: BTreeMap<usize, LivePeak>,
}

impl Session {
    pub(crate) async fn create(
        storage: &Arc<Storage>,
        (project_id, recording_id): (i64, i64),
        format: TakeFormat,
        take_id: Option<String>,
    ) -> Result<Self, BoxedError> {
        let found =
            read_database(storage, move |database| database.project_name(project_id)).await?;
        if found.is_none() {
            return Err(format!("Project with id {project_id} not found").into());
        }
        let area = TakeArea::open(storage, (project_id, recording_id)).await?;
        let opened = open_recording(storage, area.path(), recording_id, format).await;
        let (recording, wave) = match opened {
            Ok(recording) => recording,
            Err(error) => {
                area.close().await;
                return Err(error);
            }
        };
        Ok(Self {
            take_id,
            project_id,
            recording_id,
            song_frame_count: recording.frame_count,
            sample_rate: recording.sample_rate,
            tempo: format.tempo,
            transpose: format.transpose,
            octave: format.octave,
            gain_db: format.gain_db,
            song_reaches_microphone: format.song_reaches_microphone,
            area,
            storage: Arc::clone(storage),
            blobs_path: storage.blobs_path.clone(),
            runs: Vec::new(),
            played: Vec::new(),
            moved: Vec::new(),
            tap: None,
            wave,
            live_peaks: BTreeMap::new(),
        })
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "frame positions stay far below 2^53"
    )]
    fn recorded_limit(&self, start_frame: i64) -> i64 {
        ((self.song_frame_count - start_frame) as f64 / self.tempo).ceil() as i64
    }

    async fn open_run(&self, start_frame: i64) -> Result<Run, BoxedError> {
        let blob = stage_blob(self.area.path(), &self.blobs_path);
        let mut audio = blob.create().await?;
        audio
            .write_all(&create_header(0, u32::try_from(self.sample_rate)?))
            .await?;
        let previous = self.runs.last();
        let goes_on = previous.is_some_and(|run| run.goes_on_into(start_frame, self.tempo));
        let lands = !goes_on && self.take_id.is_some();
        Ok(Run {
            start_frame,
            shift: previous.filter(|_| goes_on).map_or(0, |run| run.shift),
            head: lands.then(|| vec![0.0; HEAD_FRAMES]),
            blob,
            audio,
            end: RunEnd::default(),
        })
    }

    pub(crate) async fn write_chunk(
        &mut self,
        start_frame: u32,
        offset: u32,
        samples: &[f32],
    ) -> Result<usize, BoxedError> {
        let run_start = i64::from(start_frame);
        let run_offset = i64::from(offset);
        let available =
            usize::try_from((self.recorded_limit(run_start) - run_offset).max(0)).unwrap_or(0);
        let frame_length = samples.len().min(available);
        if frame_length == 0 {
            return Ok(0);
        }
        let continued = self
            .runs
            .last()
            .filter(|run| run_offset > 0 && run.start_frame == run_start)
            .map(|run| run.end);
        if continued.is_none() {
            self.settle_landing(true).await?;
            let run = self.open_run(run_start).await?;
            self.runs.push(run);
        }
        let written = self.extend_run(run_offset, &samples[..frame_length]).await;
        if written.is_err() {
            self.take_back(continued);
        }
        written?;
        self.settle_landing(false).await?;
        Ok(frame_length)
    }

    pub(crate) async fn write_played(&mut self, start_frame: u32, offset: u32, samples: &[f32]) {
        let run_start = i64::from(start_frame);
        let run_offset = i64::from(offset);
        let available =
            usize::try_from((self.recorded_limit(run_start) - run_offset).max(0)).unwrap_or(0);
        let frame_length = (samples.len() / CHANNELS).min(available);
        if frame_length == 0 || !self.song_reaches_microphone {
            return;
        }
        let continues = self
            .played
            .last()
            .is_some_and(|run| run_offset > 0 && run.start_frame == run_start);
        if !continues {
            let opened = self.open_played(run_start).await;
            self.played.push(opened);
            self.list().await;
        }
        let Some(run) = self.played.last_mut() else {
            return;
        };
        let kept = &samples[..frame_length * CHANNELS];
        if run.write(run_offset, kept).await.is_err() {
            run.audio = None;
            self.list().await;
        }
    }

    async fn open_played(&self, start_frame: i64) -> Played {
        let blob = stage_blob(self.area.path(), &self.blobs_path);
        let audio = async {
            let mut audio = blob.create().await?;
            let header = create_stereo_header(0, u32::try_from(self.sample_rate)?);
            audio.write_all(&header).await?;
            Ok::<File, BoxedError>(audio)
        }
        .await
        .ok();
        Played {
            start_frame,
            blob,
            audio,
        }
    }

    async fn list(&self) {
        if let Some(manifest) = self.manifest() {
            let _ = write_manifest(self.area.path(), &manifest).await;
        }
    }

    fn take_back(&mut self, continued: Option<RunEnd>) {
        match (continued, self.runs.last_mut()) {
            (Some(end), Some(run)) => run.end = end,
            _ => {
                self.runs.pop();
            }
        }
    }

    async fn extend_run(&mut self, offset: i64, samples: &[f32]) -> Result<(), BoxedError> {
        if let Some(run) = self.runs.last_mut() {
            run.bridge(offset, samples[0]).await?;
            run.write(offset, samples).await?;
        }
        if let Some(manifest) = self.manifest() {
            write_manifest(self.area.path(), &manifest).await?;
        }
        Ok(())
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "frame positions stay far below 2^53"
    )]
    async fn layers_under(&self, index: usize) -> Vec<Layer> {
        let below = read_sounding(&self.storage, self.project_id, self.recording_id).await;
        let pieces = below.ok().flatten().map(|sounding| sounding.pieces);
        let mut layers: Vec<Layer> = pieces
            .iter()
            .flatten()
            .map(|piece| Layer::of_piece(&self.blobs_path, piece))
            .collect();
        layers.extend(self.runs[..index].iter().map(|run| Layer {
            path: run.blob.path().to_owned(),
            song_start_frame: (run.start_frame + run.shift) as f64,
            frame_count: run.end.frame_count,
            tempo: self.tempo,
        }));
        layers
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "frame positions stay far below 2^53"
    )]
    async fn settle_landing(&mut self, ended: bool) -> Result<(), BoxedError> {
        let Some(index) = self.runs.len().checked_sub(1) else {
            return Ok(());
        };
        let landing = &self.runs[index];
        let Some(kept) = landing.head.as_ref() else {
            return Ok(());
        };
        let filled = usize::try_from(landing.end.frame_count)
            .unwrap_or(0)
            .min(HEAD_FRAMES);
        if !ended && filled < HEAD_FRAMES {
            return Ok(());
        }
        let start_frame = landing.start_frame;
        let place = (start_frame as f64, self.tempo);
        let head = kept[..filled].to_vec();
        let layers = self.layers_under(index).await;
        let shift = find_shift(&head, place, &layers)
            .await
            .unwrap_or(0)
            .max(-start_frame);
        let settled = &mut self.runs[index];
        settled.head = None;
        settled.shift = shift;
        if shift == 0 {
            return Ok(());
        }
        self.moved.push(MovedRun {
            run: index,
            start_frame,
            shift,
        });
        if let Some(manifest) = self.manifest() {
            write_manifest(self.area.path(), &manifest).await?;
        }
        Ok(())
    }

    pub(crate) fn take_moved(&mut self) -> Vec<MovedRun> {
        std::mem::take(&mut self.moved)
    }

    pub(crate) async fn settle(&mut self) -> Vec<MovedRun> {
        let _ = self.settle_landing(true).await;
        self.take_moved()
    }

    pub(crate) async fn end_at_tap(&mut self, tap: TakeTap) -> Result<(), BoxedError> {
        let Some(run) = self
            .runs
            .last()
            .filter(|run| run.start_frame == i64::from(tap.start_frame))
        else {
            return Ok(());
        };
        self.tap = Some(RunTap {
            blob_id: run.blob.blob_id().to_owned(),
            offset: i64::from(tap.offset),
        });
        if let Some(manifest) = self.manifest() {
            write_manifest(self.area.path(), &manifest).await?;
        }
        Ok(())
    }

    pub(crate) fn held_runs(&self) -> Vec<HeldRun> {
        self.runs
            .iter()
            .map(|run| HeldRun {
                start_frame: run.start_frame,
                frame_count: run.end.frame_count,
                shift: run.shift,
            })
            .collect()
    }

    fn manifest(&self) -> Option<TakeManifest> {
        Some(TakeManifest {
            take_id: self.take_id.clone()?,
            recording_id: self.recording_id,
            sample_rate: self.sample_rate,
            tempo: self.tempo,
            transpose: self.transpose,
            octave: self.octave,
            gain_db: self.gain_db,
            song_reaches_microphone: self.song_reaches_microphone,
            runs: self
                .runs
                .iter()
                .map(|run| ManifestRun {
                    blob_id: run.blob.blob_id().to_owned(),
                    start_frame: run.start_frame,
                    shift: run.shift,
                    frame_count: run.end.frame_count,
                })
                .collect(),
            played: self.played.iter().map(Played::listed).collect(),
            published: Vec::new(),
            tap: self.tap.clone(),
        })
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "frame positions stay far below 2^53"
    )]
    pub(crate) async fn patch_peaks(
        &mut self,
        start_frame: u32,
        offset: u32,
        samples: &[f32],
    ) -> Result<Option<PeakPatch>, BoxedError> {
        if samples.is_empty() || self.song_frame_count == 0 {
            return Ok(None);
        }
        let run = self.runs.len();
        let gain = decibels_to_gain(self.gain_db);
        let step = frames_per_peak(self.song_frame_count);
        let mut touched: Option<(usize, usize)> = None;
        for (index, sample) in samples.iter().enumerate() {
            let recorded = (i64::from(offset) + i64::try_from(index)?) as f64;
            let song = f64::from(start_frame) + recorded * self.tempo;
            let peak = peak_index(song, step);
            if peak >= WAVE_PEAK_COUNT {
                break;
            }
            let value = sample_value(to_pcm(*sample), gain);
            self.live_peaks
                .entry(peak)
                .and_modify(|live| live.add(value, run))
                .or_insert(LivePeak {
                    low: value,
                    high: value,
                    run,
                });
            touched = Some(touched.map_or((peak, peak), |(first, _)| (first, peak)));
        }
        let Some((first, last)) = touched else {
            return Ok(None);
        };
        let mut peaks = Vec::with_capacity((last - first + 1) * 2);
        for peak in first..=last {
            let (low, high) = self
                .live_peaks
                .get(&peak)
                .map_or((0.0, 0.0), |live| (live.low, live.high));
            peaks.push(low);
            peaks.push(high);
        }
        self.write_peaks(first, &peaks).await?;
        Ok(Some(PeakPatch {
            start_peak_index: first,
            peaks,
        }))
    }

    async fn write_peaks(
        &mut self,
        start_peak_index: usize,
        peaks: &[f32],
    ) -> Result<(), BoxedError> {
        let mut bytes = Vec::with_capacity(peaks.len() * 4);
        for peak in peaks {
            bytes.extend_from_slice(&peak.to_le_bytes());
        }
        let offset = u64::try_from(start_peak_index * 2 * 4)?;
        self.wave.seek(SeekFrom::Start(offset)).await?;
        self.wave.write_all(&bytes).await?;
        Ok(())
    }

    pub(crate) async fn finish(
        mut self,
        storage: &Arc<Storage>,
    ) -> Result<Option<History>, BoxedError> {
        let _ = self.settle_landing(true).await;
        let manifest = self.manifest();
        let is_kept = manifest.is_some();
        let owner = (self.project_id, self.recording_id);
        let in_turn = if self.runs.is_empty() {
            Ok(())
        } else {
            require_earlier_takes(storage, owner).await
        };
        let saved = match in_turn {
            Ok(()) => self.save(storage, manifest).await,
            Err(earlier) => Err(earlier.into()),
        };
        self.runs.clear();
        self.played.clear();
        match &saved {
            Err(error) if is_kept => self.area.leave(error),
            _ => self.area.close().await,
        }
        saved
    }

    async fn save(
        &mut self,
        storage: &Arc<Storage>,
        manifest: Option<TakeManifest>,
    ) -> Result<Option<History>, BoxedError> {
        let mut runs = Vec::with_capacity(self.runs.len());
        let mut songs: Vec<Option<Played>> = std::mem::take(&mut self.played)
            .into_iter()
            .map(Some)
            .collect();
        for (index, mut run) in std::mem::take(&mut self.runs).into_iter().enumerate() {
            let header = create_header(
                u32::try_from(run.end.frame_count)?,
                u32::try_from(self.sample_rate)?,
            );
            run.audio.seek(SeekFrom::Start(0)).await?;
            run.audio.write_all(&header).await?;
            run.audio.flush().await?;
            run.audio
                .set_len(frame_offset(run.end.frame_count)?)
                .await?;
            drop(run.audio);
            let beside = songs
                .get_mut(index)
                .and_then(Option::take)
                .filter(|kept| kept.start_frame == run.start_frame && kept.audio.is_some());
            let played = match beside {
                Some(kept) => {
                    drop(kept.audio);
                    settle_played(&kept.blob, run.end.frame_count, self.sample_rate).await?;
                    Some(kept.blob)
                }
                None => None,
            };
            runs.push(TakeRun {
                played,
                piece: RecordingPiece {
                    blob_id: run.blob.blob_id().to_owned(),
                    layer: RecordingLayer::Fresh,
                    song_start_frame: run.start_frame + run.shift,
                    frame_count: run.end.frame_count,
                    tempo: self.tempo,
                    transpose: self.transpose,
                    octave: self.octave,
                    gain_db: self.gain_db,
                    song_reaches_microphone: self.song_reaches_microphone,
                },
                blob: run.blob,
            });
        }
        self.wave.flush().await?;
        if runs.is_empty() {
            return Ok(None);
        }
        let area = self.area.path();
        if let Some(recorded) = &manifest {
            write_manifest(area, recorded).await?;
        }
        let take = FinishedTake {
            area,
            runs,
            tap: self.tap.take(),
            manifest,
        };
        commit_take(storage, self.recording_id, take).await
    }
}

async fn open_recording(
    storage: &Arc<Storage>,
    area: &Path,
    recording_id: i64,
    format: TakeFormat,
) -> Result<(RecordingAudio, File), BoxedError> {
    let recording = ensure_recording(storage, area, recording_id, format).await?;
    let wave = open_for_update(&blob_path(&storage.blobs_path, &recording.wave_blob_id)).await?;
    Ok((recording, wave))
}

async fn open_for_update(path: &Path) -> Result<File, BoxedError> {
    Ok(OpenOptions::new().read(true).write(true).open(path).await?)
}

fn frame_offset(frame_index: i64) -> Result<u64, BoxedError> {
    let header_length = i64::try_from(HEADER_BYTE_LENGTH)?;
    let audio_length = frame_index
        .checked_mul(i64::from(BYTES_PER_SAMPLE))
        .ok_or("The recording is too large.")?;
    let offset = header_length
        .checked_add(audio_length)
        .ok_or("The recording is too large.")?;
    Ok(u64::try_from(offset)?)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the TypeScript recorder truncates a clamped sample before writing Int16LE"
)]
pub(super) fn to_pcm(sample: f32) -> i16 {
    let clamped = f64::from(sample).clamp(-1.0, 1.0);
    let scaled = if clamped < 0.0 {
        clamped * FULL_SCALE
    } else {
        clamped * POSITIVE_SCALE
    };
    scaled as i16
}
