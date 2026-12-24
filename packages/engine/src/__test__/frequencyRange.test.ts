import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../common/store.js';
import {
  getAsideSemitones,
  getFrequencyRange,
  getMostSemitones,
  getSpectrumPart,
  isFrequencyRangeByHand,
} from '../frequencyRange.js';
import { type EngineStoreState, initialEngineState } from '../ownState.js';
import { type FrequencyRange, type SpectrogramViewMode } from '../state.js';
import { createEngineView } from '../view.js';

const frequencyOf = (semitone: number) => 440 * 2 ** ((semitone - 69) / 12);
const semitoneOf = (frequency: number) => 12 * Math.log2(frequency / 440) + 69;

const rangeOf = (low: number, high: number): FrequencyRange => ({
  minFrequency: frequencyOf(low),
  maxFrequency: frequencyOf(high),
});

const usual: Record<SpectrogramViewMode, FrequencyRange> = {
  notes: rangeOf(50, 74),
  spectrum: rangeOf(40, 120),
};

const openSong = (spectrogramView: SpectrogramViewMode = 'notes') => {
  const store = createStore<EngineStoreState>({
    ...initialEngineState,
    spectrogramView,
    frequencyRanges: usual,
  });
  const view = createEngineView(store);
  const read = () => {
    const { minFrequency, maxFrequency } = getFrequencyRange(store.get());
    return [semitoneOf(minFrequency), semitoneOf(maxFrequency)].map(
      (semitone) => Math.round(semitone * 100) / 100,
    );
  };
  return { store, view, read };
};

const frameMs = 20;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => {
      callback(performance.now());
    }, frameMs),
  );
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => {
    clearTimeout(frame);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('A size of the notes chosen by two fingers', () => {
  it('stays, and the usual one comes back in half a second when asked', () => {
    const { store, view, read } = openSong();
    view.chooseFrequencyRange(rangeOf(56, 70));
    view.settleFrequencyRange();
    expect(read()).toEqual([56, 70]);
    expect(isFrequencyRangeByHand(store.get())).toBe(true);

    view.chooseUsualFrequencyRange();
    expect(isFrequencyRangeByHand(store.get())).toBe(false);
    expect(read()).toEqual([56, 70]);
    vi.advanceTimersByTime(250);
    const [low, high] = read();
    expect(low).toBeGreaterThan(50);
    expect(low).toBeLessThan(56);
    expect(high).toBeGreaterThan(70);
    expect(high).toBeLessThan(74);
    vi.advanceTimersByTime(250 + frameMs);
    expect(read()).toEqual([50, 74]);
  });

  it('is no choice within 7 % of the usual size, wherever it stands', () => {
    const { store, view, read } = openSong();
    view.chooseFrequencyRange(rangeOf(54, 77));
    view.settleFrequencyRange();
    expect(isFrequencyRangeByHand(store.get())).toBe(false);
    expect(read()).toEqual([54, 77]);
    vi.advanceTimersByTime(1000 + frameMs);
    expect(read()).toEqual([50, 74]);
  });

  it('is what a look aside comes back to', () => {
    const { view, read } = openSong();
    view.chooseFrequencyRange(rangeOf(56, 70));
    view.moveFrequencyRange(rangeOf(60, 74));
    expect(read()).toEqual([60, 74]);
    view.glideFromAside('itself');
    vi.advanceTimersByTime(1000 + frameMs);
    expect(read()).toEqual([56, 70]);
  });

  it('keeps its place under the notes when their key changes', () => {
    const { store, view, read } = openSong();
    view.chooseFrequencyRange(rangeOf(56, 70));
    store.update((state) => {
      state.transposeSemitones = 2;
    });
    expect(read()).toEqual([58, 72]);
  });

  it('stays in Notes while Spectrum is looked at', () => {
    const { store, view, read } = openSong();
    view.chooseFrequencyRange(rangeOf(56, 70));
    view.setSpectrogramView('spectrum');
    expect(read()).toEqual([40, 120]);
    expect(isFrequencyRangeByHand(store.get())).toBe(false);
    view.setSpectrogramView('notes');
    expect(read()).toEqual([56, 70]);
  });
});

describe('A look aside in Notes', () => {
  it('is no choice, and a seek ends it at once', () => {
    const { store, view, read } = openSong();
    view.moveFrequencyRange(rangeOf(57, 81));
    expect(isFrequencyRangeByHand(store.get())).toBe(false);
    expect(getAsideSemitones(store.get())).toBeCloseTo(7);
    view.endAside();
    expect(read()).toEqual([50, 74]);
    expect(getAsideSemitones(store.get())).toBe(0);
  });

  it('stands where a press catches it on its way back', () => {
    const { view, read } = openSong();
    view.moveFrequencyRange(rangeOf(62, 86));
    view.glideFromAside('itself');
    vi.advanceTimersByTime(500);
    const caught = read();
    view.catchFrequencyGlide();
    vi.advanceTimersByTime(2000);
    expect(read()).toEqual(caught);
    view.glideFromAside('itself');
    vi.advanceTimersByTime(1000 + frameMs);
    expect(read()).toEqual([50, 74]);
  });

  it('begins from the picture seen when a hand moves it in a glide', () => {
    const { view, read } = openSong();
    view.moveFrequencyRange(rangeOf(62, 86));
    view.glideFromAside('press');
    vi.advanceTimersByTime(250);
    const [low, high] = read();
    view.moveFrequencyRange(rangeOf(low + 1, high + 1));
    vi.advanceTimersByTime(1000);
    expect(read()).toEqual([low + 1, high + 1]);
  });
});

describe('A part of Spectrum', () => {
  it('chosen by fingers is moved by one finger and stays there', () => {
    const { store, view, read } = openSong('spectrum');
    view.chooseFrequencyRange(rangeOf(60, 84));
    view.settleFrequencyRange();
    view.moveFrequencyRange(rangeOf(70, 94));
    view.glideFromAside('itself');
    vi.advanceTimersByTime(2000);
    expect(read()).toEqual([70, 94]);
    expect(getSpectrumPart(store.get())).toBeUndefined();
  });

  it('from the menu is a half of the range, a little over the other', () => {
    const { store, view, read } = openSong('spectrum');
    expect(getSpectrumPart(store.get())).toBe('whole');
    view.chooseSpectrumPart('low');
    vi.advanceTimersByTime(500 + frameMs);
    expect(read()).toEqual([40, 81.6]);
    expect(getSpectrumPart(store.get())).toBe('low');
    view.chooseSpectrumPart('high');
    vi.advanceTimersByTime(500 + frameMs);
    expect(read()).toEqual([78.4, 120]);
    expect(getSpectrumPart(store.get())).toBe('high');
    view.chooseSpectrumPart('whole');
    vi.advanceTimersByTime(500 + frameMs);
    expect(read()).toEqual([40, 120]);
    expect(isFrequencyRangeByHand(store.get())).toBe(false);
  });

  it('is not there after one finger on the whole range, which can be asked back', () => {
    const { store, view, read } = openSong('spectrum');
    view.moveFrequencyRange(rangeOf(30, 110));
    expect(isFrequencyRangeByHand(store.get())).toBe(true);
    view.chooseUsualFrequencyRange();
    vi.advanceTimersByTime(500 + frameMs);
    expect(read()).toEqual([40, 120]);
    expect(isFrequencyRangeByHand(store.get())).toBe(false);
  });
});

describe('The largest size', () => {
  it('is 48 semitones in Notes, or the usual one when that is larger', () => {
    const { store, view } = openSong();
    expect(getMostSemitones(store.get())).toBe(48);
    view.setFrequencyRanges({ ...usual, notes: rangeOf(30, 82) });
    expect(getMostSemitones(store.get())).toBeCloseTo(52);
    view.setSpectrogramView('spectrum');
    expect(getMostSemitones(store.get())).toBeUndefined();
  });
});
