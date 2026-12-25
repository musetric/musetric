import {
  createFftPackedStockhamR2c,
  createFftPackedTiledR2c,
  createIfftPackedStockhamC2r,
} from '@musetric/fft/gpu';
import { trackPitch } from '@musetric/spectrogram/gpu';
import { getMusetricWebGpuDevice } from '/packages/ai/src/runtime/webgpuDevice.js';
import { flushDynamicParams } from '/packages/spectrogram/src/common/dynamicUniform.js';
import { createPitchParamsCell } from '/packages/spectrogram/src/fundamentalFrequency/params.js';
import { createPitchPipelines } from '/packages/spectrogram/src/fundamentalFrequency/pipeline.js';
import { createPitchSettings } from '/packages/spectrogram/src/fundamentalFrequency/settings.es.js';
import {
  createExchange,
  createTranspose,
  exchangeLength,
  exchanges,
  lastExchanges,
  lastTransposes,
  places,
  transposes,
} from './exchange.js';
import {
  createCorrelations,
  createNoise,
  createPitchSpectra,
  createSong,
  createSpectra,
} from './reference.js';

const asked = new URLSearchParams(location.search);
const runs = Number(asked.get('runs') ?? 20);
const only = asked.get('only')?.split(',');
const planting = asked.has('plant');
const minutes = 20;
const hottest = 2;
const begun = performance.now();
const limits = {
  fourier: 1e-4,
  whitened: 1e-3,
  level: 1e-3,
  frequency: 0.05,
  cents: 20,
};

const shown = document.getElementById('told');
let sending = Promise.resolve();
const say = (text) => {
  const line = `${((performance.now() - begun) / 1000).toFixed(1).padStart(7)}  ${text.replaceAll(location.origin, '')}`;
  shown.textContent += `${line}\n`;
  window.scrollTo(0, document.body.scrollHeight);
  sending = sending
    .then(() =>
      fetch('/report?page=own', { method: 'POST', body: `${line}\n` }),
    )
    .catch(() => undefined);
};
class Stop extends Error {}
const faults = [];
const fault = (text) => {
  faults.push(text);
  say(`!! ${text}`);
};
window.addEventListener('error', (event) =>
  fault(`error of the page: ${event.message}`),
);
window.addEventListener('unhandledrejection', (event) =>
  fault(`unhandled: ${event.reason}`),
);
document.addEventListener('visibilitychange', () =>
  say(`the page is ${document.visibilityState}`),
);
const readHeat = async () => {
  const now = await fetch('/heat').then((response) => response.json());
  if (now.known && now.status >= hottest)
    throw new Stop(`thermal status ${now.status}`);
  return now.known
    ? `thermal status ${now.status}, skin ${now.skin ?? '?'}, battery ${now.battery ?? '?'} degrees`
    : `heat not known (${now.why})`;
};

let most;
let threads = [];
const createDevice = async () => {
  const { device } = await getMusetricWebGpuDevice();
  device.addEventListener('uncapturederror', (event) =>
    fault(`WebGPU: ${event.error.message.slice(0, 600)}`),
  );
  void device.lost.then((info) => fault(`the device is lost: ${info.message}`));
  const createPipeline = device.createComputePipeline.bind(device);
  device.createComputePipeline = (descriptor) => {
    const { compute } = descriptor;
    const constants = { ...compute.constants };
    if (constants.threadCount) {
      constants.threadCount = Math.min(constants.threadCount, most ?? Infinity);
      threads.push(constants.threadCount);
    }
    return createPipeline({
      ...descriptor,
      compute: { ...compute, constants },
    });
  };
  const createModule = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor) =>
    createModule({
      ...descriptor,
      code:
        most && descriptor.label === 'pitch-spectrum-shader'
          ? descriptor.code
              .replace('workgroupWidth = 256u', `workgroupWidth = ${most}u`)
              .replace('@workgroup_size(256)', `@workgroup_size(${most})`)
          : descriptor.code,
    });
  return device;
};

const storage =
  GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
const createBuffer = (device, size) =>
  device.createBuffer({ size, usage: storage });
const readBack = async (device, buffer) => {
  const landing = device.createBuffer({
    size: buffer.size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, landing, 0, buffer.size);
  device.queue.submit([encoder.finish()]);
  await landing.mapAsync(GPUMapMode.READ);
  const copy = landing.getMappedRange().slice(0);
  landing.destroy();
  return copy;
};

const results = new Map();
const step = async (name, words, judge) => {
  if (only && !only.includes(name.split(' ')[0])) return;
  const result = { runs: 0, wrongRuns: 0, values: [], largest: 0, notes: '' };
  results.set(name, result);
  say(`-- ${name}: ${words}; ${await readHeat()}`);
  for (let run = 0; run < runs; run += 1) {
    if (performance.now() - begun > minutes * 60000)
      throw new Stop(`${minutes} minutes are over`);
    if (run % 5 === 4) await readHeat();
    const found = await judge(run, planting && run === 2);
    result.runs += 1;
    result.largest = Math.max(result.largest, found.largest ?? 0);
    if (found.wrong === 0) continue;
    result.wrongRuns += 1;
    result.values.push(found.wrong);
    result.notes = found.notes;
    say(
      `   run ${run}: ${found.wrong} of ${found.total} wrong; ${found.notes}`,
    );
  }
  say(`   ${name}: ${tell(result)}`);
};
const tell = (result) => {
  const { runs: done, wrongRuns, values, largest, notes } = result;
  const size = largest > 0 ? `; largest error ${largest.toExponential(1)}` : '';
  const found =
    wrongRuns > 0
      ? `, ${Math.min(...values)} to ${Math.max(...values)} values each; ${notes}`
      : '';
  return `${wrongRuns} of ${done} runs wrong${found}${size}`;
};

const compare = (got, expected, before, rule) => {
  const { limit, scale = 1, stride = 1, used = stride, period } = rule;
  const found = { wrong: 0, zero: 0, old: 0, total: 0, largest: 0 };
  const windows = new Set();
  for (let index = 0; index < got.length; index += 1) {
    if (index % stride >= used) continue;
    found.total += 1;
    let error = Math.abs(got[index] - expected[index]) / scale;
    if (period) error = Math.min(error, Math.abs(period - error));
    if (error <= limit) {
      if (error > found.largest) found.largest = error;
      continue;
    }
    found.wrong += 1;
    windows.add(Math.floor(index / stride));
    if (got[index] === 0) found.zero += 1;
    else if (Math.abs(got[index] - before[index]) / scale <= limit)
      found.old += 1;
  }
  found.notes = `${found.zero} zero, ${found.old} of the run before, in ${windows.size} rows`;
  return found;
};
const spreadOf = (values) =>
  Math.sqrt(
    values.reduce((sum, value) => sum + value * value, 0) / values.length,
  );

const padded = (waves, size) => {
  const windows = waves.length / size;
  const wide = new Float32Array(windows * (size + 2));
  for (let window = 0; window < windows; window += 1)
    wide.set(
      waves.subarray(window * size, (window + 1) * size),
      window * (size + 2),
    );
  return wide;
};
const createInputs = (size, windows) =>
  [1234567, 7654321].map((seed) => {
    const waves = createNoise(size * windows, seed);
    return { waves, spectra: createSpectra(waves, size) };
  });
const fourierSteps = async (device, plan) => {
  const { letter, words, size, windows, inverse, correlate } = plan;
  if (only && !only.includes(letter)) return undefined;
  const inputs = createInputs(size, windows);
  const run = async (name, told, kind) => {
    const { createCell, given, expected, rule, inPlace, config } = kind;
    const cell = createCell(device);
    const source = createBuffer(device, given[0].byteLength);
    const target = inPlace
      ? source
      : createBuffer(device, expected[0].byteLength);
    threads = plan.tiled ? ['4 x 64'] : [];
    const fourier = cell.get({
      ...(kind.back
        ? { spectrum: source, wave: target }
        : { wave: source, spectrum: target }),
      config: { windowSize: size, windowCount: windows, ...config },
    });
    const scale = spreadOf(expected[0]);
    await step(
      name,
      `${told}, ${size} samples, ${windows} windows, groups of ${threads.join(' and ')}`,
      async (number, planted) => {
        const turn = number % 2;
        device.queue.writeBuffer(source, 0, given[turn]);
        const encoder = device.createCommandEncoder();
        fourier.run(encoder);
        device.queue.submit([encoder.finish()]);
        const got = new Float32Array(await readBack(device, target));
        if (planted) got[12345] = 0;
        return compare(got, expected[turn], expected[1 - turn], {
          limit: limits.fourier,
          scale,
          ...rule,
        });
      },
    );
    cell.dispose();
    source.destroy();
    target.destroy();
  };
  await run(`${letter} ${plan.tiled ? size : 'forward'}`, `${words}, there`, {
    createCell: plan.tiled
      ? createFftPackedTiledR2c
      : createFftPackedStockhamR2c,
    given: inputs.map(({ waves }) => padded(waves, size)),
    expected: inputs.map(({ spectra }) => spectra),
    rule: { stride: size + 2 },
    inPlace: true,
  });
  if (inverse)
    await run(`${letter} inverse`, `${words}, back`, {
      createCell: createIfftPackedStockhamC2r,
      given: inputs.map(({ spectra }) => spectra),
      expected: inputs.map(({ waves }) => waves),
      rule: { stride: size },
      back: true,
    });
  if (correlate)
    await run(`${letter} squared`, `${words}, back from the squares`, {
      createCell: createIfftPackedStockhamC2r,
      given: inputs.map(({ spectra }) => spectra),
      expected: inputs.map(({ spectra }) => createCorrelations(spectra, size)),
      rule: { stride: size + 2, used: size },
      inPlace: true,
      back: true,
      config: { squareSpectrum: true },
    });
  return inputs;
};

const sampleRate = 48000;
const pitchPass = async (device, name) => {
  if (only && !only.includes(name.split(' ')[0])) return;
  const settings = createPitchSettings(sampleRate);
  const { fftSize, spectrumBins, phaseBins, hop } = settings;
  const count = 1024;
  const slots = Int32Array.from({ length: count * 4 }, (_, index) => {
    const frame = Math.floor(index / 4);
    return [frame, frame * hop, frame - 1, 0][index % 4];
  });
  const inputs = createInputs(fftSize, count).map(({ spectra }) => ({
    spectra,
    ...createPitchSpectra(spectra, slots, settings),
  }));
  const signal = createBuffer(device, inputs[0].spectra.byteLength);
  const slotBuffer = createBuffer(device, slots.byteLength);
  device.queue.writeBuffer(slotBuffer, 0, slots);
  const outputs = {
    whitened: createBuffer(device, count * spectrumBins * 4),
    frequencies: createBuffer(device, count * phaseBins * 4),
    levels: createBuffer(device, count * 4),
  };
  const rules = {
    whitened: { limit: limits.whitened, stride: spectrumBins },
    frequencies: {
      limit: limits.frequency,
      stride: phaseBins,
      period: sampleRate / hop,
    },
    levels: { limit: limits.level },
  };
  const { spectrum } = createPitchPipelines(device);
  const params = createPitchParamsCell(device).get(settings);
  const group = device.createBindGroup({
    layout: spectrum.getBindGroupLayout(0),
    entries: [
      signal,
      slotBuffer,
      ...Object.values(outputs),
      { buffer: params.buffer, size: params.byteLength },
    ].map((resource, binding) => ({
      binding,
      resource: resource.buffer ? resource : { buffer: resource },
    })),
  });
  const values = {
    slotCount: count,
    trackFrames: count,
    decodeFirst: 0,
    decodeCount: 0,
    smoothFirst: 0,
    smoothCount: 0,
    foldFirst: 0,
    foldCount: 0,
    baseColumn: 0,
    columnStep: 1,
    windowCount: 1,
    baseSlot: 0,
    shownFrames: count,
  };
  await step(
    name,
    `the pitch line's spectrum pass, ${count} frames, groups of ${most ?? 256}`,
    async (number, planted) => {
      const { spectra, ...expected } = inputs[number % 2];
      const before = inputs[1 - (number % 2)];
      device.queue.writeBuffer(signal, 0, spectra);
      const offset = params.write(values);
      flushDynamicParams(device);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(spectrum);
      pass.setBindGroup(0, group, [offset]);
      pass.dispatchWorkgroups(count);
      pass.end();
      device.queue.submit([encoder.finish()]);
      const all = { wrong: 0, total: 0, largest: 0, notes: '' };
      for (const [key, buffer] of Object.entries(outputs)) {
        const got = new Float32Array(await readBack(device, buffer));
        if (planted && key === 'whitened') got[12345] = 0;
        const found = compare(got, expected[key], before[key], rules[key]);
        all.wrong += found.wrong;
        all.total += found.total;
        all.largest = Math.max(
          all.largest,
          found.largest * (limits.fourier / rules[key].limit),
        );
        if (found.wrong > 0) all.notes += `[${key}: ${found.notes}]`;
      }
      return all;
    },
  );
  for (const buffer of [signal, slotBuffer, ...Object.values(outputs)])
    buffer.destroy();
};

const pitchLine = async (device, name) => {
  const songs = [1, 1.25].map((scale) => createSong(sampleRate, scale));
  const edge = 0.15;
  await step(
    name,
    'the pitch line of a tone and a glide, trackPitch',
    async (number, planted) => {
      const { samples, frequencyAt } = songs[number % 2];
      const track = await trackPitch({ device, samples });
      if (planted) track.values[300] = 0;
      const found = { wrong: 0, total: 0, largest: 0 };
      let lost = 0;
      let extra = 0;
      track.values.forEach((value, frame) => {
        const seconds = frame * track.hopSeconds;
        const wanted = frequencyAt(seconds);
        const near = [seconds - edge, seconds + edge].map(frequencyAt);
        if (near.some((other) => other > 0 !== wanted > 0)) return;
        found.total += 1;
        if (wanted === 0 || value <= 0) {
          if (value > 0) extra += 1;
          else if (wanted > 0) lost += 1;
          return;
        }
        const cents = Math.abs(1200 * Math.log2(value / wanted));
        if (cents > limits.cents) found.wrong += 1;
        else if (cents > found.largest) found.largest = cents;
      });
      found.notes = `${lost} lost, ${extra} where nothing sounds, ${found.wrong} off by more than ${limits.cents} cents`;
      found.wrong += lost + extra;
      return found;
    },
  );
};

const quarters = (table) =>
  [0, 4, 8, 12]
    .map((start) => table.slice(start, start + 4).join(' '))
    .join(' | ');
const describeWaves = (waves, plan) => {
  const { rows, columns } = plan;
  const seen = new Map();
  for (let group = 0; group < (rows * columns) / 256; group += 1) {
    const left = (group % (rows / 16)) * 16;
    const top = Math.floor(group / (rows / 16)) * 16;
    const seats = Array.from(
      { length: 256 },
      (_, i) => waves[(top + Math.floor(i / 16)) * rows + left + (i % 16)],
    );
    const size = Math.floor(seats[0] / 1000);
    const inOrder = seats.every((seat, i) => seat === size * 1000 + (i % size));
    const told = `waves of ${size}, ${inOrder ? 'the invocations in their order' : `other seats, the first: ${seats.slice(0, 20).join(' ')}`}`;
    seen.set(told, (seen.get(told) ?? 0) + 1);
  }
  for (const [told, groups] of [...seen].slice(0, 5))
    say(`   ${groups} groups: ${told}`);
};
const runSmall = async (device, plan) => {
  const { name, words, code, groups, given, expected, size } = plan;
  const { reader, writer, tilePlace, side, pieces = 1 } = plan;
  const types = ['read-only-storage', 'storage'];
  if (plan.waves) types.push('storage');
  const pipeline = await device.createComputePipelineAsync({
    layout: device.createPipelineLayout({
      bindGroupLayouts: [
        device.createBindGroupLayout({
          entries: types.map((type, binding) => ({
            binding,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type },
          })),
        }),
      ],
    }),
    compute: { module: device.createShaderModule({ label: name, code }) },
  });
  const buffers = types.map((_, binding) =>
    createBuffer(
      device,
      binding === 2 ? given[0].length * 4 : given[0].byteLength,
    ),
  );
  const bound = Array.from({ length: pieces }, (_, piece) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({
        binding,
        resource: {
          buffer,
          offset: (piece * buffer.size) / pieces,
          size: buffer.size / pieces,
        },
      })),
    }),
  );
  const maps = tilePlace
    ? [0, 1].map(() => new Array(side * side).fill(0))
    : [];
  await step(name, words, async (number, planted) => {
    const turn = number % 2;
    device.queue.writeBuffer(buffers[0], 0, given[turn]);
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(buffers[1]);
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    for (const group of bound) {
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(...groups);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    const bytes = await readBack(device, buffers[1]);
    const got = new given[0].constructor(bytes);
    if (planted) got[Math.min(12345, got.length - 1)] = 0;
    const found = { wrong: 0, zero: 0, total: got.length };
    const table = new Array(16).fill(0);
    for (let index = 0; index < got.length; index += 1) {
      if (got[index] === expected[turn][index]) continue;
      found.wrong += 1;
      if (got[index] === 0) found.zero += 1;
      const by = Math.floor((reader(index) * 4) / size);
      table[by * 4 + Math.floor((writer(index) * 4) / size)] += 1;
      if (tilePlace) maps[by < 2 ? 0 : 1][tilePlace(index)] += 1;
    }
    found.notes = `${found.zero} zero; by quarters of the readers, each by quarters of the writers: ${quarters(table)}`;
    return found;
  });
  if (results.has(name) && plan.waves)
    describeWaves(new Uint32Array(await readBack(device, buffers[2])), plan);
  maps.forEach((map, half) => {
    if (!map.some((count) => count > 0)) return;
    const sums = (placeOf) =>
      Array.from({ length: side }, (_, at) =>
        map.reduce((sum, count, i) => sum + (placeOf(i) === at ? count : 0), 0),
      ).join(' ');
    say(
      `   read wrong by the ${half === 0 ? 'first' : 'second'} half in all runs, by the tile's rows: ${sums((i) => Math.floor(i / side))}; by its columns: ${sums((i) => i % side)}`,
    );
  });
  for (const buffer of buffers) buffer.destroy();
};
const trySmall = async (device, plan) => {
  if (only && !only.includes(plan.name[0])) return;
  try {
    await runSmall(device, plan);
  } catch (error) {
    if (error instanceof Stop) throw error;
    fault(`${plan.name} did not run: ${error}`);
  }
};
const createTables = (rows, columns, word) => {
  const Words = word === 'f16' ? Uint16Array : Uint32Array;
  const given = [0, 1].map((turn) =>
    Words.from(
      { length: rows * columns },
      (_, index) => 0x0400 + ((index + turn * 997) % 30000),
    ),
  );
  const expected = given.map((data) =>
    Words.from(
      { length: data.length },
      (_, index) => data[(index % rows) * columns + Math.floor(index / rows)],
    ),
  );
  return { given, expected };
};
const transposeSteps = async (device, letter, changes) => {
  if (only && !only.includes(letter)) return;
  if (!device.features.has('shader-f16')) {
    say('no shader-f16 here');
    return;
  }
  let key;
  let tables;
  for (const [name, change] of Object.entries(changes)) {
    const plan = createTranspose(change);
    const { rows, columns, word, side, lines } = plan;
    if (plan.waves && !device.features.has('subgroups')) {
      say(`no subgroups here, so ${name} does not run`);
      continue;
    }
    if (key !== `${rows} ${columns} ${word}`) {
      key = `${rows} ${columns} ${word}`;
      tables = createTables(rows, columns, word);
    }
    await trySmall(device, {
      ...plan,
      ...tables,
      name: `${letter} ${name}`,
      words: `the Transpose of ${rows} x ${columns}`,
      groups: [rows / side, columns / side],
      size: side * lines,
      reader: (index) =>
        (Math.floor(index / rows) % lines) * side + ((index % rows) % side),
      writer: (index) =>
        ((index % rows) % lines) * side + (Math.floor(index / rows) % side),
      tilePlace: (index) =>
        ((index % rows) % side) * side + (Math.floor(index / rows) % side),
    });
  }
};
const exchangeSteps = async (device, letter, changes) => {
  if (only && !only.includes(letter)) return;
  const given = [0, 1].map((turn) =>
    Uint32Array.from(
      { length: exchangeLength },
      (_, index) => 1 + index + turn * 2 ** 24,
    ),
  );
  for (const [name, change] of Object.entries(changes)) {
    const plan = createExchange(change);
    const { count, size, stages } = plan;
    const expected = given.map((data) =>
      Uint32Array.from({ length: data.length }, (_, index) => {
        let place = index % count;
        for (let turn = 0; turn <= stages; turn += 1)
          place = places(place, count);
        return data[index - (index % count) + place];
      }),
    );
    await trySmall(device, {
      ...plan,
      given,
      expected,
      name: `${letter} ${name}`,
      words: 'each reads what another one stored',
      groups: [plan.groups],
      reader: (index) => (index % count) % size,
      writer: (index) => places(index % count, count) % size,
    });
  }
};

const own = [
  {
    letter: 'A',
    words: 'the FFT of Stems',
    size: 2048,
    windows: 2200,
    inverse: true,
  },
  {
    letter: 'B',
    words: 'the control, the FFT of Rhythm',
    size: 1024,
    windows: 1500,
    inverse: true,
  },
  {
    letter: 'C',
    words: 'the FFT of the pitch line',
    size: 4096,
    windows: 1024,
    correlate: true,
  },
  {
    letter: 'F',
    words: 'the FFT of the low band of Spectrum',
    size: 8192,
    windows: 512,
  },
];
const tiled = [1024, 2048, 4096, 8192, 16384, 32768, 65536].map((size) => ({
  letter: 'L',
  words: 'the tiled FFT of the settings',
  size,
  windows: 2 ** 22 / size,
  tiled: true,
}));
const isWrong = (letter) =>
  [...results].some(
    ([name, { wrongRuns }]) => name.startsWith(`${letter} `) && wrongRuns > 0,
  );
const smallerSteps = async (device) => {
  for (const count of [128, 64]) {
    most = count;
    for (const plan of own)
      if (plan.size > 1024 && (isWrong(plan.letter) || asked.has('five')))
        await fourierSteps(device, {
          ...plan,
          letter: `${plan.letter}${count}`,
        });
    if (isWrong('D') || asked.has('five'))
      await pitchPass(device, `D${count} spectrum`);
  }
  most = undefined;
};

const verdict = (stopped) => {
  say('');
  say('==== VERDICT ====');
  if (stopped) say(`stopped early: ${stopped}`);
  for (const [name, result] of results)
    say(`${name.padEnd(40)} ${tell(result)}`);
  say(
    `faults told by WebGPU or the page: ${faults.length}${faults.length > 0 ? `; the first: ${faults[0]}` : ''}`,
  );
  const wrong = [...results].filter(([, { wrongRuns }]) => wrongRuns > 0);
  const ours = wrong.filter(([name]) => /^[ACDEFL] /.test(name));
  say(
    ours.length > 0
      ? `OF OUR OWN SHADERS THESE ARE WRONG: ${ours.map(([name]) => name).join(', ')}`
      : 'Our own shaders were right in every run that was finished.',
  );
  if (isWrong('B')) say('THE CONTROL WITH 64 IS WRONG: read nothing below.');
  for (const letter of ['H', 'I', 'J', 'K', 'L']) {
    const all = [...results].filter(([name]) => name.startsWith(`${letter} `));
    const names = (bad) =>
      all
        .filter(([, { wrongRuns }]) => wrongRuns > 0 === bad)
        .map(([name]) => name.slice(2))
        .join('; ') || 'none';
    if (all.length > 0)
      say(`${letter}, WRONG: ${names(true)}. RIGHT: ${names(false)}.`);
  }
  if (planting)
    say('WRONG VALUES WERE PLANTED BY HAND in this report (plant=1).');
};

const main = async () => {
  say(
    `our own shaders with shared memory and a barrier, ${new Date().toISOString()}`,
  );
  let stopped;
  try {
    const device = await createDevice();
    const { vendor, architecture } = device.adapterInfo;
    say(`browser: ${navigator.userAgent}`);
    say(`adapter: ${vendor} ${architecture}`);
    const { subgroupMinSize, subgroupMaxSize } = device.adapterInfo;
    say(`waves: ${subgroupMinSize} to ${subgroupMaxSize}`);
    for (const line of await fetch('/driver').then((answer) => answer.json()))
      say(`driver: ${line}`);
    for (const name of [
      'maxComputeWorkgroupStorageSize',
      'maxComputeInvocationsPerWorkgroup',
      'maxStorageBufferBindingSize',
    ])
      say(`limit ${name}: ${device.limits[name]}`);
    for (const plan of own.slice(0, 3)) await fourierSteps(device, plan);
    await pitchPass(device, 'D spectrum');
    await pitchLine(device, 'E line');
    await fourierSteps(device, own[3]);
    await transposeSteps(device, 'H', transposes);
    await exchangeSteps(device, 'I', exchanges);
    await transposeSteps(device, 'J', lastTransposes);
    await exchangeSteps(device, 'K', lastExchanges);
    for (const plan of tiled) await fourierSteps(device, plan);
    await smallerSteps(device);
  } catch (error) {
    stopped = error instanceof Stop ? error.message : `${error}`;
    if (!(error instanceof Stop)) fault(`${error}\n${error.stack ?? ''}`);
  }
  verdict(stopped);
  say('END OF THE REPORT');
  await sending;
  await fetch('/end', { method: 'POST' });
};
void main();
