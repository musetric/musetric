import { centsDistanceWgsl } from '../common/centsDistance.wgsl.js';
import { drawParamsStruct } from './params.wgsl.js';

export const fragmentShader = `
${drawParamsStruct}

@group(0) @binding(0) var<uniform> drawParams : DrawParams;
@group(0) @binding(1) var spectrogramSampler : sampler;
@group(0) @binding(2) var spectrogramTextures : texture_2d_array<f32>;
@group(0) @binding(3) var<storage, read> referenceLine : array<f32>;
@group(0) @binding(4) var<storage, read> targetLine : array<f32>;
@group(0) @binding(5) var<storage, read> targetVerdicts : array<vec2f>;
@group(0) @binding(6) var<storage, read> lineColumns : array<vec4f>;

fn midiAtFrequency(frequency: f32) -> f32 {
  return 69.0 + 12.0 * log2(frequency / 440.0);
}

fn frequencyAtPixel(pixelY: u32, height: f32) -> f32 {
  let ratio = 1.0 - f32(pixelY) / max(1.0, height - 1.0);
  return exp(drawParams.frequencyMap.x + drawParams.frequencyMap.y * ratio);
}

fn evenRowShare(pixelY: u32, height: f32) -> f32 {
  let rowsPerPixel = 12.0 * drawParams.frequencyMap.y /
    (log(2.0) * max(1.0, height - 1.0));
  let place = midiAtFrequency(frequencyAtPixel(pixelY, height)) + 0.5;
  let row = floor(place);
  let toEdge = min(place - row, row + 1.0 - place) / rowsPerPixel;
  let own = min(1.0, 0.5 + toEdge);
  return select(1.0 - own, own, i32(row) % 2 == 0);
}

fn pixelYAtFrequency(frequency: f32, height: f32) -> f32 {
  let ratio = (log(frequency) - drawParams.frequencyMap.x) /
    drawParams.frequencyMap.y;
  return (1.0 - ratio) * max(1.0, height - 1.0);
}

${centsDistanceWgsl}

fn spanReachesPixel(span: vec2f, pointY: f32, height: f32, reachPixels: f32) -> bool {
  let logPerPixel = drawParams.frequencyMap.y / max(1.0, height - 1.0);
  let reach = reachPixels * logPerPixel;
  let pixel = drawParams.frequencyMap.x +
    drawParams.frequencyMap.y * (1.0 - pointY / max(1.0, height - 1.0));
  return pixel >= span.x - reach && pixel <= span.y + reach;
}

fn maskReachPixels(widthCents: f32, height: f32) -> f32 {
  let centsPerPixel = 1200.0 * drawParams.frequencyMap.y /
    (log(2.0) * max(1.0, height - 1.0));
  return 7.0 * max(1.0, widthCents / centsPerPixel) + 1.0;
}

fn distanceToSegment(point: vec2f, start: vec2f, end: vec2f) -> f32 {
  let offset = point - start;
  let segment = end - start;
  let segmentLength = dot(segment, segment);
  if (segmentLength <= 0.000001) {
    return length(offset);
  }

  let amount = clamp(dot(offset, segment) / segmentLength, 0.0, 1.0);
  return length(offset - segment * amount);
}

fn segmentLineMask(
  point: vec2f,
  height: f32,
  startIndex: u32,
  startFrequency: f32,
  endIndex: u32,
  endFrequency: f32,
  widthCents: f32,
) -> f32 {
  if (
    startFrequency <= 0.0 ||
    endFrequency <= 0.0 ||
    centsDistance(startFrequency, endFrequency) > drawParams.overlayTuning.z
  ) {
    return 0.0;
  }

  let centsPerPixel = 1200.0 * drawParams.frequencyMap.y /
    (log(2.0) * max(1.0, height - 1.0));
  let widthPixels = max(1.0, widthCents / centsPerPixel);
  let start = vec2f(
    f32(startIndex) + 0.5,
    pixelYAtFrequency(startFrequency, height),
  );
  let end = vec2f(f32(endIndex) + 0.5, pixelYAtFrequency(endFrequency, height));
  let normalizedDistance = distanceToSegment(point, start, end) / widthPixels;
  return exp(-0.5 * normalizedDistance * normalizedDistance);
}

fn verdictColor(distance: f32) -> vec3f {
  let matchThreshold = max(drawParams.comparisonThresholds.x, 0.0);
  let closeThreshold = max(
    drawParams.comparisonThresholds.y,
    matchThreshold + 0.001,
  );
  let missThreshold = max(
    drawParams.comparisonThresholds.z,
    closeThreshold + 0.001,
  );
  let closeBlend = smoothstep(matchThreshold, closeThreshold, distance);
  let missBlend = smoothstep(closeThreshold, missThreshold, distance);
  let color = mix(
    drawParams.recordingMatchColor.xyz,
    drawParams.recordingCloseColor.xyz,
    closeBlend,
  );
  return mix(color, drawParams.recordingMissColor.xyz, missBlend);
}

fn targetTint(verdict: vec2f) -> vec3f {
  let pitchColor = verdictColor(verdict.x);
  return mix(
    pitchColor,
    drawParams.recordingTimingMissColor.xyz,
    clamp(verdict.y, 0.0, 1.0),
  );
}

fn lineMaskAtPixel(
  point: vec2f,
  width: u32,
  height: f32,
  x: u32,
  centerFrequency: f32,
  previousFrequency: f32,
  nextFrequency: f32,
  widthCents: f32,
) -> f32 {
  if (centerFrequency <= 0.0) {
    return 0.0;
  }

  let frequency = frequencyAtPixel(u32(point.y), height);
  let distance = centsDistance(frequency, centerFrequency);
  let normalizedDistance = distance / widthCents;
  var mask = clamp(
    exp(-0.5 * normalizedDistance * normalizedDistance) * drawParams.overlayTuning.y,
    0.0,
    1.0,
  );
  if (x > 0u && previousFrequency > 0.0) {
    mask = max(
      mask,
      segmentLineMask(
        point,
        height,
        x - 1u,
        previousFrequency,
        x,
        centerFrequency,
        widthCents,
      ),
    );
  }
  if (x + 1u < width && nextFrequency > 0.0) {
    mask = max(
      mask,
      segmentLineMask(
        point,
        height,
        x,
        centerFrequency,
        x + 1u,
        nextFrequency,
        widthCents,
      ),
    );
  }
  return mask;
}

fn segmentDistance(
  point: vec2f,
  height: f32,
  startIndex: u32,
  startFrequency: f32,
  endIndex: u32,
  endFrequency: f32,
) -> f32 {
  if (
    startFrequency <= 0.0 ||
    endFrequency <= 0.0 ||
    centsDistance(startFrequency, endFrequency) > drawParams.overlayTuning.z
  ) {
    return height;
  }

  let start = vec2f(
    f32(startIndex) + 0.5,
    pixelYAtFrequency(startFrequency, height) + 0.5,
  );
  let end = vec2f(
    f32(endIndex) + 0.5,
    pixelYAtFrequency(endFrequency, height) + 0.5,
  );
  return distanceToSegment(point, start, end);
}

fn lineDistanceAtPixel(
  point: vec2f,
  width: u32,
  height: f32,
  x: u32,
  centerFrequency: f32,
  previousFrequency: f32,
  nextFrequency: f32,
) -> f32 {
  if (centerFrequency <= 0.0) {
    return height;
  }

  var distance = abs(point.y - pixelYAtFrequency(centerFrequency, height) - 0.5);
  if (x > 0u && previousFrequency > 0.0) {
    distance = min(
      distance,
      segmentDistance(point, height, x - 1u, previousFrequency, x, centerFrequency),
    );
  }
  if (x + 1u < width && nextFrequency > 0.0) {
    distance = min(
      distance,
      segmentDistance(point, height, x, centerFrequency, x + 1u, nextFrequency),
    );
  }
  return distance;
}

fn cornerCoverage(point: vec2f, center: vec2f, radius: f32) -> f32 {
  return clamp(radius - distance(point, center) + 0.5, 0.0, 1.0);
}

fn bandCornerCoverage(point: vec2f, top: f32, bottom: f32, width: f32) -> f32 {
  let radius = drawParams.laneLayout.y;
  var centerY = 0.0;
  if (point.y < top + radius) {
    centerY = top + radius;
  } else if (point.y > bottom - radius) {
    centerY = bottom - radius;
  } else {
    return 1.0;
  }
  if (point.x < radius) {
    return cornerCoverage(point, vec2f(radius, centerY), radius);
  }
  if (point.x > width - radius) {
    return cornerCoverage(point, vec2f(width - radius, centerY), radius);
  }
  return 1.0;
}

fn litShare(x: f32) -> f32 {
  let shown = clamp(x - drawParams.litColumns.x + 0.5, 0.0, 1.0) *
    clamp(drawParams.litColumns.y - x + 0.5, 0.0, 1.0);
  return mix(0.45, 1.0, shown);
}

fn stripeCoverage(distance: f32, halfWidth: f32) -> f32 {
  return 1.0 - smoothstep(halfWidth - 0.5, halfWidth + 0.5, distance);
}

fn slotForScreenX(baseSlot: u32, screenX: u32, width: u32) -> u32 {
  return (baseSlot + screenX) % width;
}

fn ringU(baseSlot: u32, phase: f32, positionX: f32, width: f32) -> f32 {
  let column = clamp(positionX + phase, 0.5, width - 0.5);
  return (f32(baseSlot) + column) / width;
}

fn sampleSpectrogram(u: f32, y: u32, layer: u32, textureHeight: u32) -> f32 {
  let v = (f32(y) + 0.5) / f32(textureHeight);
  return textureSampleLevel(spectrogramTextures, spectrogramSampler, vec2f(u, v), layer, 0.0).r;
}

fn sampleBandSpectrogram(
  u: f32,
  bandY: u32,
  bandHeight: u32,
  layer: u32,
  textureHeight: u32,
) -> f32 {
  let rowsPerPixel = f32(textureHeight - 1u) / f32(max(bandHeight, 2u) - 1u);
  let firstRow = min(
    u32(floor(f32(bandY) * rowsPerPixel + 0.5)),
    textureHeight - 1u,
  );
  let lastRow = clamp(
    u32(floor(f32(bandY + 1u) * rowsPerPixel + 0.5)),
    firstRow + 1u,
    textureHeight,
  );
  var value = 0.0;
  for (var row = firstRow; row < lastRow; row += 1u) {
    value = max(value, sampleSpectrogram(u, row, layer, textureHeight));
  }
  return value;
}

struct ColumnBlend {
  center: u32,
  near: u32,
  share: f32,
};

fn blendColumns(pointX: f32, width: u32) -> ColumnBlend {
  let center = min(u32(max(pointX, 0.0)), width - 1u);
  let offset = pointX - f32(center) - 0.5;
  if (offset < 0.0) {
    return ColumnBlend(center, max(center, 1u) - 1u, -offset);
  }
  return ColumnBlend(center, min(center + 1u, width - 1u), offset);
}

fn referenceFrequencyAt(x: i32, width: u32) -> f32 {
  if (x < 0 || x >= i32(width)) {
    return 0.0;
  }
  return referenceLine[slotForScreenX(drawParams.ringSlots.z, u32(x), width)];
}

fn targetFrequencyAt(x: i32, width: u32) -> f32 {
  if (x < 0 || x >= i32(width)) {
    return 0.0;
  }
  return targetLine[slotForScreenX(drawParams.ringSlots.w, u32(x), width)];
}

fn referenceMaskAt(x: u32, point: vec2f, width: u32, height: f32) -> f32 {
  let widthCents = drawParams.lineWidths.y;
  let reach = maskReachPixels(widthCents, height);
  if (!spanReachesPixel(lineColumns[x].xy, point.y, height, reach)) {
    return 0.0;
  }
  let column = i32(x);
  return lineMaskAtPixel(
    point,
    width,
    height,
    x,
    referenceFrequencyAt(column, width),
    referenceFrequencyAt(column - 1, width),
    referenceFrequencyAt(column + 1, width),
    widthCents,
  );
}

fn targetMasksAt(
  x: u32,
  point: vec2f,
  width: u32,
  height: f32,
  outlined: bool,
) -> vec2f {
  let widthCents = drawParams.lineWidths.x;
  let halfWidth = 0.5 * drawParams.lineWidths.z;
  let outline = drawParams.lineWidths.w;
  let reach = select(
    maskReachPixels(widthCents, height),
    halfWidth + outline + 2.0,
    outlined,
  );
  if (!spanReachesPixel(lineColumns[x].zw, point.y, height, reach)) {
    return vec2f(0.0);
  }
  let column = i32(x);
  let frequency = targetFrequencyAt(column, width);
  let previous = targetFrequencyAt(column - 1, width);
  let next = targetFrequencyAt(column + 1, width);
  if (outlined) {
    let distance = lineDistanceAtPixel(
      point,
      width,
      height,
      x,
      frequency,
      previous,
      next,
    );
    return vec2f(
      stripeCoverage(distance, halfWidth),
      stripeCoverage(distance, halfWidth + outline),
    );
  }
  return vec2f(
    lineMaskAtPixel(point, width, height, x, frequency, previous, next, widthCents),
    0.0,
  );
}

fn targetColorAt(x: u32, width: u32, weight: f32) -> vec3f {
  if (weight <= 0.0) {
    return vec3f(0.0);
  }
  let slot = slotForScreenX(drawParams.ringSlots.w, x, width);
  return targetTint(targetVerdicts[slot]) * weight;
}

@fragment
fn main(@location(0) uv: vec2f, @builtin(position) position: vec4f) -> @location(0) vec4f {
  let dimensions = textureDimensions(spectrogramTextures);
  let width = dimensions.x;
  let textureHeight = dimensions.y;
  let y = min(u32(position.y), textureHeight - 1u);
  let phases = drawParams.columnPhases;
  let stacked = drawParams.visibility.x != 0u && drawParams.visibility.y != 0u;
  let laneGap = min(u32(drawParams.laneLayout.x), textureHeight);
  let splitRow = select(textureHeight, (textureHeight - laneGap) / 2u, stacked);
  let gapEnd = select(textureHeight, splitRow + laneGap, stacked);
  if (y >= splitRow && y < gapEnd) {
    return vec4f(0.0);
  }
  let recordingBand = stacked && y >= gapEnd;
  let bandTop = select(0u, gapEnd, recordingBand);
  let bandHeight = select(splitRow, textureHeight - gapEnd, recordingBand);
  let bandY = y - bandTop;

  var color = drawParams.background.xyz;
  if (drawParams.noteVisibility.x != 0u) {
    let share = evenRowShare(bandY, f32(bandHeight));
    color = mix(
      color,
      drawParams.foreground.xyz,
      drawParams.overlayTuning.x * share,
    );
  }
  let recordingShown = recordingBand || drawParams.visibility.x == 0u;
  let laneVisible = select(
    drawParams.visibility.x,
    drawParams.visibility.y,
    recordingShown,
  );
  let recordingSpectrumShown = recordingShown && laneVisible != 0u;
  if (laneVisible != 0u) {
    let intensity = sampleBandSpectrogram(
      ringU(
        select(drawParams.ringSlots.x, drawParams.ringSlots.y, recordingShown),
        select(phases.x, phases.y, recordingShown),
        position.x,
        f32(width),
      ),
      bandY,
      bandHeight,
      select(0u, 1u, recordingShown),
      textureHeight,
    );
    color = min(color + drawParams.foreground.xyz * intensity, vec3f(1.0));
  }

  let bandPointY = position.y - f32(bandTop);
  let bandPixelHeight = f32(bandHeight);

  var referenceMask = 0.0;
  if (!recordingSpectrumShown && drawParams.visibility.z != 0u) {
    let point = vec2f(position.x + phases.z, bandPointY);
    let columns = blendColumns(point.x, width);
    referenceMask = mix(
      referenceMaskAt(columns.center, point, width, bandPixelHeight),
      referenceMaskAt(columns.near, point, width, bandPixelHeight),
      columns.share,
    );
  }

  var targetWeights = vec2f(0.0);
  var targetOutlineMask = 0.0;
  var targetColor = vec3f(0.0);
  if (!recordingSpectrumShown && drawParams.visibility.w != 0u) {
    let point = vec2f(position.x + phases.w, bandPointY);
    let columns = blendColumns(point.x, width);
    let outlined = laneVisible != 0u;
    let center = targetMasksAt(columns.center, point, width, bandPixelHeight, outlined);
    let near = targetMasksAt(columns.near, point, width, bandPixelHeight, outlined);
    let shares = vec2f(1.0 - columns.share, columns.share);
    targetWeights = vec2f(center.x, near.x) * shares;
    targetOutlineMask = dot(vec2f(center.y, near.y), shares);
    targetColor = targetColorAt(columns.center, width, targetWeights.x) +
      targetColorAt(columns.near, width, targetWeights.y);
  }

  let referenceLineColor = vec3f(1.0);
  color = mix(color, referenceLineColor, referenceMask);
  color = mix(color, drawParams.background.xyz, targetOutlineMask);
  color = color * (1.0 - targetWeights.x - targetWeights.y) + targetColor;
  color *= litShare(position.x);

  let coverage = bandCornerCoverage(
    position.xy,
    f32(bandTop),
    f32(bandTop + bandHeight),
    f32(width),
  );
  return round(vec4f(color * coverage, coverage) * 255.0) / 255.0;
}
`;
