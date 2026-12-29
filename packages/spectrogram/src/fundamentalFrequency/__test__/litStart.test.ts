import { describe, expect, it } from 'vitest';
import { buildConfig, createTone } from '../../__test__/common.js';
import { device, withProcessor } from '../../__test__/processor.fixtures.js';
import { type SpectrogramShownTo } from '../../config.cross.js';
import { defaultSpectrogramConfig } from '../../defaultConfig.cross.js';
import { type SpectrogramColumnValues } from '../../processor.js';

const { sampleRate, lanes } = defaultSpectrogramConfig;
const songSeconds = 8;
const loopStart = 4 * sampleRate;
const frequency = 220;
const recording = createTone(songSeconds * sampleRate, frequency, sampleRate);

type Picture = {
  line: SpectrogramColumnValues;
  energy: SpectrogramColumnValues;
  columnStep: number;
};

const draw = async (
  shownTo: SpectrogramShownTo,
  playheadSeconds: number,
): Promise<Picture> => {
  const config = buildConfig({
    visibleTime: 4,
    playheadRatio: (playheadSeconds - 2) / 4,
    litSpan: { fromFrame: loopStart, toFrame: 6 * sampleRate },
    lanes: { ...lanes, recording: { ...lanes.recording, shownTo } },
  });
  return withProcessor({ device, config }, async (processor) => {
    const render = async () =>
      processor.render({ recording }, playheadSeconds / songSeconds);
    await render();
    while (processor.hasPendingWork()) {
      await render();
    }
    const line = await processor.readFundamentalLine('recording');
    const energy = await processor.readColumnEnergy('recording', frequency);
    if (!line || !energy) {
      throw new Error('the picture was not drawn');
    }
    return { line, energy, columnStep: line.columnStep };
  });
};

const split = (values: SpectrogramColumnValues) => {
  const first = Math.ceil(loopStart / values.columnStep) - values.baseColumn;
  return {
    before: Array.from(values.values.subarray(0, first)),
    inside: Array.from(values.values.subarray(first)),
  };
};

describe('a lane shown to the start of the lit span', () => {
  it('stands before it as at rest, on both sides of the playhead', async () => {
    const atRest = await draw('end', 3);
    const counted = await draw('litStart', 3);

    const line = split(atRest.line).before;
    const energy = split(atRest.energy).before;
    expect(line.filter((value) => value > 0).length).toBeGreaterThan(100);
    expect(split(counted.line).before).toEqual(line);
    expect(split(counted.energy).before).toEqual(energy);
  });

  it('shows nothing past it, wherever the playhead is', async () => {
    for (const playhead of [2.5, 3.9, 4.2]) {
      const counted = await draw('litStart', playhead);

      expect(Math.max(...split(counted.line).inside)).toBe(0);
      expect(Math.max(...split(counted.energy).inside)).toBeLessThan(
        Math.max(...split(counted.energy).before) / 1000,
      );
    }
  });
});
