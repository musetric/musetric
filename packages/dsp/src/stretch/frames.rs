use rustfft::num_complex::Complex32;

use crate::stretch::{
    block_clock::Entry,
    fourier::{HalfBinFft, fast_real_size_above},
    placement::Reading,
    strokes::Heard,
    window::kaiser,
};

const ALMOST_ZERO: f32 = 1e-30;

pub(crate) struct Stft {
    channels: usize,
    block: usize,
    fft_size: usize,
    interval: usize,
    offset: usize,
    input_length: usize,
    input: Vec<f32>,
    input_position: usize,
    captured: Vec<f32>,
    output_length: usize,
    output: Vec<f32>,
    window_products: Vec<f32>,
    output_position: usize,
    synthesis_position: usize,
    spectrum: Vec<Complex32>,
    time: Vec<f32>,
    window: Vec<f32>,
    window_square: Vec<f32>,
    read_window: Vec<f32>,
    part_window: Vec<f32>,
    part_square: Vec<f32>,
    part: bool,
    reading: Reading,
    fft: HalfBinFft,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "fft sizes are far below the f32 mantissa"
)]
fn to_float(value: usize) -> f32 {
    value as f32
}

fn add(target: &mut [f32], source: &[f32]) {
    for (sum, value) in target.iter_mut().zip(source) {
        *sum += value;
    }
}

#[derive(Clone, Copy)]
struct Weighted<'part> {
    samples: &'part [f32],
    weights: &'part [f32],
    sign: f32,
}

impl Weighted<'_> {
    fn write_to(self, target: &mut [f32]) {
        for ((sample, value), weight) in target.iter_mut().zip(self.samples).zip(self.weights) {
            *sample = value * (weight * self.sign);
        }
    }

    fn add_to(self, target: &mut [f32]) {
        for ((sample, value), weight) in target.iter_mut().zip(self.samples).zip(self.weights) {
            *sample += value * (weight * self.sign);
        }
    }

    fn add_to_ring(self, ring: &mut [f32], position: usize) {
        let before_turn = self.samples.len().min(ring.len() - position);
        let (first_samples, rest_samples) = self.samples.split_at(before_turn);
        let (first_weights, rest_weights) = self.weights.split_at(before_turn);
        Self {
            samples: first_samples,
            weights: first_weights,
            sign: self.sign,
        }
        .add_to(&mut ring[position..]);
        Self {
            samples: rest_samples,
            weights: rest_weights,
            sign: self.sign,
        }
        .add_to(ring);
    }
}

impl Stft {
    pub(crate) fn new(channels: usize, block: usize, interval: usize) -> Self {
        let fft_size = fast_real_size_above(block.div_ceil(2)) * 2;
        let input_length = block + 2 * interval + 1;
        let output_length = block + interval;
        let window = kaiser(block, interval);
        let scale = to_float(fft_size);
        Self {
            channels,
            block,
            fft_size,
            interval,
            offset: block / 2,
            input_length,
            input: vec![0.0; input_length * channels],
            input_position: block,
            captured: vec![0.0; (block + 3 * interval) * channels],
            output_length,
            output: vec![0.0; output_length * channels],
            window_products: vec![0.0; output_length],
            output_position: 0,
            synthesis_position: 0,
            spectrum: vec![Complex32::default(); fft_size / 2 * channels],
            time: vec![0.0; fft_size],
            window_square: window
                .iter()
                .map(|weight| weight * weight * scale)
                .collect(),
            window,
            read_window: vec![0.0; block],
            part_window: vec![0.0; block],
            part_square: vec![0.0; block],
            part: false,
            reading: Reading::WHOLE,
            fft: HalfBinFft::new(fft_size),
        }
    }

    pub(crate) const fn block(&self) -> usize {
        self.block
    }

    pub(crate) const fn interval(&self) -> usize {
        self.interval
    }

    pub(crate) const fn history(&self) -> usize {
        self.block + 2 * self.interval
    }

    const fn captured_stride(&self) -> usize {
        self.history() + self.interval
    }

    pub(crate) const fn fft_size(&self) -> usize {
        self.fft_size
    }

    pub(crate) const fn bands(&self) -> usize {
        self.fft_size / 2
    }

    pub(crate) const fn analysis_latency(&self) -> usize {
        self.block - self.offset
    }

    pub(crate) const fn synthesis_latency(&self) -> usize {
        self.offset
    }

    pub(crate) fn band_to_frequency(&self, band: f32) -> f32 {
        (band + 0.5) / to_float(self.fft_size)
    }

    pub(crate) fn frequency_to_band(&self, frequency: f32) -> f32 {
        frequency * to_float(self.fft_size) - 0.5
    }

    pub(crate) fn reset(&mut self, product_weight: f32) {
        self.clear(product_weight);
        self.move_output(self.interval);
    }

    pub(crate) fn sound_after_silence(&mut self) {
        self.window_products.fill(ALMOST_ZERO);
    }

    pub(crate) fn sound_on(&mut self, channel: usize, samples: &[f32]) {
        let ring = &mut self.output[channel * self.output_length..][..self.output_length];
        for ((sounding, sample), product) in ring.iter_mut().zip(samples).zip(&self.window_products)
        {
            *sounding = sample * product;
        }
    }

    pub(crate) fn clear(&mut self, product_weight: f32) {
        self.input_position = self.block;
        self.output_position = 0;
        self.synthesis_position = 0;
        self.input.fill(0.0);
        self.output.fill(0.0);
        self.spectrum.fill(Complex32::default());
        self.window_products.fill(0.0);
        self.part = false;
        self.reading = Reading::WHOLE;
        self.add_window_product();
        for index in (0..self.block - self.interval).rev() {
            self.window_products[index] += self.window_products[index + self.interval];
        }
        for product in &mut self.window_products {
            *product = *product * product_weight + ALMOST_ZERO;
        }
    }

    const fn input_spans(&self, offset: usize, count: usize) -> [(usize, usize); 2] {
        let begin = (self.input_position + offset) % self.input_length;
        let first = if count < self.input_length - begin {
            count
        } else {
            self.input_length - begin
        };
        [(begin, first), (0, count - first)]
    }

    pub(crate) fn write_input(&mut self, channel: usize, offset: usize, values: &[f32]) {
        let [(begin, first), (_, rest)] = self.input_spans(offset, values.len());
        let ring = &mut self.input[channel * self.input_length..][..self.input_length];
        ring[begin..begin + first].copy_from_slice(&values[..first]);
        ring[..rest].copy_from_slice(&values[first..]);
    }

    pub(crate) fn clear_input(&mut self, channel: usize, offset: usize, count: usize) {
        let [(begin, first), (_, rest)] = self.input_spans(offset, count);
        let ring = &mut self.input[channel * self.input_length..][..self.input_length];
        ring[begin..begin + first].fill(0.0);
        ring[..rest].fill(0.0);
    }

    pub(crate) fn move_input(&mut self, samples: usize) {
        self.input_position = (self.input_position + samples) % self.input_length;
    }

    pub(crate) fn read_output(&self, channel: usize, offset: usize, target: &mut [f32]) {
        let start = channel * self.output_length;
        for (index, value) in target.iter_mut().enumerate() {
            let position = (self.output_position + offset + index) % self.output_length;
            *value = self.output[start + position] / self.window_products[position];
        }
    }

    pub(crate) fn read_output_sample(&self, channel: usize) -> f32 {
        self.output[channel * self.output_length + self.output_position]
            / self.window_products[self.output_position]
    }

    pub(crate) fn move_output(&mut self, samples: usize) {
        for index in 0..samples {
            let position = (self.output_position + index) % self.output_length;
            for channel in 0..self.channels {
                self.output[channel * self.output_length + position] = 0.0;
            }
            self.window_products[position] = ALMOST_ZERO;
        }
        self.output_position = (self.output_position + samples) % self.output_length;
    }

    pub(crate) fn finish_output(&mut self) {
        let mut largest = 0.0_f32;
        for index in 0..self.block {
            let product =
                &mut self.window_products[(self.output_position + index) % self.output_length];
            largest = largest.max(*product);
            *product += largest - *product;
        }
    }

    pub(crate) fn spectrum(&self, channel: usize) -> &[Complex32] {
        let bands = self.bands();
        &self.spectrum[channel * bands..(channel + 1) * bands]
    }

    pub(crate) fn spectrum_mut(&mut self, channel: usize) -> &mut [Complex32] {
        let bands = self.bands();
        &mut self.spectrum[channel * bands..(channel + 1) * bands]
    }

    pub(crate) fn capture(&mut self) {
        let length = self.history();
        let stride = self.captured_stride();
        let begin = (self.input_position + self.input_length - length) % self.input_length;
        let before_turn = length.min(self.input_length - begin);
        for (target, ring) in self
            .captured
            .chunks_exact_mut(stride)
            .zip(self.input.chunks_exact(self.input_length))
        {
            let (first, rest) = target[..length].split_at_mut(before_turn);
            first.copy_from_slice(&ring[begin..begin + before_turn]);
            rest.copy_from_slice(&ring[..length - before_turn]);
        }
    }

    pub(crate) fn heard(&self, end: i64) -> Heard<'_> {
        Heard {
            samples: &self.captured,
            stride: self.captured_stride(),
            frames: self.history(),
            end,
        }
    }

    pub(crate) fn enter(&mut self, entry: Entry, reading: Reading) {
        let Entry { delay, wait, .. } = entry;
        self.synthesis_position = (self.output_position + self.output_length + self.interval
            - delay)
            % self.output_length;
        let from = (delay + wait).saturating_sub(self.interval);
        self.reading = reading;
        self.part = from > 0 || !reading.is_whole(self.block);
        if self.part {
            self.enter_in_part(from, wait);
        }
    }

    fn enter_in_part(&mut self, from: usize, rise: usize) {
        let entering = self.part_window.iter_mut().zip(&mut self.part_square);
        let whole = self.window.iter().zip(&self.window_square);
        for (index, ((weight, square), (full, full_square))) in entering.zip(whole).enumerate() {
            let risen = index.saturating_sub(from);
            let share = if index < from {
                0.0
            } else if risen < rise {
                to_float(risen) / to_float(rise)
            } else {
                1.0
            };
            *weight = full * share;
            *square = full_square * share;
        }
        self.reading.cut(&mut self.part_window, 0);
        self.reading.cut(&mut self.part_square, 0);
    }

    fn cut_read_window(&mut self, samples_in_past: usize) {
        self.read_window.copy_from_slice(&self.window);
        self.reading.cut(&mut self.read_window, samples_in_past);
    }

    pub(crate) fn analyse(&mut self, channel: usize, samples_in_past: usize) {
        let bands = self.bands();
        let whole = self.reading.is_whole(self.block);
        if !whole {
            self.cut_read_window(samples_in_past);
        }
        let window = if whole {
            &self.window
        } else {
            &self.read_window
        };
        let natural = 2 * self.interval - samples_in_past;
        let start = natural.saturating_add_signed(self.reading.shift);
        let captured = &self.captured[channel * self.captured_stride()..][start..][..self.block];
        let (early, late) = captured.split_at(self.offset);
        let (early_weights, late_weights) = window.split_at(self.offset);
        let early_start = self.fft_size - self.offset;
        Weighted {
            samples: late,
            weights: late_weights,
            sign: 1.0,
        }
        .write_to(&mut self.time);
        self.time[self.block - self.offset..early_start].fill(0.0);
        Weighted {
            samples: early,
            weights: early_weights,
            sign: -1.0,
        }
        .write_to(&mut self.time[early_start..]);
        self.fft.forward(
            &self.time,
            &mut self.spectrum[channel * bands..(channel + 1) * bands],
        );
    }

    pub(crate) fn synthesise(&mut self, channel: usize) {
        let bands = self.bands();
        self.fft.inverse(
            &self.spectrum[channel * bands..(channel + 1) * bands],
            &mut self.time,
        );
        let window = if self.part {
            &self.part_window
        } else {
            &self.window
        };
        let (early_weights, late_weights) = window.split_at(self.offset);
        let ring = &mut self.output[channel * self.output_length..][..self.output_length];
        Weighted {
            samples: &self.time[self.fft_size - self.offset..],
            weights: early_weights,
            sign: -1.0,
        }
        .add_to_ring(ring, self.synthesis_position);
        Weighted {
            samples: &self.time[..self.block - self.offset],
            weights: late_weights,
            sign: 1.0,
        }
        .add_to_ring(
            ring,
            (self.synthesis_position + self.offset) % self.output_length,
        );
    }

    pub(crate) fn add_window_product(&mut self) {
        let square = if self.part {
            &self.part_square
        } else {
            &self.window_square
        };
        let (before_turn, after_turn) =
            square.split_at(self.block.min(self.output_length - self.synthesis_position));
        add(
            &mut self.window_products[self.synthesis_position..],
            before_turn,
        );
        add(&mut self.window_products, after_turn);
    }
}
