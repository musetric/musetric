import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

type Place = {
  frame: number;
  channel: number;
};

const placeOf = (index: number, channels: number): Place => ({
  frame: Math.floor(index / channels),
  channel: index % channels,
});

const describePlace = (place: Place): string =>
  `frame ${place.frame}, channel ${place.channel}`;

type Measure = {
  largest: number;
  largestAt: Place;
  overCap: number;
  firstOver: Place | undefined;
  equalBits: number;
};

const measure = (
  reference: Float32Array,
  candidate: Float32Array,
  channels: number,
  cap: number,
): Measure => {
  const referenceBits = new Uint32Array(
    reference.buffer,
    reference.byteOffset,
    reference.length,
  );
  const candidateBits = new Uint32Array(
    candidate.buffer,
    candidate.byteOffset,
    candidate.length,
  );
  let largest = 0;
  let largestIndex = 0;
  let overCap = 0;
  let firstOver: Place | undefined = undefined;
  let equalBits = 0;
  for (let index = 0; index < reference.length; index += 1) {
    equalBits += referenceBits[index] === candidateBits[index] ? 1 : 0;
    const difference = Math.abs(reference[index] - candidate[index]);
    if (difference > largest) {
      largest = difference;
      largestIndex = index;
    }
    if (difference > cap) {
      overCap += 1;
      firstOver ??= placeOf(index, channels);
    }
  }
  return {
    largest,
    largestAt: placeOf(largestIndex, channels),
    overCap,
    firstOver,
    equalBits,
  };
};

const nonFinite = (
  name: string,
  rawSamples: Float32Array,
  channels: number,
): string | undefined => {
  const index = rawSamples.findIndex(
    (rawSample) => !Number.isFinite(rawSample),
  );
  return index === -1
    ? undefined
    : `the ${name} holds ${rawSamples[index]} at ${describePlace(placeOf(index, channels))}`;
};

type Comparison =
  { kind: 'refused'; reason: string } | { kind: 'measured'; measure: Measure };

const compare = (
  reference: Float32Array,
  candidate: Float32Array,
  channels: number,
  cap: number,
): Comparison => {
  if (candidate.length % channels !== 0) {
    return {
      kind: 'refused',
      reason: `the candidate holds ${candidate.length} samples, not whole frames of ${channels} channels`,
    };
  }
  if (candidate.length !== reference.length) {
    return {
      kind: 'refused',
      reason: `the candidate holds ${candidate.length / channels} frames, the reference ${reference.length / channels}`,
    };
  }
  const reason =
    nonFinite('reference', reference, channels) ??
    nonFinite('candidate', candidate, channels);
  return reason === undefined
    ? {
        kind: 'measured',
        measure: measure(reference, candidate, channels, cap),
      }
    : { kind: 'refused', reason };
};

const accepts = (comparison: Comparison): boolean =>
  comparison.kind === 'measured' && comparison.measure.overCap === 0;

const describe = (comparison: Comparison, cap: number): string => {
  if (comparison.kind === 'refused') {
    return comparison.reason;
  }
  const { overCap } = comparison.measure;
  return overCap === 0
    ? `every sample within ${cap}`
    : `${overCap} samples over ${cap}`;
};

const negativeControls = (
  reference: Float32Array,
  channels: number,
  cap: number,
): { name: string; candidate: Float32Array }[] => {
  const middle = Math.floor(reference.length / 2);
  const changed = (value: number): Float32Array => {
    const copy = reference.slice();
    copy[middle] = value;
    return copy;
  };
  const neighbour = reference.findIndex(
    (sample, index) =>
      index + channels < reference.length &&
      Math.abs(sample - reference[index + channels]) > cap,
  );
  if (neighbour === -1) {
    throw new Error(
      `No two neighbouring frames of the reference differ by more than ${cap}: it renders nothing to compare`,
    );
  }
  const first = neighbour - (neighbour % channels);
  const permuted = reference.slice();
  permuted.set(
    reference.subarray(first + channels, first + 2 * channels),
    first,
  );
  permuted.set(reference.subarray(first, first + channels), first + channels);
  const longer = new Float32Array(reference.length + 1);
  longer.set(reference);
  return [
    { name: 'NaN', candidate: changed(Number.NaN) },
    { name: 'infinity', candidate: changed(Number.POSITIVE_INFINITY) },
    { name: 'a wrong shape', candidate: longer },
    {
      name: 'a shortened output',
      candidate: reference.slice(0, reference.length - channels),
    },
    { name: 'a permutation', candidate: permuted },
    {
      name: 'one changed sample',
      candidate: changed(reference[middle] + 2 * cap),
    },
  ];
};

const readSamples = (path: string): Float32Array => {
  const bytes = readFileSync(path);
  if (bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    throw new Error(
      `${path} holds ${bytes.byteLength} bytes, not whole 32-bit floats`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Float32Array.from(
    { length: bytes.byteLength / Float32Array.BYTES_PER_ELEMENT },
    (_, index) => view.getFloat32(index * Float32Array.BYTES_PER_ELEMENT, true),
  );
};

const describeInput = (
  name: string,
  path: string,
  samples: Float32Array,
  channels: number,
): string => {
  const hash = createHash('sha256')
    .update(readFileSync(path))
    .digest('hex')
    .slice(0, 16);
  const frames = samples.length / channels;
  return `${name} ${path}: sha256 ${hash}, 32-bit float little-endian, ${frames} frames of ${channels} channels, interleaved`;
};

const positive = (
  rawText: string | undefined,
  name: string,
  whole: boolean,
): number => {
  const rawValue = Number(rawText);
  const valid = whole ? Number.isInteger(rawValue) : Number.isFinite(rawValue);
  if (!valid || rawValue <= 0) {
    throw new Error(
      `--${name} takes a positive ${whole ? 'whole ' : ''}number, got ${rawText}`,
    );
  }
  return rawValue;
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    channels: { type: 'string' },
    cap: { type: 'string' },
  },
});
const channels = positive(values.channels, 'channels', true);
const cap = positive(values.cap, 'cap', false);
if (positionals.length !== 2) {
  throw new Error(
    'Usage: compareSamples --channels <count> --cap <largest difference of one sample> <reference.f32> <candidate.f32>',
  );
}
const [referencePath, candidatePath] = positionals;
const reference = readSamples(referencePath);
const candidate = readSamples(candidatePath);
console.log(describeInput('reference', referencePath, reference, channels));
console.log(describeInput('candidate', candidatePath, candidate, channels));
if (reference.length % channels !== 0 || reference.length === 0) {
  throw new Error(
    `The reference holds ${reference.length} samples, not whole frames of ${channels} channels`,
  );
}

for (const control of negativeControls(reference, channels, cap)) {
  const comparison = compare(reference, control.candidate, channels, cap);
  if (accepts(comparison)) {
    throw new Error(
      `The comparator accepted the negative control ${control.name}: its cap of ${cap} is below what it can tell apart`,
    );
  }
  console.log(
    `negative control, ${control.name}: refused, ${describe(comparison, cap)}`,
  );
}
const itself = compare(reference, reference.slice(), channels, cap);
if (itself.kind === 'refused' || itself.measure.largest !== 0) {
  throw new Error(
    `The comparator refused the reference against itself: ${describe(itself, cap)}`,
  );
}

const result = compare(reference, candidate, channels, cap);
if (result.kind === 'measured') {
  const { equalBits, largest, largestAt, firstOver } = result.measure;
  console.log(`equal bits: ${equalBits} of ${reference.length} samples`);
  console.log(
    `largest difference of one sample: ${largest} at ${describePlace(largestAt)}`,
  );
  if (firstOver) {
    console.log(`first sample over the cap: ${describePlace(firstOver)}`);
  }
}
console.log(
  `${accepts(result) ? 'within the cap' : 'refused'}: ${describe(result, cap)}`,
);
if (!accepts(result)) {
  process.exitCode = 1;
}
