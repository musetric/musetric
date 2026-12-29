import { createResourceCell } from '@musetric/utils';
import {
  type ExtSpectrogramConfig,
  floorMod,
  type SpectrogramSampleRange,
} from '../common/extConfig.js';
import { type SpectrogramSource } from '../common/source.js';

export type StateSamplesFrame = {
  baseWindowStart: number;
  ringStart: number;
  ringLength: number;
  endFrame: number;
};

type ColumnOffsetsWrite = {
  source: SpectrogramSource;
  config: ExtSpectrogramConfig;
  baseColumn: number;
  frame: StateSamplesFrame;
};

export const writeColumnOffsets = (
  device: GPUDevice,
  target: GPUBuffer,
  options: ColumnOffsetsWrite,
): void => {
  const { source, config, baseColumn, frame } = options;
  const { baseWindowStart: windowStart, ringLength } = frame;
  const { windowCount, windowSize, columnStep } = config;
  const offsets = new Int32Array(windowCount);
  for (let column = 0; column < windowCount; column += 1) {
    const start = Math.round(
      source.position((baseColumn + column) * columnStep) - windowSize / 2,
    );
    const offset = start - windowStart;
    offsets[column] = offset + windowSize <= ringLength ? offset : -1;
  }
  device.queue.writeBuffer(target, 0, offsets);
};

export type StateSamples = {
  buffer: GPUBuffer;

  write: (options: {
    source: SpectrogramSource;
    baseColumn: number;
    config: ExtSpectrogramConfig;
    playheadRatio: number;
    truncateAfterPlayhead: boolean;
    endFrame: number;
    forceFullUpload: boolean;
    invalidations: readonly SpectrogramSampleRange[];
  }) => StateSamplesFrame;
};

export type StateSamplesArg = {
  ringLength: number;
};

type ResidentState = {
  valid: boolean;
  windowStart: number;
  sampleLength: number;
  limit: number;
  source: SpectrogramSource | undefined;
};

export const createStateSamplesCell = (device: GPUDevice) =>
  createResourceCell({
    create: (arg: StateSamplesArg): StateSamples => {
      const { ringLength } = arg;
      const silence = new Float32Array(ringLength);
      const buffer = device.createBuffer({
        label: 'pipeline-samples-buffer',
        size: silence.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const writeSlots = (
        data: Float32Array,
        dataStart: number,
        from: number,
        count: number,
      ): void => {
        const startSlot = floorMod(from, ringLength);
        const firstCount = Math.min(count, ringLength - startSlot);
        device.queue.writeBuffer(
          buffer,
          startSlot * 4,
          data,
          dataStart,
          firstCount,
        );
        if (count > firstCount) {
          device.queue.writeBuffer(
            buffer,
            0,
            data,
            dataStart + firstCount,
            count - firstCount,
          );
        }
      };

      const resident: ResidentState = {
        valid: false,
        windowStart: 0,
        sampleLength: 0,
        limit: 0,
        source: undefined,
      };

      return {
        buffer,
        write: (options) => {
          const {
            source,
            baseColumn,
            config,
            playheadRatio,
            truncateAfterPlayhead,
            endFrame,
            forceFullUpload,
            invalidations,
          } = options;
          const { windowSize, sampleRate, visibleTime, columnStep } = config;
          const baseCenter = baseColumn * columnStep;
          const playheadSong =
            baseCenter + visibleTime * playheadRatio * sampleRate;
          const windowStart = Math.round(
            source.position(baseCenter) - windowSize / 2,
          );
          const beforeSamples =
            source.position(playheadSong) -
            source.position(baseCenter) +
            windowSize / 2;
          const limit = truncateAfterPlayhead
            ? Math.min(ringLength, Math.floor(beforeSamples))
            : ringLength;
          const ringStart = floorMod(windowStart, ringLength);

          const writeRange = (from: number, count: number): void => {
            if (count <= 0) {
              return;
            }
            const dataEnd = Math.min(source.length, windowStart + limit);
            const inStart = Math.min(Math.max(from, 0), from + count);
            const inEnd = Math.max(Math.min(from + count, dataEnd), inStart);
            if (inStart > from) {
              writeSlots(silence, 0, from, inStart - from);
            }
            if (inEnd > inStart) {
              source.forEachRun(
                inStart,
                inEnd - inStart,
                (samples, samplesStart, offset, runCount) => {
                  if (samples) {
                    writeSlots(
                      samples,
                      samplesStart,
                      inStart + offset,
                      runCount,
                    );
                  } else {
                    writeSlots(silence, 0, inStart + offset, runCount);
                  }
                },
              );
            }
            if (from + count > inEnd) {
              writeSlots(silence, 0, inEnd, from + count - inEnd);
            }
          };

          const full =
            !resident.valid ||
            forceFullUpload ||
            resident.source !== source ||
            resident.sampleLength !== source.length ||
            Math.abs(windowStart - resident.windowStart) >= ringLength;

          if (full) {
            writeRange(windowStart, ringLength);
          } else {
            const shift = windowStart - resident.windowStart;
            if (shift > 0) {
              writeRange(resident.windowStart + ringLength, shift);
            } else if (shift < 0) {
              writeRange(windowStart, -shift);
            }
            const currentTruncation = windowStart + limit;
            const previousTruncation = resident.windowStart + resident.limit;
            const lo = Math.max(
              Math.min(currentTruncation, previousTruncation),
              windowStart,
            );
            const hi = Math.min(
              Math.max(currentTruncation, previousTruncation),
              windowStart + ringLength,
            );
            writeRange(lo, hi - lo);
            for (const invalidation of invalidations) {
              const from = Math.max(
                Math.floor(source.position(invalidation.frameIndex)),
                windowStart,
              );
              const to = Math.min(
                Math.ceil(
                  source.position(
                    invalidation.frameIndex + invalidation.frameCount,
                  ),
                ),
                windowStart + ringLength,
              );
              writeRange(from, to - from);
            }
          }

          resident.valid = true;
          resident.windowStart = windowStart;
          resident.sampleLength = source.length;
          resident.limit = limit;
          resident.source = source;

          return {
            baseWindowStart: windowStart,
            ringStart,
            ringLength,
            endFrame,
          };
        },
      };
    },
    dispose: (stateSamples) => {
      stateSamples.buffer.destroy();
    },
    equals: (current, next) => current.ringLength === next.ringLength,
  });
