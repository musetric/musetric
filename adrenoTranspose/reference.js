export const createNoise = (length, seed) => {
  const noise = new Float32Array(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    noise[index] = state / 2 ** 31;
  }
  return noise;
};

const createTransform = (size) => {
  const levels = Math.log2(size);
  const reversed = Uint32Array.from({ length: size }, (_, index) => {
    let turned = 0;
    for (let level = 0; level < levels; level += 1)
      turned |= ((index >> level) & 1) << (levels - 1 - level);
    return turned;
  });
  const cosines = Float64Array.from({ length: size / 2 }, (_, index) =>
    Math.cos((2 * Math.PI * index) / size),
  );
  const sines = Float64Array.from({ length: size / 2 }, (_, index) =>
    Math.sin((2 * Math.PI * index) / size),
  );
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  const run = () => {
    for (let half = 1; half < size; half *= 2) {
      const step = size / (2 * half);
      for (let start = 0; start < size; start += 2 * half) {
        for (let offset = 0; offset < half; offset += 1) {
          const low = start + offset;
          const high = low + half;
          const cosine = cosines[offset * step];
          const sine = -sines[offset * step];
          const x = real[high] * cosine - imag[high] * sine;
          const y = real[high] * sine + imag[high] * cosine;
          real[high] = real[low] - x;
          imag[high] = imag[low] - y;
          real[low] += x;
          imag[low] += y;
        }
      }
    }
  };
  return { reversed, real, imag, run };
};

export const createSpectra = (waves, size) => {
  const { reversed, real, imag, run } = createTransform(size);
  const windows = waves.length / size;
  const spectra = new Float32Array(windows * (size + 2));
  for (let window = 0; window < windows; window += 1) {
    imag.fill(0);
    for (let index = 0; index < size; index += 1)
      real[reversed[index]] = waves[window * size + index];
    run();
    for (let bin = 0; bin <= size / 2; bin += 1) {
      spectra[window * (size + 2) + 2 * bin] = real[bin];
      spectra[window * (size + 2) + 2 * bin + 1] = imag[bin];
    }
  }
  return spectra;
};

export const createCorrelations = (spectra, size) => {
  const { reversed, real, imag, run } = createTransform(size);
  const windows = spectra.length / (size + 2);
  const waves = new Float32Array(spectra.length);
  for (let window = 0; window < windows; window += 1) {
    const start = window * (size + 2);
    imag.fill(0);
    for (let index = 0; index < size; index += 1) {
      const bin = Math.min(index, size - index);
      real[reversed[index]] =
        spectra[start + 2 * bin] ** 2 + spectra[start + 2 * bin + 1] ** 2;
    }
    run();
    for (let index = 0; index < size; index += 1)
      waves[start + index] = real[index] / size;
  }
  return waves;
};

export const createPitchSpectra = (signal, slots, settings) => {
  const { fftSize, spectrumBins, phaseBins, sampleRate, hop } = settings;
  const { levelOffsetDb, refineRangeDb, envelopeMinHalfBins } = settings;
  const count = slots.length / 4;
  const whitened = new Float32Array(count * spectrumBins);
  const frequencies = new Float32Array(count * phaseBins);
  const levels = new Float32Array(count);
  const sums = new Float64Array(spectrumBins + 1);
  const ratio = 2 ** settings.envelopeHalfOctaves - 1;
  const turn = 2 * Math.PI;
  for (let slot = 0; slot < count; slot += 1) {
    const start = slot * (fftSize + 2);
    const magnitude = (bin) =>
      Math.hypot(signal[start + 2 * bin], signal[start + 2 * bin + 1]);
    let power = 0;
    for (let bin = 0; bin < spectrumBins; bin += 1) {
      const value = magnitude(bin);
      sums[bin + 1] = sums[bin] + value;
      power += value * value;
    }
    const level = 3.01029996 * Math.log2(power + 1e-30) - levelOffsetDb;
    levels[slot] = level;
    for (let bin = 0; bin < spectrumBins; bin += 1) {
      const halfWidth = Math.max(bin * ratio, envelopeMinHalfBins);
      const low = Math.floor(Math.max(bin - halfWidth, 0));
      const high = Math.min(Math.floor(bin + halfWidth), spectrumBins - 1);
      const mean = (sums[high + 1] - sums[low]) / (high - low + 1);
      whitened[slot * spectrumBins + bin] =
        mean > 1e-20 ? magnitude(bin) / mean : 0;
    }
    const least = 2 ** ((level + levelOffsetDb - refineRangeDb) / 3.01029996);
    const predecessor = slots[slot * 4 + 2];
    for (let bin = 0; bin < phaseBins; bin += 1) {
      const x = signal[start + 2 * bin];
      const y = signal[start + 2 * bin + 1];
      let frequency = -1;
      if (predecessor >= 0 && x * x + y * y >= least) {
        const before = predecessor * (fftSize + 2) + 2 * bin;
        const u = signal[before];
        const v = signal[before + 1];
        const omega = (turn * bin) / fftSize;
        const moved = Math.atan2(y * u - x * v, x * u + y * v) - omega * hop;
        const deviation = moved - turn * Math.floor(moved / turn + 0.5);
        frequency = ((omega + deviation / hop) * sampleRate) / turn;
      }
      frequencies[slot * phaseBins + bin] = frequency;
    }
  }
  return { whitened, frequencies, levels };
};

const sung = { silence: 0.5, note: 3 };
export const createSong = (sampleRate, scale) => {
  const { silence, note } = sung;
  const samples = new Float32Array((3 * silence + 2 * note) * sampleRate);
  const frequencyAt = (seconds) => {
    const first = seconds - silence;
    const second = first - note - silence;
    if (first >= 0 && first < note) return 220 * scale;
    if (second >= 0 && second < note) return 130 * scale * 3 ** (second / note);
    return 0;
  };
  let phase = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const frequency = frequencyAt(index / sampleRate);
    phase += (2 * Math.PI * frequency) / sampleRate;
    if (frequency === 0) continue;
    for (let harmonic = 1; harmonic <= 8; harmonic += 1)
      samples[index] += (0.15 / harmonic) * Math.sin(harmonic * phase);
  }
  return { samples, frequencyAt };
};
