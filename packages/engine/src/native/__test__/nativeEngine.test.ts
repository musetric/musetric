import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { createNativeEngineParts } from '../nativeEngine.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const unusedOutput = {} as EngineAudioOutput;

const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)';
const android = 'Mozilla/5.0 (Linux; Android 10; K)';

const partsOn = (userAgent: string, maxTouchPoints: number) => {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
  return createNativeEngineParts(48_000);
};

const monitoringOn = (userAgent: string, maxTouchPoints: number) =>
  partsOn(userAgent, maxTouchPoints).monitoring;

const takesOutSongOn = (userAgent: string, maxTouchPoints: number) =>
  partsOn(userAgent, maxTouchPoints).createVoiceLevel(unusedOutput)
    .takesOutSong;

describe('the voice of the native engine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is not played on a computer', () => {
    expect(monitoringOn(mac, 0)).toBe('notOnComputer');
    expect(monitoringOn(windows, 10)).toBe('notOnComputer');
  });

  it('is played on a phone', () => {
    expect(monitoringOn(iphone, 5)).toBeTypeOf('object');
    expect(monitoringOn(android, 5)).toBeTypeOf('object');
  });
});

describe('the voice level of the native engine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('takes the song out on every system, since each marks a take on the speaker', () => {
    expect(takesOutSongOn(android, 5)).toBe(true);
    expect(takesOutSongOn(windows, 10)).toBe(true);
    expect(takesOutSongOn(mac, 0)).toBe(true);
    expect(takesOutSongOn(iphone, 5)).toBe(true);
  });
});
