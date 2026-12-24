use musetric_dsp::{
    loudness::{LeadLoudnessMeter, LeadVisualLoudness, Loudness, LoudnessMeter},
    loudness_blocks::LoudnessBlocks,
};

use crate::{
    BoxedError,
    pcm::{PcmRequest, PcmSource},
};

pub async fn analyze_loudness(
    source: &dyn PcmSource,
    request: PcmRequest<'_>,
) -> Result<Loudness, BoxedError> {
    let mut meter = LoudnessMeter::create(request.sample_rate)?;
    source
        .read_pcm(request, &mut |chunk| meter.push(chunk))
        .await?;
    meter.finish()
}

pub struct LeadLoudness {
    pub whole: LeadVisualLoudness,
    pub blocks: Vec<f64>,
}

pub async fn analyze_lead_loudness(
    source: &dyn PcmSource,
    request: PcmRequest<'_>,
) -> Result<LeadLoudness, BoxedError> {
    let mut meter = LeadLoudnessMeter::create(request.sample_rate)?;
    let mut blocks = LoudnessBlocks::create(request.sample_rate)?;
    let mut sink = |chunk: &[f32]| {
        meter.push(chunk);
        blocks.push(chunk);
    };
    source.read_pcm(request, &mut sink).await?;
    Ok(LeadLoudness {
        whole: meter.finish()?,
        blocks: blocks.finish()?,
    })
}
