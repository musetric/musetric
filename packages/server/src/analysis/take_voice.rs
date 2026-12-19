use std::{
    path::Path,
    sync::{Arc, atomic::AtomicU32},
};

use musetric_db::BoxedError;
use musetric_dsp::resample::{Conversion, SampleRates};
use musetric_gpu::{ExecutorSessionOptions, UnitSession};
use serde_json::json;
use tokio::fs;
use uuid::Uuid;

use crate::{
    analysis::{
        AnalysisContext,
        browser::{Failure, ensure_files, require_executor},
        models::VOCALS,
        separation::API_NAME,
        separation_sink::{SeparationSink, SinkCursor, SinkOptions, SinkStem},
        stage_attempt::cached_model,
    },
    checkpoint::CheckpointDir,
    realtime::{Separation, Separator},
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
    fn separate<'a>(&'a self, area: &'a Path, take: &'a [i16], sample_rate: u32) -> Separation<'a> {
        Box::pin(async move {
            separate_voice(self, area, (take, sample_rate))
                .await
                .map_err(|failure| match failure {
                    Failure::Refused(reason) => reason.into(),
                    Failure::ExecutorAbsent => "the executor is absent".into(),
                    Failure::ExecutorLost => "the executor was lost".into(),
                })
        })
    }
}

async fn separate_voice(
    context: &AnalysisContext,
    area: &Path,
    take: (&[i16], u32),
) -> Result<Vec<i16>, Failure> {
    let _turn = context.turn.lock().await;
    let separated = separate_in_turn(context, area, take).await;
    context.host.reload_executor();
    let _ = fs::remove_dir_all(area).await;
    separated
}

async fn separate_in_turn(
    context: &AnalysisContext,
    area: &Path,
    (take, sample_rate): (&[i16], u32),
) -> Result<Vec<i16>, Failure> {
    let pin = &context.pins.separation;
    let cached = VOCALS.cached(&pin.model, &context.models_path);
    let models = ensure_files(context, &|_| {}, &cached).await?;
    require_executor(context)?;
    let model_rate = pin.model.sample_rate;
    let mixture = mixture_of(
        take,
        SampleRates {
            input: sample_rate,
            output: model_rate,
        },
    )?;
    let frames = mixture.len() / STEREO;
    let _ = fs::remove_dir_all(area).await;
    fs::create_dir_all(area)
        .await
        .map_err(|error| Failure::from(error.to_string()))?;
    let mixture_path = area.join(MIXTURE_NAME);
    let bytes: Vec<u8> = mixture
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect();
    fs::write(&mixture_path, bytes)
        .await
        .map_err(|error| Failure::from(error.to_string()))?;
    let attempt = Uuid::new_v4().to_string();
    let stems: Vec<SinkStem> = STEMS
        .into_iter()
        .map(|name| SinkStem {
            name,
            raw: area.join(format!("{name}.raw")),
        })
        .collect();
    let sink = Arc::new(SeparationSink::create(SinkOptions {
        attempt: attempt.clone(),
        directory: CheckpointDir::create(area.join(UNITS)),
        checkpoint: None,
        stems,
        frames: u64::try_from(frames).map_err(|error| Failure::from(error.to_string()))?,
        cursor: SinkCursor {
            next_unit: 0,
            frames: 0,
        },
        unit_count: Arc::new(AtomicU32::new(0)),
    }));
    let session = context.host.open(ExecutorSessionOptions {
        label: LABEL.to_owned(),
        require_shader_f16: true,
        on_phase: Arc::new(|_| {}),
        units: Some(Arc::clone(&sink) as Arc<dyn UnitSession>),
    });
    session.wait_ready().await?;
    let request = json!({
        "attemptUrl": session.attempt_url(&attempt),
        "sampleRate": model_rate,
        "graph": pin.graph,
        "vocalsModelUrl": session
            .register_file(&cached_model(&models, &pin.model.file(MODEL)?.name)?)
            .await?,
        "vocalsModelDataUrl": session
            .register_file(&cached_model(&models, &pin.model.file(MODEL_DATA)?.name)?)
            .await?,
        "vocalsModelDataPath": pin.model.file(MODEL_DATA)?.name,
        "mixture": {
            "url": session.register_file(&mixture_path).await?,
            "frames": frames,
        },
    });
    session.send_job(API_NAME, &request)?.wait().await?;
    drop(session);
    if usize::try_from(sink.cursor()?.frames).ok() != Some(frames) {
        return Err(Failure::Refused(UNFINISHED.to_owned()));
    }
    let mut voice = Vec::with_capacity(VOICE.len());
    for name in VOICE {
        voice.push(
            fs::read(area.join(format!("{name}.raw")))
                .await
                .map_err(|error| Failure::from(error.to_string()))?,
        );
    }
    let rates = SampleRates {
        input: model_rate,
        output: sample_rate,
    };
    Ok(voice_of(&voice, rates, take.len())?)
}

#[cfg(test)]
mod tests {
    use musetric_dsp::resample::SampleRates;

    use super::{FULL_SCALE, mixture_of, to_sample, voice_of};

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
