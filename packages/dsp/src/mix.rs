pub const PEAK_CEILING: f32 = 0.891_250_9;

pub fn limit_peak(mixed: &mut [f32]) {
    let peak = mixed
        .iter()
        .fold(0.0_f32, |peak, value| peak.max(value.abs()));
    if peak <= PEAK_CEILING {
        return;
    }
    amplify(mixed, PEAK_CEILING / peak);
}

pub fn amplify(samples: &mut [f32], gain: f32) {
    for sample in samples {
        *sample *= gain;
    }
}

#[must_use]
pub fn decibels_to_gain(decibels: f64) -> f64 {
    libm::pow(10.0, decibels / 20.0)
}

pub fn add_gained(target: &mut [f32], source: &[f32], gain: f32) {
    for (sum, sample) in target.iter_mut().zip(source) {
        *sum += *sample * gain;
    }
}
