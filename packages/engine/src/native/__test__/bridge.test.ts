import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNativeBridge,
  nativeEngineChosen,
  readNativeEvent,
} from '../bridge.js';

const asJson = (words: (number | string)[]): unknown =>
  JSON.parse(JSON.stringify({ type: 'events', words }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the engine of the page', () => {
  it('is the native one only where the app marks the page', () => {
    const tauri = { isTauri: true, __TAURI_INTERNALS__: { plugins: {} } };
    vi.stubGlobal('window', tauri);
    expect(nativeEngineChosen()).toBe(false);
    vi.stubGlobal('window', { ...tauri, musetricNativeEngine: true });
    expect(nativeEngineChosen()).toBe(true);
  });
});

describe('the events of the native engine on the page', () => {
  it('gives back the words that travel by name', () => {
    const event = readNativeEvent(
      asJson([3, 'Infinity', 1.5, '-Infinity', 'NaN', 0]),
    );
    expect(event.type).toBe('events');
    if (event.type !== 'events') {
      return;
    }
    expect(event.words.slice(0, 4)).toEqual([
      3,
      Number.POSITIVE_INFINITY,
      1.5,
      Number.NEGATIVE_INFINITY,
    ]);
    expect(Number.isNaN(event.words[4])).toBe(true);
    expect(event.words[5]).toBe(0);
  });

  it('fails the engine with a batch it cannot read', () => {
    const event = readNativeEvent(
      JSON.parse(JSON.stringify({ type: 'events', words: [1, 'loud', 2] })),
    );
    expect(event.type).toBe('failed');
    if (event.type === 'failed') {
      expect(event.reason).toMatch(/could not read/u);
    }
  });
});

describe('what the page sends the native engine', () => {
  it('arrives in the order sent, however long each takes on the way', async () => {
    const arrived: string[] = [];
    const waysMs = new Map([
      ['plugin:engine|mount', 20],
      ['plugin:engine|command', 1],
    ]);
    const invoke = async (command: string) => {
      await new Promise((done) => {
        setTimeout(done, waysMs.get(command));
      });
      arrived.push(command);
      if (command === 'plugin:engine|mount') {
        throw new Error('refused');
      }
    };
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
    const bridge = createNativeBridge();

    const mounted = bridge.mount({
      projectId: 1,
      frameCount: 0,
      stems: [],
      takes: [],
      residentPageLimit: 0,
    });
    const played = bridge.command([0]);

    await expect(mounted).rejects.toThrow('refused');
    await played;
    expect(arrived).toEqual(['plugin:engine|mount', 'plugin:engine|command']);
  });
});
