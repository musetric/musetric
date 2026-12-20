import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import { createAudioDecoder } from '@musetric/audio/decoder';
import { stemTypes } from '@musetric/audio/es';
import {
  type Engine,
  type EngineState,
  getActiveRecording,
  isPlaying,
  isRecording,
  type SpectrogramViewMode,
} from '@musetric/engine';
import { invoke } from '@tauri-apps/api/core';
import axios from 'axios';
import {
  createTakeWindow,
  layTakePiece,
  type TakeSource,
  takeSource,
  type TakeWindow,
} from '../take.js';
import { cancelFreshTake } from './bindFresh.js';
import { watchFreshSettings } from './freshSettings.js';
import {
  type FreshSnapshotResult,
  readFreshSnapshot,
} from './freshSnapshot.js';
import { type PageHooks } from './hooks.js';
import { type OutputMode } from './output.js';
import { wait } from './samples.js';
import { runTake } from './takeRun.js';

const activePollMs = 100;
const activeTimeoutMs = 5000;
const streamSettleMs = 2500;
const sliceLeadSeconds = 0.5;
const sliceTailSeconds = 1;

export type TakePiece = {
  blobId: string;
  songStartFrame: number;
  frameCount: number;
  tempo: number;
};

type SourcedTakePiece = TakePiece & { songReachesMicrophone: boolean };

export const readTakePieces = async (
  projectId: number,
  recordingId: number,
  sampleRate: number,
): Promise<SourcedTakePiece[]> => {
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
    songReachesMicrophone: piece.songReachesMicrophone,
  }));
};

type PieceSpan = {
  start: number;
  end: number;
};

type LaidPieces = {
  hostFrameCount: number;
  spans: PieceSpan[];
  source: TakeSource;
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
  const spans: PieceSpan[] = [];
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
    const end = songStartFrame + channels[0].length * tempo;
    spans.push({ start: songStartFrame, end });
  }
  return { hostFrameCount, spans, source: takeSource(pieces) };
};

const takeEnd = (
  spans: readonly PieceSpan[],
  top: number | undefined,
): number | undefined => {
  if (top !== undefined) {
    return spans.findLast((span) => span.start <= top && top < span.end)?.end;
  }
  return spans.length > 0
    ? Math.max(...spans.map((span) => span.end))
    : undefined;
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

const withFreshTemporaryRecording = async <Result>(
  engine: Engine,
  projectId: number,
  run: (recordingId: number, nonce?: string) => Promise<Result>,
): Promise<Result> => {
  const nonce = crypto.randomUUID();
  try {
    const { recordingId } = await invoke<{ recordingId: number }>(
      'plugin:engine|measure_create',
      { project: projectId, nonce },
    ).catch(() => {
      throw new Error('The fresh take recording could not be created');
    });
    await waitForActive(engine, recordingId);
    return await run(recordingId, nonce).catch(() => {
      throw new Error('The fresh take measurement failed');
    });
  } finally {
    await cancelFreshTake(nonce);
  }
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

export type TemporaryTakeSettings = {
  projectId: number;
  startFrame: number;
  seconds: number;
  tempo: number;
  songVolume: number;
  metronome: boolean;
  output: OutputMode;
  view?: SpectrogramViewMode;
  under?: boolean;
  fresh?: boolean;
  freshStopVersion?: number;
  during?: () => Promise<void>;
};

export type TakeProbe = () => () => void;

export type CursorAtStop = {
  epochMs: number;
  frame: number;
  restFrame: number;
};

export type TemporaryTake = FreshSnapshotResult & {
  firstFrame: number;
  samples: Float32Array;
  hostFrameCount: number;
  endFrame?: number;
  cursorAtStop: CursorAtStop;
  source: TakeSource;
};

export const recordTemporaryTake = async (
  hooks: PageHooks,
  settings: TemporaryTakeSettings,
  probe?: TakeProbe,
): Promise<TemporaryTake> => {
  const { engine } = hooks;
  const { projectId } = settings;
  if (
    settings.fresh &&
    (isPlaying(engine.store.get()) || isRecording(engine.store.get()))
  ) {
    throw new Error('The fresh take measurement requires an idle player');
  }
  if (!settings.fresh && isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  const saved = saveSettings(engine);
  const freshSettings = settings.fresh
    ? watchFreshSettings(engine, saved)
    : undefined;
  const withRecording = settings.fresh
    ? withFreshTemporaryRecording
    : withTemporaryRecording;
  return withRecording(
    engine,
    projectId,
    async (recordingId, nonce?: string) => {
      const state = { settingsApplied: false };
      try {
        if (
          settings.fresh &&
          (isPlaying(engine.store.get()) || isRecording(engine.store.get()))
        ) {
          throw new Error('The fresh take measurement requires an idle player');
        }
        const prepareSettings = () => {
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
          state.settingsApplied = true;
        };
        const stopped = await runTake({
          hooks,
          settings,
          prepare: prepareSettings,
          watch: freshSettings,
          nonce,
          probe,
        });
        await wait(streamSettleMs);
        freshSettings?.assertStable();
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
        const middle = Math.round(
          settings.startFrame +
            (settings.seconds * settings.tempo * sampleRate) / 2,
        );
        const { hostFrameCount, spans, source } = await layPieces(
          projectId,
          recordingId,
          sampleRate,
          take,
        );
        if (settings.fresh && !nonce)
          throw new Error('The fresh take capability is unavailable');
        const fresh = nonce
          ? await readFreshSnapshot(nonce, sampleRate, settings.tempo)
          : {};
        freshSettings?.assertStable();
        return {
          firstFrame,
          samples: take.samples,
          hostFrameCount,
          endFrame: takeEnd(spans, settings.under ? middle : undefined),
          cursorAtStop,
          source,
          ...fresh,
        };
      } finally {
        if (state.settingsApplied && !settings.fresh) {
          applySettings(engine, saved);
        }
      }
    },
  ).finally(() => {
    freshSettings?.restore();
  });
};
