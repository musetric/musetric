use std::{
    future::Future,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU32, AtomicU64, Ordering},
    },
    time::Duration,
};

use musetric_db::BoxedError;
use musetric_dsp::resample::{Conversion, SampleRates};
use musetric_gpu::{ExecutorHost, ExecutorSession, ExecutorSessionOptions, UnitSession};
use serde_json::json;
use tokio::{fs, time::timeout};
use uuid::Uuid;

use crate::{
    analysis::{
        AnalysisContext, STEP_IDLE_LIMIT,
        browser::{Failure, ensure_files},
        models::VOCALS,
        separation::API_NAME,
        separation_sink::{SeparationSink, SinkCursor, SinkOptions, SinkStem},
        stage_attempt::cached_model,
    },
    checkpoint::CheckpointDir,
    realtime::{Separated, Separation, Separator, TakeSound},
    recording::below_normal,
};

const LABEL: &str = "Take separation";
const MODEL: &str = "model";
const MODEL_DATA: &str = "modelData";
const MIXTURE_NAME: &str = "mixture.f32";
const UNITS: &str = "units";
const STEMS: [&str; 3] = ["instrumental", "lead", "backing"];
const VOICE: [&str; 2] = ["lead", "backing"];
const STEREO: usize = 2;
const FULL_SCALE: f32 = 32768.0;
const UNFINISHED: &str = "the separation answered before its stems covered the take";
const EXECUTOR_WAIT: Duration = Duration::from_mins(2);
const ATTEMPTS: usize = 3;
const THREAD: &str = "musetric-take-voice";
const NO_EXECUTOR: &str = "no executor came to separate the take";
const LOST_AGAIN: &str = "the executor was lost on every try";
const NOBODY_KEEPS: &str = "nobody keeps the separated voice";
const NO_RUN: &str = "the take has no such run";

type Models = [(String, PathBuf)];

trait Executor: Sync {
    fn wait_present(&self, limit: Duration) -> impl Future<Output = bool> + Send;
    fn reload(&self);
}

impl Executor for ExecutorHost {
    async fn wait_present(&self, limit: Duration) -> bool {
        let mut arrivals = self.arrivals();
        self.has_executor() || timeout(limit, arrivals.next()).await.unwrap_or(false)
    }

    fn reload(&self) {
        self.reload_executor();
    }
}

fn resample(samples: &[f32], rates: SampleRates) -> Result<Vec<f32>, BoxedError> {
    let mut conversion = Conversion::create(rates, 1)?;
    let mut converted = conversion.convert(samples)?.to_vec();
    converted.extend_from_slice(conversion.flush(samples.len())?);
    Ok(converted)
}

fn mixture_of(take: &[i16], rates: SampleRates) -> Result<Vec<f32>, BoxedError> {
    let mono: Vec<f32> = take
        .iter()
        .map(|sample| f32::from(*sample) / FULL_SCALE)
        .collect();
    Ok(resample(&mono, rates)?
        .into_iter()
        .flat_map(|sample| [sample; STEREO])
        .collect())
}

fn floats(bytes: &[u8]) -> impl Iterator<Item = f32> {
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|word| f32::from_le_bytes(*word))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the sample is rounded and clamped to the range of a sample"
)]
fn to_sample(value: f32) -> i16 {
    (value * FULL_SCALE)
        .round()
        .clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}

fn voice_of(stems: &[Vec<u8>], rates: SampleRates, length: usize) -> Result<Vec<i16>, BoxedError> {
    let frames = stems.iter().map(Vec::len).min().unwrap_or(0) / (STEREO * 4);
    let mut mono = vec![0.0_f32; frames];
    for stem in stems {
        for (index, sample) in floats(stem).take(frames * STEREO).enumerate() {
            mono[index / STEREO] += sample / 2.0;
        }
    }
    let mut voice: Vec<i16> = resample(&mono, rates)?.into_iter().map(to_sample).collect();
    voice.resize(length, 0);
    Ok(voice)
}

impl Separator for AnalysisContext {
    fn separate<'a>(
        &'a self,
        area: &'a Path,
        take: TakeSound<'a>,
        separated: Separated,
    ) -> Separation<'a> {
        Box::pin(async move {
            separate_take(self, area, take, &separated)
                .await
                .map_err(|failure| match failure {
                    Failure::Refused(reason) => reason.into(),
                    Failure::ExecutorAbsent => "the executor is absent".into(),
                    Failure::ExecutorLost => "the executor was lost".into(),
                })
        })
    }
}

async fn unstuck<T>(
    work: impl Future<Output = Result<T, Failure>>,
    moved: impl Fn() -> u64,
    limit: Duration,
) -> Result<T, Failure> {
    tokio::pin!(work);
    let mut seen = moved();
    loop {
        if let Ok(done) = timeout(limit, &mut work).await {
            return done;
        }
        let now = moved();
        if now == seen {
            return Err(Failure::Refused(format!(
                "the separation made no progress for {} s",
                limit.as_secs()
            )));
        }
        seen = now;
    }
}

async fn attempt<E, R, F>(executor: &E, run: &mut R, index: usize) -> Result<Vec<i16>, Failure>
where
    E: Executor,
    R: FnMut(usize) -> F,
    F: Future<Output = Result<Vec<i16>, Failure>>,
{
    for _ in 0..ATTEMPTS {
        if !executor.wait_present(EXECUTOR_WAIT).await {
            return Err(Failure::Refused(NO_EXECUTOR.to_owned()));
        }
        match run(index).await {
            Err(Failure::ExecutorAbsent | Failure::ExecutorLost) => {}
            done => return done,
        }
    }
    Err(Failure::Refused(LOST_AGAIN.to_owned()))
}

async fn each_run<E, R, F>(
    executor: &E,
    (count, run): (usize, &mut R),
    separated: &Separated,
) -> Result<(), Failure>
where
    E: Executor,
    R: FnMut(usize) -> F,
    F: Future<Output = Result<Vec<i16>, Failure>>,
{
    for index in 0..count {
        let voice = attempt(executor, run, index).await?;
        separated
            .send((index, voice))
            .map_err(|_| Failure::Refused(NOBODY_KEEPS.to_owned()))?;
    }
    Ok(())
}

async fn separate_runs<E, R, F>(
    executor: &E,
    (count, mut run): (usize, R),
    separated: &Separated,
) -> Result<(), Failure>
where
    E: Executor,
    R: FnMut(usize) -> F,
    F: Future<Output = Result<Vec<i16>, Failure>>,
{
    let ran = each_run(executor, (count, &mut run), separated).await;
    executor.reload();
    ran
}

async fn separate_take(
    context: &AnalysisContext,
    area: &Path,
    take: TakeSound<'_>,
    separated: &Separated,
) -> Result<(), Failure> {
    let cached = VOCALS.cached(&context.pins.separation.model, &context.models_path);
    let fetched = ensure_files(context, &|_| {}, &cached).await?;
    let models = fetched.as_slice();
    let _turn = context.turn.lock().await;
    let rate = take.sample_rate;
    let run = |index: usize| {
        let found = take.runs.get(index).copied();
        async move {
            let sound = found.ok_or_else(|| Failure::Refused(NO_RUN.to_owned()))?;
            separate_run(context, area, (sound, rate), models).await
        }
    };
    let ran = separate_runs(context.host.as_ref(), (take.runs.len(), run), separated).await;
    let _ = fs::remove_dir_all(area).await;
    ran
}

async fn write_mixture(area: &Path, mixture: &[f32]) -> Result<PathBuf, Failure> {
    let _ = fs::remove_dir_all(area).await;
    fs::create_dir_all(area)
        .await
        .map_err(|error| Failure::from(error.to_string()))?;
    let path = area.join(MIXTURE_NAME);
    let bytes: Vec<u8> = mixture
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect();
    fs::write(&path, bytes)
        .await
        .map_err(|error| Failure::from(error.to_string()))?;
    Ok(path)
}

fn open_sink(area: &Path, attempt: &str, frames: usize) -> Result<Arc<SeparationSink>, Failure> {
    let stems: Vec<SinkStem> = STEMS
        .into_iter()
        .map(|name| SinkStem {
            name,
            raw: area.join(format!("{name}.raw")),
        })
        .collect();
    Ok(Arc::new(SeparationSink::create(SinkOptions {
        attempt: attempt.to_owned(),
        directory: CheckpointDir::create(area.join(UNITS)),
        checkpoint: None,
        stems,
        frames: u64::try_from(frames).map_err(|error| Failure::from(error.to_string()))?,
        cursor: SinkCursor {
            next_unit: 0,
            frames: 0,
        },
        unit_count: Arc::new(AtomicU32::new(0)),
    })))
}

struct RunJob<'a> {
    attempt: &'a str,
    mixture: &'a Path,
    frames: usize,
    models: &'a Models,
}

async fn run_job(
    context: &AnalysisContext,
    session: &ExecutorSession,
    job: RunJob<'_>,
) -> Result<(), Failure> {
    session.wait_ready().await?;
    let pin = &context.pins.separation;
    let request = json!({
        "attemptUrl": session.attempt_url(job.attempt),
        "sampleRate": pin.model.sample_rate,
        "graph": pin.graph,
        "vocalsModelUrl": session
            .register_file(&cached_model(job.models, &pin.model.file(MODEL)?.name)?)
            .await?,
        "vocalsModelDataUrl": session
            .register_file(&cached_model(job.models, &pin.model.file(MODEL_DATA)?.name)?)
            .await?,
        "vocalsModelDataPath": pin.model.file(MODEL_DATA)?.name,
        "mixture": {
            "url": session.register_file(job.mixture).await?,
            "frames": job.frames,
        },
    });
    session.send_job(API_NAME, &request)?.wait().await?;
    Ok(())
}

async fn read_voice(area: &Path) -> Result<Vec<Vec<u8>>, Failure> {
    let mut voice = Vec::with_capacity(VOICE.len());
    for name in VOICE {
        voice.push(
            fs::read(area.join(format!("{name}.raw")))
                .await
                .map_err(|error| Failure::from(error.to_string()))?,
        );
    }
    Ok(voice)
}

async fn separate_run(
    context: &AnalysisContext,
    area: &Path,
    (take, sample_rate): (&[i16], u32),
    models: &Models,
) -> Result<Vec<i16>, Failure> {
    let model_rate = context.pins.separation.model.sample_rate;
    let sung = take.to_vec();
    let into_model = SampleRates {
        input: sample_rate,
        output: model_rate,
    };
    let mixture = below_normal(THREAD, move || mixture_of(&sung, into_model)).await??;
    let frames = mixture.len() / STEREO;
    let mixture_path = write_mixture(area, &mixture).await?;
    let attempt = Uuid::new_v4().to_string();
    let sink = open_sink(area, &attempt, frames)?;
    let phases = Arc::new(AtomicU64::new(0));
    let reported = Arc::clone(&phases);
    let session = context.host.open(ExecutorSessionOptions {
        label: LABEL.to_owned(),
        require_shader_f16: true,
        on_phase: Arc::new(move |_| {
            reported.fetch_add(1, Ordering::Relaxed);
        }),
        units: Some(Arc::clone(&sink) as Arc<dyn UnitSession>),
    });
    let job = RunJob {
        attempt: &attempt,
        mixture: &mixture_path,
        frames,
        models,
    };
    let moved = || phases.load(Ordering::Relaxed) + sink.cursor().map_or(0, |cursor| cursor.frames);
    unstuck(run_job(context, &session, job), moved, STEP_IDLE_LIMIT).await?;
    drop(session);
    if usize::try_from(sink.cursor()?.frames).ok() != Some(frames) {
        return Err(Failure::Refused(UNFINISHED.to_owned()));
    }
    let stems = read_voice(area).await?;
    let into_take = SampleRates {
        input: model_rate,
        output: sample_rate,
    };
    let length = take.len();
    Ok(below_normal(THREAD, move || voice_of(&stems, into_take, length)).await??)
}

#[cfg(test)]
mod tests {
    use std::{
        future::{pending, ready},
        sync::{
            Arc,
            atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use musetric_dsp::resample::SampleRates;
    use musetric_gpu::ExecutorSessionOptions;
    use serde_json::json;
    use tokio::{
        sync::{Notify, mpsc::unbounded_channel},
        time::{sleep, timeout},
    };

    use super::{
        EXECUTOR_WAIT, Executor, FULL_SCALE, Failure, mixture_of, separate_runs, to_sample,
        unstuck, voice_of,
    };
    use crate::test_workspace::{FakePage, Workspace};

    const LIMIT: Duration = Duration::from_mins(10);

    struct Page {
        present: AtomicBool,
        reloads: AtomicUsize,
        arrived: Notify,
    }

    impl Page {
        fn create(present: bool) -> Arc<Self> {
            Arc::new(Self {
                present: AtomicBool::new(present),
                reloads: AtomicUsize::new(0),
                arrived: Notify::new(),
            })
        }

        fn lose_once(
            self: &Arc<Self>,
            tries: &AtomicUsize,
            index: usize,
        ) -> Result<Vec<i16>, Failure> {
            if tries.fetch_add(1, Ordering::SeqCst) > 0 {
                return Ok(voice_for(index));
            }
            self.come_back_later();
            Err(Failure::ExecutorLost)
        }

        fn come_back_later(self: &Arc<Self>) {
            self.present.store(false, Ordering::SeqCst);
            let page = Arc::clone(self);
            tokio::spawn(async move {
                sleep(Duration::from_secs(5)).await;
                page.present.store(true, Ordering::SeqCst);
                page.arrived.notify_one();
            });
        }
    }

    impl Executor for Page {
        async fn wait_present(&self, limit: Duration) -> bool {
            let arrival = self.arrived.notified();
            self.present.load(Ordering::SeqCst) || timeout(limit, arrival).await.is_ok()
        }

        fn reload(&self) {
            self.reloads.fetch_add(1, Ordering::SeqCst);
            self.present.store(false, Ordering::SeqCst);
        }
    }

    fn voice_for(index: usize) -> Vec<i16> {
        vec![i16::try_from(index).expect("the index should fit"); 4]
    }

    fn kept_voice(reloads: usize, index: usize) -> Vec<i16> {
        assert_eq!(reloads, 0, "the executor stays for every run");
        voice_for(index)
    }

    async fn move_for(moved: &AtomicU64, beats: usize) -> Result<(), Failure> {
        for _ in 0..beats {
            sleep(LIMIT / 2).await;
            moved.fetch_add(1, Ordering::SeqCst);
        }
        Ok(())
    }

    #[tokio::test]
    async fn separates_every_run_of_a_take_before_it_reloads_the_executor_once() {
        let page = Page::create(true);
        let (sender, mut separated) = unbounded_channel();
        let run = |index: usize| ready(Ok(kept_voice(page.reloads.load(Ordering::SeqCst), index)));

        separate_runs(page.as_ref(), (2, run), &sender)
            .await
            .expect("the take should be separated");
        drop(sender);

        let mut voices = Vec::new();
        while let Some(voice) = separated.recv().await {
            voices.push(voice);
        }
        assert_eq!(voices, [(0, voice_for(0)), (1, voice_for(1))]);
        assert_eq!(page.reloads.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn waits_for_the_executor_to_come_back_when_a_run_loses_it() {
        let page = Page::create(true);
        let tries = AtomicUsize::new(0);
        let (sender, mut separated) = unbounded_channel();
        let run = |index: usize| ready(page.lose_once(&tries, index));

        separate_runs(page.as_ref(), (2, run), &sender)
            .await
            .expect("the take should be separated once the executor is back");
        drop(sender);

        assert_eq!(separated.recv().await, Some((0, voice_for(0))));
        assert_eq!(separated.recv().await, Some((1, voice_for(1))));
        assert_eq!(tries.load(Ordering::SeqCst), 3);
        assert_eq!(page.reloads.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn gives_up_when_no_executor_comes() {
        let page = Page::create(false);
        let (sender, _separated) = unbounded_channel();
        let run = |index: usize| ready(Ok(voice_for(index)));

        let waited = tokio::time::Instant::now();
        let failed = separate_runs(page.as_ref(), (1, run), &sender).await;

        assert!(matches!(failed, Err(Failure::Refused(_))));
        assert!(waited.elapsed() >= EXECUTOR_WAIT);
        assert_eq!(page.reloads.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn fails_a_separation_that_makes_no_progress() {
        let started = tokio::time::Instant::now();
        let stuck = unstuck(pending::<Result<(), Failure>>(), || 7, LIMIT).await;

        assert!(matches!(stuck, Err(Failure::Refused(_))));
        assert!(started.elapsed() < LIMIT * 2);
    }

    #[tokio::test]
    async fn reloads_the_page_of_a_run_that_makes_no_progress() {
        let workspace = Workspace::new();
        let host = workspace.start_executor().await;
        let mut page = FakePage::attach(&host).await;
        let session = host.open(ExecutorSessionOptions {
            label: "Stuck".to_owned(),
            require_shader_f16: true,
            on_phase: Arc::new(|_| {}),
            units: None,
        });
        session
            .wait_ready()
            .await
            .expect("the page should be ready");
        let ticket = session
            .send_job("musetricAiSeparate", &json!({}))
            .expect("the job should be sent");

        let waited = async { Ok(ticket.wait().await?) };
        let stuck = unstuck(waited, || 0, Duration::from_millis(200)).await;
        drop(session);

        assert!(matches!(stuck, Err(Failure::Refused(_))));
        assert_eq!(page.heard_until_closed().await, ["job", "reload"]);
        host.close().await;
    }

    #[tokio::test(start_paused = true)]
    async fn lets_a_long_separation_finish_while_it_moves() {
        let moved = AtomicU64::new(0);

        let finished = unstuck(move_for(&moved, 8), || moved.load(Ordering::SeqCst), LIMIT).await;

        assert!(finished.is_ok());
    }

    const DOWN: SampleRates = SampleRates {
        input: 48_000,
        output: 44_100,
    };
    const UP: SampleRates = SampleRates {
        input: 44_100,
        output: 48_000,
    };

    #[expect(
        clippy::cast_precision_loss,
        reason = "the index of a sample stays far below 2^24"
    )]
    fn tone(length: usize, rate: f32) -> Vec<f32> {
        (0..length)
            .map(|index| 0.25 * libm::sinf(std::f32::consts::TAU * 440.0 * index as f32 / rate))
            .collect()
    }

    fn bytes(stereo: &[f32]) -> Vec<u8> {
        stereo
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect()
    }

    #[test]
    fn gives_the_model_the_take_in_both_channels_at_its_rate() {
        let take: Vec<i16> = tone(48_000, 48_000.0).into_iter().map(to_sample).collect();
        let mixture = mixture_of(&take, DOWN).expect("the take resamples");
        assert_eq!(mixture.len(), 2 * 44_100);
        assert!(
            mixture
                .as_chunks::<2>()
                .0
                .iter()
                .all(|[left, right]| left.to_bits() == right.to_bits())
        );
        let peak = mixture
            .iter()
            .fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
        assert!((peak - 0.25).abs() < 0.01, "the level holds: {peak}");
    }

    #[test]
    fn keeps_the_lead_and_the_backing_as_the_voice_at_the_takes_rate_and_length() {
        let lead: Vec<f32> = tone(44_100, 44_100.0)
            .into_iter()
            .flat_map(|sample| [sample, sample])
            .collect();
        let backing: Vec<f32> = lead.iter().map(|sample| sample * 0.5).collect();
        let voice =
            voice_of(&[bytes(&lead), bytes(&backing)], UP, 48_010).expect("the voice resamples");
        assert_eq!(voice.len(), 48_010);
        let peak = voice[1_000..47_000]
            .iter()
            .fold(0_i16, |peak, sample| peak.max(sample.saturating_abs()));
        let expected = 0.375 * FULL_SCALE;
        assert!(
            (f32::from(peak) - expected).abs() < expected * 0.02,
            "the voice is the lead with the backing: {peak}"
        );
        assert!(voice[48_000..].iter().all(|sample| *sample == 0));
    }
}
