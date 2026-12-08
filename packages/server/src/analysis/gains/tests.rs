use musetric_db::{MasterType, StemLoudness};
use musetric_dsp::loudness::Loudness;

use super::{source_gain, source_loudness_at};

const LOOSE: f64 = 1e-9;

fn source(integrated_lufs: f64, true_peak_db: f64) -> StemLoudness {
    StemLoudness {
        stem: MasterType::Source,
        integrated_lufs,
        true_peak_db,
        p95_rms_db: None,
    }
}

fn assert_gain(integrated_lufs: f64, true_peak_db: f64, expected: f64) {
    let gain = source_gain(&source(integrated_lufs, true_peak_db));
    assert!(
        (gain - expected).abs() < LOOSE,
        "{integrated_lufs} LUFS, {true_peak_db} dBTP: {gain} dB, not {expected} dB"
    );
}

#[test]
fn brings_a_loud_song_down_to_14_lufs() {
    assert_gain(-7.27, -0.1, -6.73);
}

#[test]
fn raises_a_quiet_song_to_14_lufs_when_its_peaks_allow() {
    assert_gain(-20.0, -8.0, 6.0);
}

#[test]
fn raises_a_quiet_song_no_further_than_its_peaks_allow() {
    assert_gain(-20.0, -3.0, 2.0);
}

#[test]
fn keeps_the_gain_within_its_bounds() {
    assert_gain(0.0, 0.0, -12.0);
    assert_gain(-40.0, -30.0, 18.0);
}

fn played_by_stems_at_half_the_song(integrated_lufs: f64, true_peak_db: f64) -> (f64, f64) {
    let half = 20.0 * libm::log10(0.5);
    let measured = Loudness {
        integrated_loudness_db: integrated_lufs,
        true_peak_db,
    };
    let gain = source_gain(&source_loudness_at(measured, 0.5));
    (integrated_lufs + half + gain, true_peak_db + half + gain)
}

#[test]
fn plays_stems_stored_under_the_song_at_14_lufs() {
    let (played_lufs, _) = played_by_stems_at_half_the_song(-8.0, -0.2);
    assert!((played_lufs + 14.0).abs() < LOOSE, "{played_lufs} LUFS");
}

#[test]
fn keeps_stems_stored_under_the_song_at_a_true_peak_of_minus_1_dbtp() {
    let (_, played_peak_db) = played_by_stems_at_half_the_song(-20.0, -3.0);
    assert!(
        (played_peak_db + 1.0).abs() < LOOSE,
        "{played_peak_db} dBTP"
    );
}
