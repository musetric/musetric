import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import { createAudioDecoder } from '@musetric/audio/decoder';
import { stemTypes } from '@musetric/audio/es';
import {
  type Engine,
  type EngineState,
  getActiveRecording,
  isPlaying,
  type SpectrogramViewMode,
} from '@musetric/engine';
import axios from 'axios';
import { createTakeWindow, layTakePiece, type TakeWindow } from '../take.js';
import { type PageHooks } from './hooks.js';
import { type OutputMode, setOutput } from './output.js';
import { epochNow, wait } from './samples.js';

const activePollMs = 100;
const activeTimeoutMs = 5000;
const seekSettleMs = 300;
const streamSettleMs = 2500;
const sliceLeadSeconds = 0.5;
const sliceTailSeconds = 1;

export type TakePiece = {
  blobId: string;
  songStartFrame: number;
  frameCount: number;
  tempo: number;
};

export const readTakePieces = async (
  projectId: number,
  recordingId: number,
  sampleRate: number,
): Promise<TakePiece[]> => {
  const { pieces } = await requestWithAxios(
    axios,
    api.audio.recordingPieces.base,
    { params: { projectId, recordingId } },
  );
  return pieces.map((piece) => ({
    blobId: piece.blobId,
    songStartFrame: (piece.songStartFrame * sampleRate) / piece.sampleRate,
    frameCount: (piece.frameCount * sampleRate) / piece.sampleRate,
    tempo: piece.tempo,
  }));
};

type LaidPieces = {
  hostFrameCount: number;
  endFrame?: number;
};

const layPieces = async (
  projectId: number,
  recordingId: number,
  sampleRate: number,
  take: TakeWindow,
): Promise<LaidPieces> => {
  const pieces = await readTakePieces(projectId, recordingId, sampleRate);
  const decoder = createAudioDecoder();
  let hostFrameCount = 0;
  let endFrame: number | undefined = undefined;
  for (const piece of pieces) {
    const content = await requestWithAxios(
      axios,
      api.audio.recordingPiece.base,
      { params: { projectId, recordingId, blobId: piece.blobId } },
    );
    const { channels } = await decoder.decode(content.buffer, {
      extension: 'wav',
      sampleRate,
      keepChannels: true,
    });
    const { songStartFrame, tempo } = piece;
    layTakePiece(take, { songStartFrame, tempo, samples: channels[0] });
    hostFrameCount += channels[0].length;
    endFrame = Math.max(
      endFrame ?? songStartFrame,
      songStartFrame + channels[0].length * tempo,
    );
  }
  return { hostFrameCount, endFrame };
};

type SavedSettings = Pick<
  EngineState,
  | 'trackVolumes'
  | 'metronomeEnabled'
  | 'metronomeVolume'
  | 'tempoRatio'
  | 'spectrogramView'
>;

export const saveSettings = (engine: Engine): SavedSettings => {
  const state = engine.store.get();
  return {
    trackVolumes: { ...state.trackVolumes },
    metronomeEnabled: state.metronomeEnabled,
    metronomeVolume: state.metronomeVolume,
    tempoRatio: state.tempoRatio,
    spectrogramView: state.spectrogramView,
  };
};

export const applySettings = (engine: Engine, settings: SavedSettings) => {
  for (const stem of stemTypes) {
    engine.player.setTrackVolume(stem, settings.trackVolumes[stem]);
  }
  engine.player.setTrackVolume('recording', settings.trackVolumes.recording);
  engine.player.setMetronomeEnabled(settings.metronomeEnabled);
  engine.player.setMetronomeVolume(settings.metronomeVolume);
  engine.player.setTempoRatio(settings.tempoRatio);
  engine.view.setSpectrogramView(settings.spectrogramView);
};

const waitForActive = async (engine: Engine, recordingId: number) => {
  for (let waited = 0; waited < activeTimeoutMs; waited += activePollMs) {
    if (getActiveRecording(engine.store.get())?.id === recordingId) {
      return;
    }
    await wait(activePollMs);
  }
  throw new Error('The temporary recording did not become active');
};

const findActive = (list: api.recording.list.Response) => {
  const active = list.recordings.find((recording) => recording.active);
  if (!active) {
    throw new Error('The project has no active recording');
  }
  return active;
};

export const withTemporaryRecording = async <Result>(
  engine: Engine,
  projectId: number,
  run: (recordingId: number) => Promise<Result>,
): Promise<Result> => {
  const original = findActive(
    await requestWithAxios(axios, api.recording.list.base, {
      params: { projectId },
    }),
  );
  const temporary = findActive(
    await requestWithAxios(axios, api.recording.create.base, {
      params: { projectId },
    }),
  );
  try {
    await waitForActive(engine, temporary.id);
    return await run(temporary.id);
  } finally {
    await requestWithAxios(axios, api.recording.activate.base, {
      params: { projectId, recordingId: original.id },
    });
    await requestWithAxios(axios, api.recording.remove.base, {
      params: { projectId, recordingId: temporary.id },
    });
  }
};

export type TakeProbe = () => () => void;

export type TemporaryTakeSettings = {
  projectId: number;
  startFrame: number;
  seconds: number;
  tempo: number;
  songVolume: number;
  metronome: boolean;
  output: OutputMode;
  view?: SpectrogramViewMode;
  during?: () => Promise<void>;
};

export type CursorAtStop = {
  epochMs: number;
  frame: number;
  restFrame: number;
};

export type TemporaryTake = {
  firstFrame: number;
  samples: Float32Array;
  hostFrameCount: number;
  endFrame?: number;
  cursorAtStop: CursorAtStop;
};

export const recordTemporaryTake = async (
  hooks: PageHooks,
  settings: TemporaryTakeSettings,
  probe?: TakeProbe,
): Promise<TemporaryTake> => {
  const { engine } = hooks;
  const { projectId } = settings;
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  const saved = saveSettings(engine);
  return withTemporaryRecording(engine, projectId, async (recordingId) => {
    try {
      applySettings(engine, {
        trackVolumes: {
          lead: settings.songVolume,
          backing: settings.songVolume,
          instrumental: settings.songVolume,
          recording: 0,
        },
        metronomeEnabled: settings.metronome,
        metronomeVolume: 1,
        tempoRatio: settings.tempo,
        spectrogramView: settings.view ?? saved.spectrogramView,
      });
      engine.player.seek(settings.startFrame, 'player');
      await wait(seekSettleMs);
      let stopProbe: (() => void) | undefined = undefined;
      const stopped = { epochMs: 0, frame: 0 };
      try {
        await setOutput(hooks, settings.output);
        await engine.player.record(projectId);
        hooks.notifyStarted();
        stopProbe = probe?.();
        await (settings.during?.() ?? wait(settings.seconds * 1000));
      } finally {
        stopped.epochMs = epochNow();
        stopped.frame = engine.position.read();
        await engine.player.stop();
        stopProbe?.();
      }
      await wait(streamSettleMs);
      const cursorAtStop = { ...stopped, restFrame: engine.position.read() };
      const { sampleRate } = engine.opened;
      const { frameCount } = engine.store.get();
      if (frameCount === undefined) {
        throw new Error('The project has no frame count');
      }
      const firstFrame = Math.max(
        0,
        settings.startFrame - Math.round(sliceLeadSeconds * sampleRate),
      );
      const lastFrame =
        settings.startFrame +
        Math.round(
          (settings.seconds * settings.tempo + sliceTailSeconds) * sampleRate,
        );
      const take = createTakeWindow(
        firstFrame,
        Math.min(frameCount, lastFrame),
        settings.tempo,
      );
      const { hostFrameCount, endFrame } = await layPieces(
        projectId,
        recordingId,
        sampleRate,
        take,
      );
      return {
        firstFrame,
        samples: take.samples,
        hostFrameCount,
        endFrame,
        cursorAtStop,
      };
    } finally {
      applySettings(engine, saved);
    }
  });
};
