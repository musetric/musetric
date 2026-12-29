export const sliceSamplesPerThread = 4;

export const shader = `
const samplesPerThread = ${sliceSamplesPerThread}u;

struct SliceSamplesParams {
  windowSize : u32,
  paddedWindowSize : u32,
  signalStride : u32,
  windowCount : u32,
  visibleSamples : u32,
  step : f32,
  ringStart : u32,
  slotOffset : u32,
  screenBase : u32,
  baseColumn : i32,
  baseWindowStart : i32,
  mapped : u32,
  endColumn : i32,
};

@group(0) @binding(0) var<storage, read> samples : array<f32>;
@group(0) @binding(1) var<storage, read_write> signal : array<f32>;
@group(0) @binding(2) var<uniform> params : SliceSamplesParams;
@group(0) @binding(3) var<storage, read> windowFunction : array<f32>;
@group(0) @binding(4) var<storage, read> columnOffsets : array<i32>;

fn roundToI32(value: f32) -> i32 {
  return i32(floor(value + 0.5));
}

@compute @workgroup_size(64)
fn main(
  @builtin(workgroup_id) groupId : vec3<u32>,
  @builtin(local_invocation_id) localId : vec3<u32>,
) {
  let windowSize = params.windowSize;
  let paddedWindowSize = params.paddedWindowSize;
  let signalStride = params.signalStride;
  let windowCount = params.windowCount;
  let visibleSamples = params.visibleSamples;
  let step = params.step;

  let firstSample = groupId.x * 64u * samplesPerThread + localId.x;
  let localColumn = groupId.y;
  if (firstSample >= paddedWindowSize) {
    return;
  }

  let screenColumn = params.screenBase + localColumn;
  let slot = (params.slotOffset + localColumn) % windowCount;
  let absoluteColumn = params.baseColumn + i32(screenColumn);
  let windowStart = roundToI32(
    f32(absoluteColumn) * step - f32(windowSize) * 0.5,
  );
  var signedOffset = windowStart - params.baseWindowStart;
  if (params.mapped != 0u) {
    signedOffset = columnOffsets[screenColumn];
  }
  if (absoluteColumn >= params.endColumn) {
    signedOffset = -1;
  }
  let localOffset = u32(max(signedOffset, 0));

  for (var repeat = 0u; repeat < samplesPerThread; repeat += 1u) {
    let sampleIndex = firstSample + 64u * repeat;
    if (sampleIndex >= paddedWindowSize) {
      break;
    }
    var value = 0.0;
    if (sampleIndex < windowSize && signedOffset >= 0) {
      let localIndex = localOffset + sampleIndex;
      let ringIndex = (params.ringStart + localIndex) % visibleSamples;
      value = samples[ringIndex] * windowFunction[sampleIndex];
    }
    signal[signalStride * slot + sampleIndex] = value;
  }
}
`;
