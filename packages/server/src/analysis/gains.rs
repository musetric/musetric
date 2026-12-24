use musetric_db::{MasterType, StemLoudness};
use musetric_dsp::loudness::{LeadVisualLoudness, Loudness};

#[cfg(test)]
mod tests;

const SOURCE_TARGET_LUFS: f64 = -14.0;
const SOURCE_TRUE_PEAK_CEILING_DB: f64 = -1.0;
const SOURCE_GAIN_MINIMUM_DB: f64 = -12.0;
const SOURCE_GAIN_MAXIMUM_DB: f64 = 18.0;

const PRACTICE_VOCAL_RATIO_DB: f64 = 5.0;
const SILENT_STEM_LUFS: f64 = -40.0;
const STEM_GAIN_MINIMUM_DB: f64 = -12.0;
const STEM_GAIN_MAXIMUM_DB: f64 = 12.0;

const LEAD_VISUAL_TARGET_P95_RMS_DB: f64 = -22.0;
const LEAD_VISUAL_PEAK_CEILING_DB: f64 = 3.0;
const LEAD_VISUAL_GAIN_MINIMUM_DB: f64 = -12.0;
const LEAD_VISUAL_GAIN_MAXIMUM_DB: f64 = 48.0;

pub(crate) fn plain_loudness(stem: MasterType, loudness: Loudness) -> StemLoudness {
    StemLoudness {
        stem,
        integrated_lufs: loudness.integrated_loudness_db,
        true_peak_db: loudness.true_peak_db,
        p95_rms_db: None,
    }
}

pub(crate) fn source_loudness_at(loudness: Loudness, stems_scale: f64) -> StemLoudness {
    let shift = 20.0 * libm::log10(stems_scale);
    StemLoudness {
        stem: MasterType::Source,
        integrated_lufs: loudness.integrated_loudness_db + shift,
        true_peak_db: loudness.true_peak_db + shift,
        p95_rms_db: None,
    }
}

pub(crate) fn lead_loudness(measured: &LeadVisualLoudness) -> StemLoudness {
    StemLoudness {
        stem: MasterType::Lead,
        integrated_lufs: measured.loudness.integrated_loudness_db,
        true_peak_db: measured.loudness.true_peak_db,
        p95_rms_db: Some(measured.p95_rms_db),
    }
}

pub(crate) struct Gains {
    pub(crate) source: f64,
    pub(crate) lead_loudness: Option<f64>,
    pub(crate) lead_spectrogram: f64,
    pub(crate) lead: f64,
    pub(crate) backing: f64,
    pub(crate) instrumental: f64,
}

pub(crate) fn read_gains(measured: &[StemLoudness]) -> Option<Gains> {
    let find = |stem: MasterType| measured.iter().find(|row| row.stem == stem);
    let source = find(MasterType::Source)?;
    let lead = find(MasterType::Lead)?;
    let backing = find(MasterType::Backing)?;
    let instrumental = find(MasterType::Instrumental)?;
    let source_gain_db = source_gain(source);
    let practice = practice_gains(source_gain_db, lead, backing, instrumental);
    Some(Gains {
        source: source_gain_db,
        lead_loudness: (lead.integrated_lufs >= SILENT_STEM_LUFS)
            .then_some(lead.integrated_lufs + source_gain_db),
        lead_spectrogram: lead_spectrogram_gain(lead)?,
        lead: practice.lead,
        backing: practice.backing,
        instrumental: practice.instrumental,
    })
}

fn source_gain(source: &StemLoudness) -> f64 {
    let wanted = (SOURCE_TARGET_LUFS - source.integrated_lufs)
        .min(SOURCE_TRUE_PEAK_CEILING_DB - source.true_peak_db);
    wanted.clamp(SOURCE_GAIN_MINIMUM_DB, SOURCE_GAIN_MAXIMUM_DB)
}

fn lead_spectrogram_gain(lead: &StemLoudness) -> Option<f64> {
    let wanted = (LEAD_VISUAL_TARGET_P95_RMS_DB - lead.p95_rms_db?)
        .clamp(LEAD_VISUAL_GAIN_MINIMUM_DB, LEAD_VISUAL_GAIN_MAXIMUM_DB);
    Some(wanted.min(LEAD_VISUAL_PEAK_CEILING_DB - lead.true_peak_db))
}

struct PracticeGains {
    lead: f64,
    backing: f64,
    instrumental: f64,
}

fn practice_gains(
    source_gain_db: f64,
    lead: &StemLoudness,
    backing: &StemLoudness,
    instrumental: &StemLoudness,
) -> PracticeGains {
    if lead.integrated_lufs < SILENT_STEM_LUFS {
        return PracticeGains {
            lead: source_gain_db,
            backing: source_gain_db,
            instrumental: source_gain_db,
        };
    }
    let backing_target_lufs = SOURCE_TARGET_LUFS - PRACTICE_VOCAL_RATIO_DB;
    PracticeGains {
        lead: stem_gain(SOURCE_TARGET_LUFS - lead.integrated_lufs),
        backing: stem_gain(backing_target_lufs - backing.integrated_lufs),
        instrumental: stem_gain(backing_target_lufs - instrumental.integrated_lufs),
    }
}

fn stem_gain(wanted: f64) -> f64 {
    wanted.clamp(STEM_GAIN_MINIMUM_DB, STEM_GAIN_MAXIMUM_DB)
}
