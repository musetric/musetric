import { graphs } from './graphs.js';
import {
  columns,
  compare,
  createFound,
  fill,
  rightBits,
  rows,
  tensorBytes,
} from './values.js';

const asked = new URLSearchParams(location.search);
const runs = Number(asked.get('runs') ?? 20);
const only = asked.get('only')?.split(',');
const planting = asked.has('plant');
const minutes = 20;
const hottest = 2;
const stepsPerRun = 10;
const pieceBytes = 16 * 2 ** 20;
const bucketBytes = 128 * 2 ** 20;
const begun = performance.now();

const shown = document.getElementById('told');
let sending = Promise.resolve();
const say = (text) => {
  const line = `${((performance.now() - begun) / 1000).toFixed(1).padStart(7)}  ${text.replaceAll(location.origin, '')}`;
  shown.textContent += `${line}\n`;
  window.scrollTo(0, document.body.scrollHeight);
  sending = sending
    .then(() => fetch('/report', { method: 'POST', body: `${line}\n` }))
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

const heat = async () => {
  const answer = await fetch('/heat').then((response) => response.json());
  return {
    ...answer,
    text: answer.known
      ? `thermal status ${answer.status}, skin ${answer.skin ?? '?'}, battery ${answer.battery ?? '?'} degrees`
      : `heat not known (${answer.why})`,
  };
};
const mayGoOn = async (withHeat) => {
  if (performance.now() - begun > minutes * 60000)
    throw new Stop(`${minutes} minutes are over`);
  if (!withHeat) return;
  const now = await heat();
  if (now.known && now.status >= hottest) throw new Stop(now.text);
};

const limitNames = [
  'maxBufferSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
  'maxComputeWorkgroupSizeY',
  'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupStorageSize',
  'maxComputeWorkgroupsPerDimension',
  'maxStorageBufferBindingSize',
  'maxStorageBuffersPerShaderStage',
  'maxUniformBufferBindingSize',
];
const featureNames = [
  'float32-blendable',
  'float32-filterable',
  'shader-f16',
  'timestamp-query',
];
const makeDevice = async () => {
  const adapter = await navigator.gpu?.requestAdapter({
    powerPreference: 'high-performance',
  });
  if (!adapter) throw new Stop('no WebGPU adapter');
  const device = await adapter.requestDevice({
    requiredFeatures: featureNames.filter((name) => adapter.features.has(name)),
    requiredLimits: Object.fromEntries(
      limitNames.map((name) => [name, adapter.limits[name]]),
    ),
  });
  if (!('adapterInfo' in device))
    Object.defineProperty(device, 'adapterInfo', { value: adapter.info });
  const state = { lost: false };
  device.addEventListener('uncapturederror', (event) =>
    fault(`WebGPU: ${event.error.message.slice(0, 600)}`),
  );
  void device.lost.then((info) => {
    if (info.reason === 'destroyed') return;
    state.lost = true;
    fault(`the device is lost: ${info.message}`);
  });
  const shaders = [];
  const createShaderModule = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor) => {
    shaders.push({ label: descriptor.label ?? '', code: descriptor.code });
    return createShaderModule(descriptor);
  };
  return { adapter, device, state, shaders };
};

const storage =
  GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
const upload = (device, buffer, filling, turned) => {
  const piece = new Uint16Array(pieceBytes / 2);
  for (let at = 0; at < tensorBytes; at += pieceBytes) {
    const part = piece.subarray(0, Math.min(pieceBytes, tensorBytes - at) / 2);
    fill(part, at / 2, filling, turned);
    device.queue.writeBuffer(buffer, at, part);
  }
};
const readBack = async (gpu, buffer, filling, before, turned) => {
  const found = createFound();
  const landing = gpu.device.createBuffer({
    size: pieceBytes,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  for (let at = 0; at < tensorBytes; at += pieceBytes) {
    const size = Math.min(pieceBytes, tensorBytes - at);
    const encoder = gpu.device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer, at, landing, 0, size);
    gpu.device.queue.submit([encoder.finish()]);
    await landing.mapAsync(GPUMapMode.READ, 0, size);
    compare(
      found,
      new Uint16Array(landing.getMappedRange(0, size)),
      at / 2,
      filling,
      before,
      turned,
    );
    landing.unmap();
  }
  landing.destroy();
  return found;
};

const plantedRow = 12345;
const plantedRun = 2;
const plantWord = (device, buffer, filling, column, row, zero) => {
  const left = zero ? 0 : rightBits(filling, row - (row % 2), column);
  device.queue.writeBuffer(
    buffer,
    (column * rows + row - (row % 2)) * 2,
    new Uint16Array([left, left]),
  );
};

const results = new Map();
const step = async (name, words, one) => {
  if (only && !only.includes(name.split(' ')[0])) return undefined;
  const result = {
    name,
    runs: 0,
    wrongRuns: 0,
    least: Infinity,
    most: 0,
    signs: new Map(),
    kinds: new Map(),
    ms: [],
  };
  results.set(name, result);
  const now = await heat();
  say(`-- step ${name}: ${words}; ${now.text}`);
  try {
    for (let run = 0; run < runs; run += 1) {
      await mayGoOn(run % 5 === 0);
      const { found, ms, sign } = await one(run);
      result.runs += 1;
      result.ms.push(ms);
      const signed = result.signs.get(sign) ?? {
        runs: 0,
        wrong: 0,
        places: new Set(),
      };
      result.signs.set(sign, signed);
      signed.runs += 1;
      if (found.wrong === 0) continue;
      signed.wrong += 1;
      signed.places.add(found.places);
      result.wrongRuns += 1;
      result.least = Math.min(result.least, found.wrong);
      result.most = Math.max(result.most, found.wrong);
      for (const [kind, count] of found.kinds)
        result.kinds.set(kind, (result.kinds.get(kind) ?? 0) + count);
      say(
        `   run ${run} (${sign}): ${found.wrong} wrong in ${found.tiles.size} tiles, places ${found.places.toString(16)}`,
      );
      for (const [kind, count] of found.kinds) say(`      ${count} x ${kind}`);
      for (const line of found.first) say(`      ${line}`);
    }
  } finally {
    const { ms, runs: done, wrongRuns } = result;
    const middle =
      [...ms].sort((a, b) => a - b)[Math.floor(ms.length / 2)] ?? 0;
    say(
      `   step ${name}: ${wrongRuns} of ${done} runs wrong${wrongRuns > 0 ? `, ${result.least} to ${result.most} values each` : ''}; ${middle.toFixed(0)} ms of GPU work a run`,
    );
  }
  return result;
};
const other = { near: 'far', far: 'near' };
const fillingOf = (run) => (run % 2 === 0 ? 'near' : 'far');

const oneAt = (run, stepNumber) =>
  Array.from(
    { length: 4 },
    (_, line) =>
      (((run * stepsPerRun + stepNumber) * 4 + line) * 413) % columns,
  );
const stateOf = (ort, chosen) => {
  const data = new Uint16Array(4 * columns);
  chosen.forEach((column, line) => {
    data[line * columns + column] = 0x3c00;
  });
  return new ort.Tensor('float16', data, [4, 1, columns]);
};
const judgeRows = (found, logits, chosen, filling, before) => {
  const { data } = logits;
  const bits = new Uint16Array(data.buffer, data.byteOffset, data.length);
  chosen.forEach((column, line) => {
    compare(
      found,
      bits.subarray(line * rows, (line + 1) * rows),
      column * rows,
      filling,
      before,
      true,
    );
  });
};

const openOrt = async (version, gpu) => {
  const ort = await import(`/ort/${version}/ort.webgpu.bundle.min.mjs`);
  ort.env.wasm.wasmPaths = {
    wasm: `/ort/${version}/ort-wasm-simd-threaded.asyncify.wasm`,
  };
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'warning';
  const own = version !== '1.30.0';
  const provider = own ? 'webgpu' : { name: 'webgpu', device: gpu.device };
  const open = async (name, options = {}) => {
    const requestDevice = GPUAdapter.prototype.requestDevice;
    if (own) GPUAdapter.prototype.requestDevice = async () => gpu.device;
    try {
      const session = await ort.InferenceSession.create(graphs[name], {
        executionProviders: [provider],
        ...options,
      });
      if (own && (await ort.env.webgpu.device) !== gpu.device)
        throw new Error(`onnxruntime ${version} works on a device of its own`);
      return session;
    } finally {
      GPUAdapter.prototype.requestDevice = requestDevice;
    }
  };
  say(
    `onnxruntime-web ${ort.env.versions?.web ?? version} is loaded${own ? "; it takes this page's device as its own" : ''}`,
  );
  return { ort, open };
};
const tensorOn = (ort, buffer, dims) =>
  ort.Tensor.fromGpuBuffer(buffer, { dataType: 'float16', dims });

const ortSteps = async (gpu, version, mark, wanted) => {
  const { device } = gpu;
  const { ort, open } = await openOrt(version, gpu);
  const made = {};
  const embedding = {};
  for (const filling of ['near', 'far']) {
    embedding[filling] = device.createBuffer({
      size: tensorBytes,
      usage: storage,
    });
    upload(device, embedding[filling], filling, false);
    const found = await readBack(
      gpu,
      embedding[filling],
      filling,
      undefined,
      false,
    );
    say(`   E "${filling}" written and read back: ${found.wrong} wrong`);
    if (found.wrong > 0)
      fault(`E "${filling}" is wrong before anything ran: ${found.first[0]}`);
  }
  const embedded = (filling) =>
    tensorOn(ort, embedding[filling], [rows, columns]);
  const turning = await open('transpose', {
    preferredOutputLocation: 'gpu-buffer',
  });

  if (wanted.includes('1')) {
    made.one = await step(
      `1${mark}`,
      'the Transpose alone, waited for, T read back',
      async (run) => {
        const sign = fillingOf(run);
        const at = performance.now();
        const { T } = await turning.run({ E: embedded(sign) });
        await device.queue.onSubmittedWorkDone();
        const ms = performance.now() - at;
        if (planting && run === plantedRun) {
          plantWord(device, T.gpuBuffer, sign, 777, plantedRow, false);
          plantWord(device, T.gpuBuffer, sign, 3, 40000, true);
          say(
            `   planted in run ${plantedRun}: row ${plantedRow} of column 777 gets the value of row ${plantedRow - 1}, rows 40000 and 40001 of column 3 become zero`,
          );
        }
        const found = await readBack(
          gpu,
          T.gpuBuffer,
          sign,
          run > 0 ? other[sign] : undefined,
          true,
        );
        T.dispose();
        return { found, ms, sign };
      },
    );
  }
  if (wanted.includes('2')) {
    const pair = await open('pair');
    made.two = await step(
      `2${mark}`,
      `Transpose and MatMul in one graph, ${stepsPerRun} steps a run, L read`,
      async (run) => {
        const sign = fillingOf(run);
        const found = createFound();
        let ms = 0;
        for (let number = 0; number < stepsPerRun; number += 1) {
          const chosen = oneAt(run, number);
          const at = performance.now();
          const { L } = await pair.run({
            E: embedded(sign),
            A: stateOf(ort, chosen),
          });
          ms += performance.now() - at;
          judgeRows(
            found,
            L,
            chosen,
            sign,
            run > 0 || number > 0 ? other[sign] : undefined,
          );
        }
        return { found, ms, sign };
      },
    );
    await pair.release();
  }
  const product =
    wanted.includes('3') || wanted.includes('4')
      ? await open('matmul')
      : undefined;
  if (wanted.includes('3')) {
    made.three = await step(
      `3${mark}`,
      `the Transpose, a wait for the queue, then the MatMul on its own, ${stepsPerRun} steps a run`,
      async (run) => {
        const sign = fillingOf(run);
        const found = createFound();
        const at = performance.now();
        const { T } = await turning.run({ E: embedded(sign) });
        await device.queue.onSubmittedWorkDone();
        for (let number = 0; number < stepsPerRun; number += 1) {
          const chosen = oneAt(run, number);
          const { L } = await product.run({ A: stateOf(ort, chosen), T });
          judgeRows(found, L, chosen, sign, run > 0 ? other[sign] : undefined);
        }
        T.dispose();
        return { found, ms: performance.now() - at, sign };
      },
    );
  }
  if (wanted.includes('4')) {
    const right = { exact: undefined, bucket: undefined };
    for (const [size, bytes] of [
      ['exact', tensorBytes],
      ['bucket', bucketBytes],
    ]) {
      right[size] = device.createBuffer({ size: bytes, usage: storage });
    }
    let written = '';
    made.four = await step(
      `4${mark}`,
      `control: the MatMul with a right T from the CPU, in a buffer of ${tensorBytes} and one of ${bucketBytes} bytes`,
      async (run) => {
        const size = run < runs / 2 ? 'exact' : 'bucket';
        const sign = fillingOf(Math.floor((run * 4) / runs));
        const found = createFound();
        if (written !== size + sign) {
          upload(device, right[size], sign, true);
          written = size + sign;
        }
        const chosenFirst = oneAt(run, 0);
        if (planting && run === plantedRun) {
          plantWord(
            device,
            right[size],
            sign,
            chosenFirst[2],
            plantedRow,
            false,
          );
          say(
            `   planted in run ${plantedRun}: row ${plantedRow} of column ${chosenFirst[2]} gets the value of row ${plantedRow - 1}`,
          );
          written = '';
        }
        const at = performance.now();
        for (let number = 0; number < stepsPerRun; number += 1) {
          const chosen = oneAt(run, number);
          const { L } = await product.run({
            A: stateOf(ort, chosen),
            T: tensorOn(ort, right[size], [columns, rows]),
          });
          judgeRows(found, L, chosen, sign, undefined);
        }
        return { found, ms: performance.now() - at, sign: `${sign}, ${size}` };
      },
    );
    for (const buffer of Object.values(right)) buffer.destroy();
  }
  await product?.release();
  await turning.release();
  return { made, embedding };
};

const variants = [
  ['tile16', "onnxruntime's shader, written by hand"],
  ['direct', 'no tile, no barrier'],
  ['tile8', 'a tile of 8 x 8'],
  ['tile32', 'a tile of f32'],
  ['word', 'two f16 written as one u32'],
];
const byHand = async (gpu, embedding) => {
  const { device } = gpu;
  const output = device.createBuffer({ size: bucketBytes, usage: storage });
  for (const [name, words] of variants) {
    const code = await fetch(`/shaders/${name}.wgsl`).then((response) =>
      response.text(),
    );
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto',
      compute: {
        module: device.createShaderModule({ label: name, code }),
        entryPoint: 'main',
      },
    });
    const groups = Object.fromEntries(
      Object.entries(embedding).map(([filling, buffer]) => [
        filling,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer } },
            { binding: 1, resource: { buffer: output } },
          ],
        }),
      ]),
    );
    const tile = name === 'tile8' ? 8 : 16;
    await step(
      `5 ${name}`,
      `the Transpose by hand: ${words}; T is zero before each run`,
      async (run) => {
        const sign = fillingOf(run);
        const at = performance.now();
        const encoder = device.createCommandEncoder();
        encoder.clearBuffer(output);
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, groups[sign]);
        pass.dispatchWorkgroups(Math.ceil(rows / tile), columns / tile);
        pass.end();
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
        const ms = performance.now() - at;
        return {
          found: await readBack(gpu, output, sign, undefined, true),
          ms,
          sign,
        };
      },
    );
  }
  output.destroy();
};

const facts = async (gpu) => {
  const { adapter } = gpu;
  const { vendor, architecture, device, description } = adapter.info;
  say(`browser: ${navigator.userAgent}`);
  say(
    `adapter: ${JSON.stringify({ vendor, architecture, device, description })}`,
  );
  say(`features: ${[...adapter.features].sort().join(', ')}`);
  for (const name of [...limitNames, 'minStorageBufferOffsetAlignment'])
    say(`limit ${name}: ${adapter.limits[name]}`);
  const limit = adapter.limits.maxStorageBufferBindingSize;
  const fits =
    limit >= bucketBytes
      ? 'the whole buffer of 128 MiB may be bound, so the binding limit is not the cause'
      : limit >= tensorBytes
        ? 'THE TENSOR FITS BUT ITS BUFFER OF 128 MiB DOES NOT: WebGPU has to refuse the bind group'
        : 'the tensor is split into two bindings';
  say(
    `tensor ${tensorBytes}, its buffer ${bucketBytes}, one binding may have ${limit}: ${fits}`,
  );
  if (!adapter.features.has('shader-f16'))
    throw new Stop('no shader-f16 on this adapter');
  return fits;
};

const verdict = (stopped, fits, versions) => {
  const wrong = (name) =>
    results.get(name)?.runs ? results.get(name).wrongRuns > 0 : undefined;
  const line = (result) =>
    `${result.name.padEnd(16)} ${result.runs ? `${String(result.wrongRuns).padStart(2)} of ${String(result.runs).padStart(2)} runs wrong` : 'begun, but no run was finished'}`;
  const told = (name) =>
    ({ true: 'WRONG', false: 'right' })[wrong(name)] ?? 'not run';
  say('');
  say('==== VERDICT ====');
  if (stopped) say(`stopped early: ${stopped}`);
  for (const result of results.values()) {
    say(
      line(result) +
        (result.wrongRuns > 0
          ? `; ${[...result.kinds]
              .sort((a, b) => b[1] - a[1])
              .map(([kind, count]) => `${count} x ${kind}`)
              .join('; ')}`
          : ''),
    );
  }
  say(`limits: ${fits}`);
  say(
    `faults told by WebGPU or the page: ${faults.length}${faults.length > 0 ? `; the first: ${faults[0]}` : ''}`,
  );
  if (faults.length > 0)
    say(
      'READ THESE FAULTS FIRST (the lines with !!): a refused or lost submission makes every number below doubtful.',
    );
  const [one, two, three, four] = ['1', '2', '3', '4'].map(wrong);
  if (four)
    say(
      'THE CONTROL IS WRONG: the MatMul fails even with a right T, so steps 2 and 3 tell nothing about the Transpose. Step 1 reads T itself and still counts.',
    );
  if (one) {
    say('THE TRANSPOSE ITSELF IS WRONG on this GPU.');
    const { signs } = results.get('1');
    const changing = [...signs.values()].some(
      (signed) =>
        signed.wrong > 0 &&
        (signed.places.size > 1 || signed.wrong < signed.runs),
    );
    for (const [sign, signed] of signs)
      say(
        `filling "${sign}": ${signed.wrong} of ${signed.runs} runs wrong, ${signed.places.size} different sets of wrong places`,
      );
    say(
      '("far" cannot see two neighbours swapped, they hold the same value there; "near" can.)',
    );
    say(
      changing
        ? 'The wrong places or values change from run to run: that fits a race, old memory or heat, and not a wrong formula.'
        : 'The same wrong places and values in every run of a filling: that fits a wrong formula or a miscompiled shader, and not a race.',
    );
    const hand = variants
      .map(([name]) => [name, wrong(`5 ${name}`)])
      .filter(([, bad]) => bad !== undefined);
    if (hand.length > 0)
      say(
        `by hand, wrong: ${
          hand
            .filter(([, bad]) => bad)
            .map(([name]) => name)
            .join(', ') || 'none'
        }; right: ${
          hand
            .filter(([, bad]) => !bad)
            .map(([name]) => name)
            .join(', ') || 'none'
        }`,
      );
  } else if (one === false) {
    say('The Transpose alone was right in every run.');
    if (two && three === false)
      say(
        'THE PAIR IS WRONG AND A WAIT HEALS IT: the order between the two dispatches.',
      );
    else if (two)
      say('THE PAIR IS WRONG, and a wait did not heal it or was not tried.');
    else if (two === false)
      say('The pair was right too: this small graph does not show the fault.');
  }
  if (one === false && wrong('1 again'))
    say('The second time, warmer, step 1 was WRONG: heat may be part of it.');
  if (one && wrong('1 again') === false)
    say(
      'The second time, warmer, step 1 was right: the fault is rare or needs a cold start, it does not need heat.',
    );
  const newer = versions.find((version) => version !== '1.30.0');
  if (newer)
    say(
      `onnxruntime ${newer}: step 1 ${told(`1 on ${newer}`)}, step 2 ${told(`2 on ${newer}`)}.`,
    );
  const least = Math.min(...[...results.values()].map((result) => result.runs));
  const allRight = [...results.values()].every(
    (result) => result.wrongRuns === 0,
  );
  if (allRight && Number.isFinite(least) && least > 0)
    say(
      `${least} right runs exclude, at 95 %, only a fault that comes in more than ${Math.ceil((1 - 0.05 ** (1 / least)) * 100)} of 100 runs.`,
    );
  if (planting)
    say('WRONG VALUES WERE PLANTED BY HAND in this report (plant=1).');
};

const main = async () => {
  const served = await fetch('/facts').then((response) => response.json());
  say(
    `onnxruntime's Transpose alone, musetric/musetric#1052 H14, ${new Date().toISOString()}`,
  );
  say(
    `asked: ${
      ['five', 'plant', 'runs', 'only']
        .filter((name) => asked.has(name))
        .map((name) => `${name}=${asked.get(name)}`)
        .join(', ') || 'nothing special'
    }`,
  );
  for (const text of served.told) say(text);
  let stopped;
  let fits = 'not read';
  let gpu;
  try {
    gpu = await makeDevice();
    say('-- step 0: the facts');
    say((await heat()).text);
    fits = await facts(gpu);
    const { made, embedding } = await ortSteps(gpu, '1.30.0', '', [
      '1',
      '2',
      '3',
      '4',
    ]);
    if (made.one?.wrongRuns > 0 || asked.has('five'))
      await byHand(gpu, embedding);
    for (const buffer of Object.values(embedding)) buffer.destroy();
    for (const version of served.versions.filter((name) => name !== '1.30.0')) {
      const next = await makeDevice();
      try {
        const { embedding: used } = await ortSteps(
          next,
          version,
          ` on ${version}`,
          ['1', '2'],
        );
        for (const buffer of Object.values(used)) buffer.destroy();
      } catch (error) {
        if (error instanceof Stop) throw error;
        fault(`on ${version}: ${error}\n${error.stack ?? ''}`);
      }
      next.device.destroy();
    }
    const { embedding: used } = await ortSteps(gpu, '1.30.0', ' again', [
      '1',
      '2',
    ]);
    for (const buffer of Object.values(used)) buffer.destroy();
  } catch (error) {
    stopped = error instanceof Stop ? error.message : `${error}`;
    if (!(error instanceof Stop)) fault(`${error}\n${error.stack ?? ''}`);
    else say(`STOPPED: ${stopped}`);
  }
  say((await heat()).text);
  verdict(stopped, fits, served.versions);
  const turned = gpu?.shaders.find(
    ({ label, code }) =>
      /transpose/i.test(label) || code.includes('var<workgroup> tile'),
  );
  say('');
  say(
    `shaders made on the first device: ${gpu?.shaders.map(({ label }) => label || '?').join(', ')}`,
  );
  if (turned)
    say(
      `onnxruntime's own Transpose shader, as this browser got it:\n${turned.code}`,
    );
  say('END OF THE REPORT');
  await sending;
  await fetch('/end', { method: 'POST' });
};
void main();
