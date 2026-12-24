import { type StemType, stemTypes } from '@musetric/audio/es';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineLatency } from '../protocol.cross.js';
import {
  type EngineTrackKey,
  getInputShareFrameCount,
  getRecordingLatencyFrameCount,
} from '../state.js';
import { type PlayerOutboundMethods } from './protocol.cross.js';

const dbToGain = (db: number) => 10 ** (db / 20);

export type PlaybackSettings = {
  sendTempoRatio: () => void;
  sendTranspose: () => void;
  sendVoice: () => void;
  sendMetronome: () => void;
  sendTrackVolume: (track: EngineTrackKey) => void;
  sendTrackVolumes: () => void;
  publishRange: () => void;
  sendRange: () => void;
  sendLatency: () => void;
};

export type CreatePlaybackSettingsOptions = {
  port: { methods: PlayerOutboundMethods };
  store: Store<EngineStoreState>;
  sampleRate: number;
  nextCommand: () => number;
};

type OwnPlaybackSettings = PlaybackSettings & {
  readLatency: () => EngineLatency;
  followCycle: () => void;
};

export const createPlaybackSettings = (
  options: CreatePlaybackSettingsOptions,
): OwnPlaybackSettings => {
  const { port, store, sampleRate } = options;

  const readVolume = (track: EngineTrackKey) => {
    const { solo, trackVolumes } = store.get();
    if (!solo) {
      return trackVolumes[track];
    }
    return solo.tracks.includes(track) ? Math.max(1, trackVolumes[track]) : 0;
  };
  const sendStemVolume = (stemType: StemType) => {
    port.methods.setTrackVolume({
      stemType,
      volume: readVolume(stemType) * dbToGain(store.get().sourceGainDb),
    });
  };
  const sendRecordingVolume = () => {
    port.methods.setRecordingVolume({ volume: readVolume('recording') });
  };
  const readRaised = () =>
    readVolume('recording') > 1 ||
    stemTypes.some((stemType) => readVolume(stemType) > 1);
  let sentRaised = false;
  const sendLimiter = () => {
    sentRaised = readRaised();
    port.methods.setLimiter({ enabled: sentRaised });
  };
  const readRange = () => {
    const { solo, range, rangeRepeat, rangeStopFrame } = store.get();
    return {
      range: solo ? solo.range : range,
      repeat: solo ? 'once' : rangeRepeat,
      stopFrame: rangeStopFrame,
    };
  };
  let sentRange = readRange();
  const publishRange = () => {
    sentRange = readRange();
    const { range, repeat, stopFrame } = sentRange;
    port.methods.setRange({
      command: options.nextCommand(),
      range: range && { fromFrame: range.fromFrame, toFrame: range.toFrame },
      repeat,
      stopFrame,
    });
  };
  const readLatency = (): EngineLatency => {
    const state = store.get();
    return {
      latencyFrameCount: getRecordingLatencyFrameCount(state),
      inputLatencyFrameCount: getInputShareFrameCount(state),
    };
  };
  let sentLatency = readLatency();

  return {
    sendTempoRatio: () => {
      port.methods.setTempoRatio({ tempoRatio: store.get().tempoRatio });
    },
    sendTranspose: () => {
      port.methods.setTransposeSemitones({
        transposeSemitones: store.get().transposeSemitones,
      });
    },
    sendVoice: () => {
      const { voiceOctave, singerVoice } = store.get();
      port.methods.setVoiceOctave({
        voiceOctave,
        shifted: singerVoice === 'shifted',
      });
    },
    sendMetronome: () => {
      const state = store.get();
      const beatsInSamples = new Int32Array(state.metronomeBeats.length);
      const downbeatMask = new Uint8Array(state.metronomeBeats.length);
      const downbeatSet = new Set(state.metronomeDownbeats);
      for (let i = 0; i < state.metronomeBeats.length; i += 1) {
        const beat = state.metronomeBeats[i];
        beatsInSamples[i] = Math.round(beat * sampleRate);
        downbeatMask[i] = downbeatSet.has(beat) ? 1 : 0;
      }
      port.methods.setMetronome({
        beatsInSamples,
        downbeatMask,
        enabled: state.metronomeEnabled && !state.solo,
        volume: state.metronomeVolume,
      });
    },
    sendTrackVolume: (track) => {
      if (readRaised() !== sentRaised) {
        sendLimiter();
      }
      if (track === 'recording') {
        sendRecordingVolume();
        return;
      }
      sendStemVolume(track);
    },
    sendTrackVolumes: () => {
      sendLimiter();
      for (const stemType of stemTypes) {
        sendStemVolume(stemType);
      }
      sendRecordingVolume();
    },
    publishRange,
    sendRange: () => {
      const next = readRange();
      if (
        next.range !== sentRange.range ||
        next.repeat !== sentRange.repeat ||
        next.stopFrame !== sentRange.stopFrame
      ) {
        publishRange();
      }
    },
    followCycle: () => {
      store.update((state) => {
        state.rangeRepeat = 'cycle';
        state.rangeStopFrame = undefined;
      });
      sentRange = readRange();
    },
    readLatency,
    sendLatency: () => {
      const next = readLatency();
      if (
        next.latencyFrameCount !== sentLatency.latencyFrameCount ||
        next.inputLatencyFrameCount !== sentLatency.inputLatencyFrameCount
      ) {
        sentLatency = next;
        port.methods.setLatency(next);
      }
    },
  };
};
