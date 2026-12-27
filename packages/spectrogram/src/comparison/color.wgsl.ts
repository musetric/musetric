export const colorShader = `
struct ColorParams {
  windowCount: u32,
  referenceBaseSlot: u32,
  targetBaseSlot: u32,
  colorWindowLeft: u32,
  colorWindowRight: u32,
  colorFalloffSigma: f32,
  stepColumns: u32,
  centsPerStep: f32,
  reachSteps: u32,
  apartWeight: f32,
};

@group(0) @binding(0) var<storage, read> referenceLine: array<f32>;
@group(0) @binding(1) var<storage, read> targetLine: array<f32>;
@group(0) @binding(2) var<storage, read_write> distances: array<f32>;
@group(0) @binding(3) var<storage, read_write> verdict: array<vec2<f32>>;
@group(0) @binding(4) var<uniform> params: ColorParams;

const silent = -1.0;
const alone = -2.0;

fn targetSlot(screenIndex: i32) -> u32 {
  return (params.targetBaseSlot + u32(screenIndex)) % params.windowCount;
}

fn readFrequency(isTarget: bool, screenIndex: i32) -> f32 {
  if (screenIndex < 0 || screenIndex >= i32(params.windowCount)) {
    return 0.0;
  }
  if (isTarget) {
    return targetLine[targetSlot(screenIndex)];
  }
  let slot = params.referenceBaseSlot + u32(screenIndex);
  return referenceLine[slot % params.windowCount];
}

fn findNearest(isTarget: bool, frequency: f32, start: i32, turn: i32) -> f32 {
  let step = turn * i32(params.stepColumns);
  var last = 1200.0 * log2(readFrequency(isTarget, start) / frequency);
  var lastVoiced = true;
  var least = abs(last);
  for (var count = 1; count <= i32(params.reachSteps); count += 1) {
    let passed = f32(count - 1) * params.centsPerStep;
    if (passed >= least) {
      break;
    }
    let nextFrequency = readFrequency(isTarget, start + step * count);
    let nextVoiced = nextFrequency > 0.0;
    if (nextVoiced) {
      let next = 1200.0 * log2(nextFrequency / frequency);
      let apart = params.apartWeight * abs(next);
      least = min(least, passed + params.centsPerStep + apart);
      if (lastVoiced && last * next < 0.0) {
        least = min(least, passed + params.centsPerStep * last / (last - next));
      }
      last = next;
    }
    lastVoiced = nextVoiced;
  }
  return least;
}

@compute @workgroup_size(64)
fn measure(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.windowCount) {
    return;
  }
  let screenIndex = i32(gid.x);
  let led = readFrequency(false, screenIndex);
  let sung = readFrequency(true, screenIndex);
  var distance = silent;
  if (sung > 0.0) {
    distance = alone;
  }
  if (sung > 0.0 && led > 0.0) {
    let late = max(
      findNearest(false, sung, screenIndex, -1),
      findNearest(true, led, screenIndex, 1),
    );
    let early = max(
      findNearest(false, sung, screenIndex, 1),
      findNearest(true, led, screenIndex, -1),
    );
    distance = min(late, early);
  }
  distances[screenIndex] = distance;
}

@compute @workgroup_size(64)
fn colorize(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.windowCount) {
    return;
  }
  let screenIndex = i32(gid.x);
  let sigma = max(params.colorFalloffSigma, 0.0001);
  let left = i32(params.colorWindowLeft);
  let right = i32(params.colorWindowRight);

  var errorSum = 0.0;
  var errorWeight = 0.0;
  var missSum = 0.0;

  for (var offset = -left; offset <= right; offset += 1) {
    let neighbor = screenIndex + offset;
    if (neighbor < 0 || neighbor >= i32(params.windowCount)) {
      continue;
    }
    let distance = distances[neighbor];
    if (distance == silent) {
      continue;
    }

    let normalized = f32(offset) / sigma;
    let weight = exp(-0.5 * normalized * normalized);
    if (distance == alone) {
      missSum += weight;
    } else {
      errorSum += weight * distance;
      errorWeight += weight;
    }
  }

  var smoothedError = 0.0;
  if (errorWeight > 0.0) {
    smoothedError = errorSum / errorWeight;
  }
  var timingMiss = 0.0;
  if (errorWeight + missSum > 0.0) {
    timingMiss = missSum / (errorWeight + missSum);
  }

  verdict[targetSlot(screenIndex)] = vec2<f32>(smoothedError, timingMiss);
}
`;
