import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { createEnginePosition } from '../../player/position.js';
import { type SpectrogramViewMode } from '../../state.js';
import { createEngineView } from '../../view.js';
import {
  type FrequencyRange,
  fromFrequencyRange,
  toFrequencyRange,
} from '../axis.cross.js';
import { getMostSemitones, getSpectrumPart, isRangeByHand } from '../spans.js';

const sampleRate = 100;

const rangeOf = (low: number, high: number): FrequencyRange =>
  toFrequencyRange({ low, high });

const partSteps = 3000;

const toLine = (cents: number[]): number[] =>
  cents.flatMap((value) => Array.from({ length: partSteps }, () => value));

const usualLine = toLine([6200, 6200]);
const usualHeight = 24 * 22;

const openSong = (
  spectrogramView: SpectrogramViewMode = 'notes',
  line: readonly number[] = usualLine,
) => {
  const store = createStore<EngineStoreState>({
    ...initialEngineState,
    spectrogramView,
  });
  const position = createEnginePosition();
  const view = createEngineView({ store, position, sampleRate });
  view.setPictureHeight(usualHeight);
  view.setLeadVoice({ line, spectrumRange: rangeOf(40, 120) });
  const read = () => {
    const { low, high } = fromFrequencyRange(view.pitchAxis.read());
    return [low, high].map((pitch) => Math.round(pitch * 100) / 100);
  };
  const seek = (seconds: number) => {
    position.write(seconds * sampleRate);
  };
  return { store, view, read, seek };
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
    expect(isRangeByHand(store.get())).toBe(true);

    view.chooseUsualFrequencyRange();
    expect(isRangeByHand(store.get())).toBe(false);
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
    expect(isRangeByHand(store.get())).toBe(false);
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
    expect(isRangeByHand(store.get())).toBe(false);
    view.setSpectrogramView('notes');
    expect(read()).toEqual([56, 70]);
  });
});

describe('A look aside in Notes', () => {
  it('is no choice, and a seek ends it at once', () => {
    const { store, view, read } = openSong();
    view.moveFrequencyRange(rangeOf(57, 81));
    expect(isRangeByHand(store.get())).toBe(false);
    expect(view.pitchAxis.readAsideSemitones()).toBeCloseTo(7);
    view.endAside();
    expect(read()).toEqual([50, 74]);
    expect(view.pitchAxis.readAsideSemitones()).toBe(0);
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
    expect(isRangeByHand(store.get())).toBe(false);
  });

  it('is not there after one finger on the whole range, which can be asked back', () => {
    const { store, view, read } = openSong('spectrum');
    view.moveFrequencyRange(rangeOf(30, 110));
    expect(isRangeByHand(store.get())).toBe(true);
    view.chooseUsualFrequencyRange();
    vi.advanceTimersByTime(500 + frameMs);
    expect(read()).toEqual([40, 120]);
    expect(isRangeByHand(store.get())).toBe(false);
  });
});

describe('The largest size', () => {
  it('is 48 semitones in Notes, or the usual one when that is larger', () => {
    const { store, view } = openSong('notes', toLine([3600, 8400]));
    expect(getMostSemitones(store.get())).toBe(48);
    view.setPictureHeight(52 * 14);
    expect(getMostSemitones(store.get())).toBe(52);
    view.setSpectrogramView('spectrum');
    expect(getMostSemitones(store.get())).toBeUndefined();
  });
});

describe('The place of the notes', () => {
  const risen = toLine([5000, 5000, 8600, 5000]);
  const inFirst = 10;
  const inThird = 75;

  it('goes with the song, to the same place after a seek', () => {
    const { read, seek } = openSong('notes', risen);
    seek(inFirst);
    expect(read()).toEqual([38, 62]);
    seek(inThird);
    expect(read()).toEqual([74, 98]);
    seek(inFirst);
    expect(read()).toEqual([38, 62]);
  });

  it('is led by the song at a chosen size too, from where the hand left it', () => {
    const { view, read, seek } = openSong('notes', risen);
    seek(inFirst);
    view.chooseFrequencyRange(rangeOf(45, 59));
    view.settleFrequencyRange();
    vi.advanceTimersByTime(500 + frameMs);
    expect(read()).toEqual([45, 59]);
    seek(inThird);
    const [low, high] = read();
    expect(high - low).toBeCloseTo(14);
    expect(low).toBeLessThan(86);
    expect(high).toBeGreaterThan(86);
  });

  it('stands still in a loop, planned once when its end rests', () => {
    const { store, read, seek } = openSong('notes', risen);
    seek(inFirst);
    store.update((state) => {
      state.range = { fromFrame: 7000, toFrame: 8000 };
    });
    expect(read()).toEqual([38, 62]);
    vi.advanceTimersByTime(150 + 500 + frameMs);
    expect(store.get().notesCourse).toEqual({
      center: 86,
      size: 24,
      moves: [],
    });
    expect(read()).toEqual([74, 98]);
  });

  it('has the size of the new height at once, and a look aside its middle', () => {
    const { view, read } = openSong();
    view.moveFrequencyRange(rangeOf(57, 81));
    view.setPictureHeight(280);
    expect(read()).toEqual([59, 79]);
    view.endAside();
    expect(read()).toEqual([52, 72]);
  });

  it('is the default one until the voice of the song is known', () => {
    const { store, view } = openSong();
    view.setLeadVoice(undefined);
    expect(store.get().notesCourse).toEqual(initialEngineState.notesCourse);
  });

  it('keeps a chosen size of a song whose voice is not known, after a seek too', () => {
    const { store, view, read, seek } = openSong();
    view.setLeadVoice(undefined);
    view.chooseFrequencyRange(rangeOf(56, 70));
    view.settleFrequencyRange();
    seek(40);
    view.setPictureHeight(usualHeight / 2);
    expect(read()).toEqual([56, 70]);
    expect(isRangeByHand(store.get())).toBe(true);
  });

  it('tells the names of the notes each step of a glide', async () => {
    const { view, read } = openSong();
    const seen: number[] = [];
    view.pitchAxis.subscribe(() => {
      seen.push(read()[0]);
    });
    view.moveFrequencyRange(rangeOf(62, 86));
    view.glideFromAside('press');
    await vi.advanceTimersByTimeAsync(500 + 2 * frameMs);
    expect(seen.length).toBeGreaterThan(20);
    expect(seen.at(-1)).toBe(50);
  });
});
