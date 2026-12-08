use musetric_db::{MasterType, StemLoudness};

use super::source_gain;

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
