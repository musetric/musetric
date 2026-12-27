import { createGpuBuffer, readGpuBuffer } from '@musetric/utils/gpu';
import { expect, it } from 'vitest';
import { device } from '../../__test__/processor.fixtures.js';
import { flushDynamicParams } from '../../common/dynamicUniform.js';
import { defaultSpectrogramConfig } from '../../defaultConfig.cross.js';
import { createLineDistance, getTimePrice } from '../../lineDistance.cross.js';
import { pitchStepSeconds, toPitchCents } from '../../pitchLine.js';
import { createSpectrogramComparisonColorCell } from '../index.js';

const { sampleRate, comparison } = defaultSpectrogramConfig;
const windowCount = 700;
const stepSeconds = pitchStepSeconds / 2;
const slots = { referenceBaseSlot: 123, targetBaseSlot: 456 };

const createChance = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
};

const sing = (seed: number): Float32Array<ArrayBuffer> => {
  const chance = createChance(seed);
  const line = new Float32Array(windowCount);
  let semitones = 0;
  let to = 0;
  let turn = 0;
  let sung = true;
  for (let column = 0; column < windowCount; column += 1) {
    if (column >= to) {
      to = column + 5 + Math.floor(60 * chance());
      turn = chance() < 0.4 ? 0 : 0.6 * (chance() - 0.5);
      sung = chance() < 0.85;
      semitones = Math.max(-6, Math.min(6, semitones));
    }
    semitones += turn;
    line[column] = sung ? 300 * 2 ** (semitones / 12) : 0;
  }
  return line;
};

const createLine = (line: Float32Array, baseSlot: number): GPUBuffer => {
  const buffer = device.createBuffer({
    size: line.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const ring = Float32Array.from(
    line,
    (_, slot) => line[(slot + windowCount - baseSlot) % windowCount],
  );
  device.queue.writeBuffer(buffer, 0, ring);
  return buffer;
};

const copyShader = `
@group(0) @binding(0) var<storage, read_write> source: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> copied: array<vec2f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < arrayLength(&copied)) {
    copied[id.x] = source[id.x];
  }
}
`;

const readVerdicts = async (
  reference: Float32Array,
  target: Float32Array,
): Promise<Float32Array> => {
  const cell = createSpectrogramComparisonColorCell(device);
  const color = cell.get({
    config: {
      ...defaultSpectrogramConfig,
      canvas: new OffscreenCanvas(1, 1),
      windowCount,
      columnStep: stepSeconds * sampleRate,
    },
    referenceLine: createLine(reference, slots.referenceBaseSlot),
    targetLine: createLine(target, slots.targetBaseSlot),
  });
  const { size } = color.verdictBuffer;
  const copied = device.createBuffer({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: copyShader }) },
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  color.dispatch(pass, slots);
  pass.setPipeline(pipeline);
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: color.verdictBuffer } },
        { binding: 1, resource: { buffer: copied } },
      ],
    }),
  );
  pass.dispatchWorkgroups(Math.ceil(windowCount / 64));
  pass.end();
  const staging = createGpuBuffer(device, size);
  encoder.copyBufferToBuffer(copied, staging);
  flushDynamicParams(device);
  device.queue.submit([encoder.finish()]);
  const verdicts = new Float32Array(await readGpuBuffer(staging));
  cell.dispose();
  return Float32Array.from(
    { length: windowCount },
    (_, column) =>
      verdicts[2 * ((column + slots.targetBaseSlot) % windowCount)],
  );
};

const smooth = (
  reference: Float32Array,
  target: Float32Array,
): Float32Array => {
  const price = getTimePrice(comparison);
  const measureBySteps = [0, 1].map((odd) => {
    const isOwn = (_: number, step: number) => step % 2 === odd;
    return createLineDistance(
      {
        stepSeconds: pitchStepSeconds,
        reference: reference.filter(isOwn),
        target: target.filter(isOwn),
      },
      price,
    );
  });
  const reach = Math.round(comparison.colorWindowLeftSeconds / stepSeconds);
  const sigma = comparison.colorFalloffSigmaSeconds / stepSeconds;
  const isSung = (step: number) => reference[step] && target[step];
  const distances = Array.from(target, (_, step) =>
    isSung(step) ? measureBySteps[step % 2](Math.floor(step / 2)) : 0,
  );
  return target.map((_, step) => {
    let sum = 0;
    let weights = 0;
    for (let near = step - reach; near <= step + reach; near += 1) {
      if (isSung(near)) {
        const weight = Math.exp(-0.5 * ((near - step) / sigma) ** 2);
        sum += weight * distances[near];
        weights += weight;
      }
    }
    return weights > 0 ? sum / weights : 0;
  });
};

it('colours the picture by the same distance as the bar of a loop', async () => {
  const reference = sing(5);
  const target = sing(9);
  const verdicts = await readVerdicts(reference, target);
  const expected = smooth(
    reference.map(toPitchCents),
    target.map(toPitchCents),
  );
  const largest = verdicts.reduce(
    (most, cents, column) => Math.max(most, Math.abs(cents - expected[column])),
    0,
  );
  expect(Math.max(...verdicts)).toBeGreaterThan(200);
  expect(largest).toBeLessThan(0.1);
});
