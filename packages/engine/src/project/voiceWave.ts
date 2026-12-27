import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import {
  createTryWave,
  type WaveformTryPart,
} from '../waveform/tryWave.cross.js';
import { type engineProjectChannel, type TryWave } from './protocol.cross.js';
import { voiceStepFrames } from './voiceWave.cross.js';

const silence = new Float32Array();

const getSungTryId = (state: EngineStoreState): string | undefined =>
  state.loopTryPhase === undefined || state.songAside
    ? undefined
    : state.takeId;

export type VoiceWave = {
  stepSeconds: number;
  peaks: Float32Array;
};

export type EngineVoiceWave = {
  read: () => VoiceWave | undefined;
  subscribe: (listener: () => void) => () => void;
};

type OwnVoiceWave = EngineVoiceWave & {
  setRecording: (message: { peaks: Float32Array }) => void;
  drawTry: (wave: TryWave) => void;
  hideTry: (message: { tryId: string; inserted: boolean }) => void;
};

export type CreateVoiceWaveOptions = {
  port: ReturnType<typeof engineProjectChannel.outbound<Worker>>;
  store: Store<EngineStoreState>;
  sampleRate: number;
};

export const createVoiceWave = (
  options: CreateVoiceWaveOptions,
): OwnVoiceWave => {
  const { port, store, sampleRate } = options;
  const listeners = new Set<() => void>();
  const tryWave = createTryWave();
  let recording: Float32Array | undefined = undefined;
  let peaks = new Float32Array();
  let known = false;

  const layTry = (sung: WaveformTryPart) => {
    const { wavePeaks, place } = sung;
    const endStep = Math.min(peaks.length, place.to);
    for (let step = Math.max(0, place.from); step < endStep; step += 1) {
      const at = (step - place.from) * 2;
      peaks[step] = Math.max(-wavePeaks[at], wavePeaks[at + 1]);
    }
  };

  const layUnder = (under: Float32Array | undefined) => {
    const { frameCount = 0 } = store.get();
    const stepCount = Math.ceil(frameCount / voiceStepFrames);
    if (peaks.length !== stepCount) {
      peaks = new Float32Array(stepCount);
    }
    peaks.fill(0);
    peaks.set(under?.subarray(0, stepCount) ?? []);
    known = under !== undefined && stepCount > 0;
  };

  const lay = () => {
    const state = store.get();
    const drawnTry = tryWave.read();
    const sungTryId = getSungTryId(state);
    const shownTryId = sungTryId ?? state.loopSelectedTryId ?? drawnTry?.tryId;
    const isDrawn = drawnTry?.tryId === shownTryId;
    if (!isDrawn && sungTryId === undefined) {
      return;
    }
    layUnder(sungTryId === undefined ? recording : silence);
    if (drawnTry && isDrawn) {
      layTry(drawnTry);
    }
    for (const listener of listeners) {
      listener();
    }
  };

  store.subscribe(getSungTryId, lay);
  store.subscribe((state) => state.frameCount, lay);

  return {
    read: () =>
      known ? { stepSeconds: voiceStepFrames / sampleRate, peaks } : undefined,
    subscribe: (listener) => {
      if (listeners.size === 0) {
        port.methods.followVoiceWave({ followed: true });
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          port.methods.followVoiceWave({ followed: false });
          recording = undefined;
          known = false;
        }
      };
    },
    setRecording: (message) => {
      recording = message.peaks;
      tryWave.forgetInserted();
      lay();
    },
    drawTry: (wave) => {
      tryWave.draw({
        tryId: wave.tryId,
        start: wave.startFrame / wave.pointFrameCount,
        pointLength: 1,
        firstPoint: wave.firstPoint,
        peaks: wave.peaks,
      });
      lay();
    },
    hideTry: (message) => {
      const { tryId, inserted } = message;
      if (inserted) {
        tryWave.markInserted(tryId);
        return;
      }
      tryWave.hide(tryId);
      lay();
    },
  };
};
