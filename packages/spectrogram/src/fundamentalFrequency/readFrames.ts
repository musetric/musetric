import { createGpuBuffer, readGpuBuffer } from '@musetric/utils/gpu';

const slotValues = 4;
const slotBytes = slotValues * Float32Array.BYTES_PER_ELEMENT;
const confidenceValue = 1;
const frameValue = 2;

export type DecodedPitchFrames = {
  values: Float32Array;
  confidence: Float32Array;
};

export type ReadDecodedPitchFramesOptions = {
  device: GPUDevice;
  buffer: GPUBuffer;
  ringFrames: number;
  firstFrame: number;
  frameCount: number;
};

export const readDecodedPitchFrames = async (
  options: ReadDecodedPitchFramesOptions,
): Promise<DecodedPitchFrames> => {
  const { device, buffer, ringFrames, firstFrame, frameCount } = options;
  const values = new Float32Array(frameCount);
  const confidence = new Float32Array(frameCount);
  const readCount = Math.min(frameCount, ringFrames);
  if (readCount === 0) {
    return { values, confidence };
  }
  const firstSlot = ((firstFrame % ringFrames) + ringFrames) % ringFrames;
  const beforeWrap = Math.min(readCount, ringFrames - firstSlot);
  const staging = createGpuBuffer(device, readCount * slotBytes);
  try {
    const encoder = device.createCommandEncoder({ label: 'read-pitch-frames' });
    encoder.copyBufferToBuffer(
      buffer,
      firstSlot * slotBytes,
      staging,
      0,
      beforeWrap * slotBytes,
    );
    if (beforeWrap < readCount) {
      encoder.copyBufferToBuffer(
        buffer,
        0,
        staging,
        beforeWrap * slotBytes,
        (readCount - beforeWrap) * slotBytes,
      );
    }
    device.queue.submit([encoder.finish()]);
    const bytes = await readGpuBuffer(staging);
    const floats = new Float32Array(bytes);
    const ints = new Int32Array(bytes);
    for (let index = 0; index < readCount; index += 1) {
      const slot = index * slotValues;
      if (ints[slot + frameValue] === firstFrame + index) {
        values[index] = floats[slot];
        confidence[index] = floats[slot + confidenceValue];
      }
    }
    return { values, confidence };
  } finally {
    staging.destroy();
  }
};
