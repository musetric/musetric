import { type EnginePlayback } from './playback.js';
import { type EnginePosition } from './position.js';

const noop = (): void => undefined;

export const createEngineStubPlayback = (
  position: EnginePosition,
): EnginePlayback => ({
  boot: async () => Promise.resolve(false),
  readPauses: () => 0,
  readPlaying: () => false,
  play: async () => Promise.resolve(false),
  stop: async () => Promise.resolve(0),
  readHeardFrame: () => position.read(),
  readShownFrame: () => undefined,
  lead: noop,
  setFrozen: noop,
  seek: noop,
  startRecording: noop,
  flushRecording: async () => Promise.resolve(0),
  moveRun: noop,
  unmute: noop,
  sendTempoRatio: noop,
  sendTranspose: noop,
  sendVoice: noop,
  sendMetronome: noop,
  sendTrackVolume: noop,
  sendTrackVolumes: noop,
  publishRange: noop,
  sendRange: noop,
  sendLatency: noop,
  measure: async () =>
    Promise.reject(new Error('The player has not started yet')),
});
