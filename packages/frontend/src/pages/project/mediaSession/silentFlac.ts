const sampleRate = 8000;
const bitsPerSample = 16;
const minBlockSize = 2304;
const maxBlockSize = 4608;
const paddingByteLength = 128;
const maxBlockNumberByteLength = 3;

const toBytes = (value: number, byteLength: number): number[] =>
  Array.from(
    { length: byteLength },
    (_, index) => Math.floor(value / 256 ** (byteLength - 1 - index)) % 256,
  );

const getCrc = (
  bytes: number[],
  bitLength: 8 | 16,
  polynomial: number,
): number[] => {
  const highestBit = 1 << (bitLength - 1);
  const mask = (1 << bitLength) - 1;
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << (bitLength - 8);
    for (let bit = 0; bit < 8; bit += 1) {
      const overflows = (crc & highestBit) !== 0;
      crc = ((crc << 1) ^ (overflows ? polynomial : 0)) & mask;
    }
  }
  return toBytes(crc, bitLength / 8);
};

type Blocks = { size: number; count: number };

const fitBlocks = (frameCount: number): Blocks => {
  const getOverrun = (size: number) =>
    Math.ceil(frameCount / size) * size - frameCount;
  let size = maxBlockSize;
  for (let other = maxBlockSize; other >= minBlockSize; other -= 1) {
    if (getOverrun(other) < getOverrun(size)) {
      size = other;
    }
  }
  return { size, count: Math.ceil(frameCount / size) };
};

const encodeStreamInfo = (blocks: Blocks): number[] => [
  0x00,
  ...toBytes(34, 3),
  ...toBytes(blocks.size, 2),
  ...toBytes(blocks.size, 2),
  ...toBytes(0, 6),
  ...toBytes(sampleRate * 2 ** 12 + (bitsPerSample - 1) * 2 ** 4, 4),
  ...toBytes(blocks.size * blocks.count, 4),
  ...toBytes(0, 16),
];

const encodePadding = (): number[] => [
  0x81,
  ...toBytes(paddingByteLength, 3),
  ...toBytes(0, paddingByteLength),
];

type SampleRateField = { code: number; bytes: number[] };

const encodeSampleRate = (byteLength: number): SampleRateField => {
  if (byteLength === 2) {
    return { code: 0x0d, bytes: toBytes(sampleRate, 2) };
  }
  if (byteLength === 1) {
    return { code: 0x0c, bytes: [sampleRate / 1000] };
  }
  return { code: 0x04, bytes: [] };
};

const encodeSilentBlock = (index: number, size: number): number[] => {
  const blockNumber = new TextEncoder().encode(String.fromCodePoint(index));
  const evenSampleRate = encodeSampleRate(
    maxBlockNumberByteLength - blockNumber.length,
  );
  const header = [
    0xff,
    0xf8,
    0x70 + evenSampleRate.code,
    0x08,
    ...blockNumber,
    ...toBytes(size - 1, 2),
    ...evenSampleRate.bytes,
  ];
  const block = [
    ...header,
    ...getCrc(header, 8, 0x07),
    0x00,
    ...toBytes(0, bitsPerSample / 8),
  ];
  return [...block, ...getCrc(block, 16, 0x8005)];
};

export const createSilentFlacUrl = (durationMs: number): string => {
  const blocks = fitBlocks(Math.ceil((durationMs / 1000) * sampleRate));
  const flac = [
    [...new TextEncoder().encode('fLaC')],
    encodeStreamInfo(blocks),
    encodePadding(),
    ...Array.from({ length: blocks.count }, (_, index) =>
      encodeSilentBlock(index, blocks.size),
    ),
  ]
    .map((part) => String.fromCharCode(...part))
    .join('');
  return `data:audio/flac;base64,${btoa(flac)}`;
};
