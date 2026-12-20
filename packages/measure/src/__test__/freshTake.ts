import { z } from 'zod';
import { clickDetector, findClicks } from './dsp/clicks.js';

const maximumHeaderBytes = 64 * 1024;
const maximumPcmBytes = 8 * 1024 * 1024;
const maximumSeconds = 30;
const maximumPieces = 64;
const maximumSampleRate = 192_000;
export const maximumFreshWindowSamples = 1_048_576;
const tempoTolerance = 1e-6;

const headerSchema = z
  .object({
    sampleRate: z.number().int().positive().finite(),
    pieces: z
      .array(
        z
          .object({
            firstFrame: z.number().int().nonnegative().safe(),
            frameCount: z.number().int().positive().safe(),
            tempo: z.number().positive().finite(),
          })
          .strict(),
      )
      .min(1)
      .max(maximumPieces),
  })
  .strict();

const readHeader = (buffer: ArrayBuffer) => {
  if (buffer.byteLength < 4) throw new Error();
  const headerBytes = new DataView(buffer).getUint32(0, true);
  if (
    headerBytes === 0 ||
    headerBytes > maximumHeaderBytes ||
    4 + headerBytes > buffer.byteLength
  )
    throw new Error();
  const header = headerSchema.parse(
    JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        new Uint8Array(buffer, 4, headerBytes),
      ),
    ),
  );
  return { header, pcmOffset: 4 + headerBytes };
};

const validateCoordinates = (
  header: z.infer<typeof headerSchema>,
  sampleRate: number,
  expectedTempo: number,
) => {
  if (
    header.sampleRate !== sampleRate ||
    sampleRate > maximumSampleRate ||
    !Number.isFinite(expectedTempo) ||
    expectedTempo <= 0 ||
    Math.abs(header.pieces[0].tempo - expectedTempo) > tempoTolerance
  )
    throw new Error();
};

export type FreshTakeClicks = {
  sampleRate: number;
  firstFrame: number;
  frameCount: number;
  tempo: number;
  clicks: number[];
  detector: typeof clickDetector;
};

export const readFreshTake = (
  buffer: ArrayBuffer,
  sampleRate: number,
  expectedTempo: number,
): FreshTakeClicks | undefined => {
  try {
    const view = new DataView(buffer);
    const { header, pcmOffset } = readHeader(buffer);
    validateCoordinates(header, sampleRate, expectedTempo);
    const { pieces } = header;
    const [{ firstFrame, tempo }] = pieces;
    let end = 0;
    let total = 0;
    const starts: number[] = [];
    for (const piece of pieces) {
      if (Math.abs(piece.tempo - tempo) > tempoTolerance) throw new Error();
      const offset = (piece.firstFrame - firstFrame) / tempo;
      const start = Math.round(offset);
      if (
        start < end ||
        Math.abs(piece.firstFrame - (firstFrame + start * tempo)) > 0.500001
      )
        throw new Error();
      starts.push(start);
      end = start + piece.frameCount;
      total += piece.frameCount;
      if (
        !Number.isSafeInteger(end) ||
        !Number.isSafeInteger(firstFrame + Math.ceil(end * tempo)) ||
        end > sampleRate * maximumSeconds ||
        total * 2 > maximumPcmBytes
      )
        throw new Error();
    }
    if (buffer.byteLength - pcmOffset !== total * 2) throw new Error();
    if (end > maximumFreshWindowSamples || total > maximumFreshWindowSamples)
      return undefined;
    const samples = new Float32Array(end);
    let position = pcmOffset;
    pieces.forEach((piece, index) => {
      for (let i = 0; i < piece.frameCount; i += 1) {
        samples[starts[index] + i] = view.getInt16(position, true) / 32768;
        position += 2;
      }
    });
    return {
      sampleRate,
      firstFrame,
      frameCount: end,
      tempo,
      clicks: findClicks(samples, sampleRate),
      detector: clickDetector,
    };
  } catch {
    throw new Error('The fresh take snapshot is invalid');
  }
};
