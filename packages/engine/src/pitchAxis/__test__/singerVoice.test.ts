import { type PitchSpan } from '@musetric/spectrogram';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEpochMs } from '../../common/epochTime.cross.js';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { createEnginePosition } from '../../player/position.js';
import { createEngineView } from '../../view.js';
import { createPitchAxisReader, fromFrequencyRange } from '../axis.cross.js';

const sampleRate = 100;
const stepSeconds = 0.005;
const heardMs = 100;
const heardSteps = heardMs / 1000 / stepSeconds;
const height = 24 * 22;

const setPlaying = (state: EngineStoreState, playing: boolean) => {
  state.transport = { ...state.transport, playing };
};

const openSong = () => {
  const store = createStore<EngineStoreState>({ ...initialEngineState });
  const position = createEnginePosition();
  const view = createEngineView({ store, position, sampleRate });
  view.setPictureHeight(height);
  view.setLeadVoice({
    line: Array.from({ length: 6000 }, () => 6200),
  });
  store.update((state) => {
    setPlaying(state, true);
  });
  const readSpan = (): PitchSpan => fromFrequencyRange(view.pitchAxis.read());
  let seconds = 0;
  const sing = async (semitone: number, forSeconds: number) => {
    for (let sung = 0; sung < forSeconds; sung += heardMs / 1000) {
      view.hearSinger({
        startSeconds: seconds,
        stepSeconds,
        semitones: Array.from({ length: heardSteps }, () => semitone),
      });
      seconds += heardMs / 1000;
      position.write(seconds * sampleRate);
      await vi.advanceTimersByTimeAsync(heardMs);
    }
  };
  return { store, view, readSpan, sing };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => {
      callback(performance.now());
    }, 20),
  );
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => {
    clearTimeout(frame);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('The view opened by the voice of the singer', () => {
  it('stands while the voice is in it', async () => {
    const { readSpan, sing, store } = openSong();
    const place = readSpan();
    await sing(place.high - 1, 3);
    expect(readSpan()).toEqual(place);
    expect(store.get().voiceOpening).toBeUndefined();
  });

  it('opens on the side of the voice and closes 5 s after it came back', async () => {
    const { readSpan, sing } = openSong();
    const place = readSpan();
    await sing(place.high + 3, 0.2);
    expect(readSpan()).toEqual(place);
    await sing(place.high + 3, 1.3);
    expect(readSpan().high).toBeGreaterThan(place.high + 4);
    expect(readSpan().low).toBe(place.low);
    await sing(62, 5);
    expect(readSpan().high).toBeGreaterThan(place.high + 4);
    await sing(62, 7);
    expect(readSpan().high).toBeCloseTo(place.high, 1);
  });

  it('is not opened by a slip', async () => {
    const { readSpan, sing } = openSong();
    const place = readSpan();
    for (let slip = 0; slip < 5; slip += 1) {
      await sing(place.low - 7, 0.1);
      await sing(62, 0.5);
    }
    expect(readSpan()).toEqual(place);
  });

  it('opens no further than the thinnest rows and then points at the voice', async () => {
    const { readSpan, sing, store } = openSong();
    await sing(readSpan().high + 60, 2.5);
    const opened = readSpan();
    expect(opened.high - opened.low).toBeCloseTo(height / 8.5, 1);
    expect(store.get().voiceBeyond).toBe('above');
    await sing(62, 0.5);
    expect(store.get().voiceBeyond).toBeUndefined();
  });

  it('keeps a chosen size and points at the voice at once', async () => {
    const { readSpan, sing, store, view } = openSong();
    view.chooseFrequencyRange({ minFrequency: 220, maxFrequency: 440 });
    view.settleFrequencyRange();
    await sing(62, 1);
    const chosen = readSpan();
    await sing(chosen.low - 3, 0.1);
    expect(store.get().voiceBeyond).toBe('below');
    await sing(chosen.low - 3, 2);
    expect(readSpan()).toEqual(chosen);
  });

  it('stays open while the song is stopped', async () => {
    const { readSpan, sing, store } = openSong();
    const place = readSpan();
    await sing(place.high + 3, 2);
    store.update((state) => {
      setPlaying(state, false);
    });
    await vi.advanceTimersByTimeAsync(20000);
    expect(readSpan().high).toBeGreaterThan(place.high + 4);
    store.update((state) => {
      setPlaying(state, true);
    });
    await vi.advanceTimersByTimeAsync(12000);
    expect(readSpan().high).toBeCloseTo(place.high, 3);
  });

  it('is read the same by the picture without a message a frame', async () => {
    const { readSpan, sing, store, view } = openSong();
    let changes = 0;
    store.subscribe(
      (state) => state.voiceOpening,
      () => {
        changes += 1;
      },
    );
    await sing(readSpan().high + 3, 0.6);
    const picture = createPitchAxisReader(
      view.pitchAxis.readAxis(),
      store.get().voiceOpening,
    );
    expect(
      picture.read({
        seconds: view.pitchAxis.readSeconds(),
        epochMs: readEpochMs(),
        playing: true,
      }),
    ).toEqual(readSpan());
    expect(picture.isMoving(readEpochMs())).toBe(true);
    await sing(readSpan().high + 3, 3);
    expect(changes).toBeLessThan(4);
  });
});
