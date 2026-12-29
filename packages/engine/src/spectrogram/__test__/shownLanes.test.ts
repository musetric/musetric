import {
  defaultSpectrogramConfig,
  type SpectrogramShownTo,
} from '@musetric/spectrogram';
import { describe, expect, it } from 'vitest';
import { createShownLanes } from '../shownLanes.worker.js';

const { lanes } = defaultSpectrogramConfig;

const ask = (shownTo: SpectrogramShownTo) => ({
  lanes: { ...lanes, recording: { ...lanes.recording, shownTo } },
});

const createLanes = () => {
  const shown = createShownLanes();
  return {
    remember: shown.remember,
    read: (sungIsDrawn: boolean) =>
      shown.read(sungIsDrawn).lanes?.recording.shownTo,
  };
};

describe('the recording under a try', () => {
  it('stands up to the loop until the first sound of the try is there', () => {
    const shown = createLanes();
    shown.remember(ask('litStart'));

    expect(shown.read(false)).toBe('litStart');
    expect(shown.read(true)).toBe('playhead');
  });

  it('stays with the playhead once the sung try is put away', () => {
    const shown = createLanes();
    shown.remember(ask('litStart'));
    shown.read(true);

    shown.remember({});
    expect(shown.read(false)).toBe('playhead');
    shown.remember(ask('litStart'));
    expect(shown.read(false)).toBe('playhead');
  });

  it('stands again under the count of the next try', () => {
    const shown = createLanes();
    shown.remember(ask('litStart'));
    shown.read(true);
    shown.remember(ask('end'));

    expect(shown.read(false)).toBeUndefined();
    shown.remember(ask('litStart'));
    expect(shown.read(false)).toBe('litStart');
  });
});
