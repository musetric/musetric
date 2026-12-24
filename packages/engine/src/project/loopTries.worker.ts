import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import axios from 'axios';
import {
  type LiveTakeChunk,
  type LiveTakeStart,
} from '../player/protocol.cross.js';
import { recordingStreamChannel } from '../player/recordingStream.cross.js';
import { type LiveLoudness } from '../takeLoudness/liveLoudness.worker.js';
import { type ProjectAudio } from './audio.worker.js';
import {
  type LoopTryStart,
  type SettledLoopTry,
  type SungLoopTry,
  type TryWave,
} from './protocol.cross.js';
import {
  createRecordingStream,
  type RecordingStream,
} from './recordingStream.worker.js';
import {
  changeTake,
  type TakeChange,
  type TakeChangeOutcome,
  valuesUnder,
} from './takeChange.cross.js';
import { type HeldTake } from './takePages.worker.js';
import { measureTryWave } from './tryWave.worker.js';

type LoopTryDraft = LiveTakeStart & {
  correctionDb: number;
  movedFrames: number;
  startFrame: number;
  samples: Float32Array<ArrayBuffer>;
  played?: Float32Array<ArrayBuffer>;
  frameCount: number;
  cut: boolean;
};

const heldTry = (draft: LoopTryDraft): HeldTake => ({
  takeId: draft.takeId,
  tempo: draft.tempo,
  transpose: draft.transpose,
  octave: draft.octave,
  gainDb: draft.gainDb,
  correctionDb: draft.correctionDb,
  movedFrames: draft.movedFrames,
  runs: [
    { startFrame: draft.startFrame, frameCount: draft.frameCount, shift: 0 },
  ],
  read: (_run, from, to) => draft.samples.slice(from, to),
});

const createSoundFile = (samples: Float32Array<ArrayBuffer>, name: string) =>
  new File([samples], name, { type: 'application/octet-stream' });

export type LoopTryDraftEnd = {
  takeId: string;
  cut: boolean;
  sung?: SungLoopTry;
};

export type LoopTryTarget = {
  projectId: number;
  recordingId: number;
  tryId: string;
  sampleRate: number;
  frameCount: number;
};

export type LoopTries = {
  openDraft: (start: LoopTryStart) => void;
  receiveStream: (port: MessagePort) => RecordingStream;
  receive: (takeId: string, chunk: LiveTakeChunk) => void;
  endDraft: (end: LoopTryDraftEnd) => void;
  settle: (keep: boolean) => SettledLoopTry | undefined;
  held: (tryId: string) => HeldTake | undefined;
  select: (tryId: string | undefined) => void;
  change: (tryId: string, change: TakeChange) => TakeChangeOutcome | undefined;
  remove: (tryId: string) => void;
  discard: () => void;
  insert: (target: LoopTryTarget) => Promise<boolean>;
  clear: () => void;
};

export type CreateLoopTriesOptions = {
  audio: Pick<
    ProjectAudio,
    | 'patchLiveTake'
    | 'showLiveTake'
    | 'holdTake'
    | 'hideTake'
    | 'reloadRecording'
  >;
  loudness: LiveLoudness;
  wave: {
    draw: (wave: TryWave) => void;
    hide: (tryId: string, inserted: boolean) => void;
  };
};

export const createLoopTries = (options: CreateLoopTriesOptions): LoopTries => {
  const { audio, loudness, wave } = options;
  const kept = new Map<string, LoopTryDraft>();
  let pending: LoopTryDraft | undefined = undefined;
  let liveTryId: string | undefined = undefined;

  const hide = () => {
    if (liveTryId !== undefined) {
      audio.hideTake(liveTryId);
      wave.hide(liveTryId, false);
      liveTryId = undefined;
    }
  };

  const drawWhole = (draft: LoopTryDraft) => {
    wave.draw(measureTryWave(draft, 0, draft.frameCount));
  };

  const show = (draft: LoopTryDraft) => {
    audio.holdTake(heldTry(draft));
    drawWhole(draft);
    liveTryId = draft.takeId;
  };

  const append = (chunk: LiveTakeChunk) => {
    const draft = pending;
    if (!draft) {
      return;
    }
    if (draft.frameCount === 0) {
      draft.startFrame = chunk.startFrame;
    }
    const end = chunk.offset + chunk.samples.length;
    if (end > draft.samples.length) {
      const grown = new Float32Array(Math.max(end, draft.samples.length * 2));
      grown.set(draft.samples.subarray(0, draft.frameCount));
      draft.samples = grown;
    }
    draft.samples.set(chunk.samples, chunk.offset);
    draft.frameCount = Math.max(draft.frameCount, end);
    audio.patchLiveTake(chunk, heldTry(draft));
    loudness.hear(chunk);
    wave.draw(measureTryWave(draft, chunk.offset, end));
  };

  return {
    openDraft: (start) => {
      hide();
      pending = {
        takeId: start.takeId,
        tempo: start.tempo,
        transpose: start.transpose,
        octave: start.octave,
        gainDb: start.gainDb,
        correctionDb: 0,
        movedFrames: 0,
        startFrame: 0,
        samples: new Float32Array(0),
        frameCount: 0,
        cut: false,
      };
      liveTryId = start.takeId;
      if (start.heardLive) {
        loudness.begin(start);
      }
    },
    receiveStream: (port) =>
      createRecordingStream({
        port: recordingStreamChannel.outbound(port),
        onChunk: append,
      }),
    receive: (takeId, chunk) => {
      if (pending?.takeId === takeId) {
        append(chunk);
      }
    },
    endDraft: (end) => {
      const { takeId, cut, sung } = end;
      if (pending?.takeId !== takeId) {
        return;
      }
      pending.cut = cut;
      if (sung) {
        pending.startFrame = sung.startFrame;
        pending.samples = sung.samples;
        pending.played = sung.played.length > 0 ? sung.played : undefined;
        pending.frameCount = sung.samples.length;
        drawWhole(pending);
      }
    },
    settle: (keep) => {
      const draft = pending;
      pending = undefined;
      loudness.end();
      if (!draft || !(keep || draft.cut) || draft.frameCount === 0) {
        return undefined;
      }
      kept.set(draft.takeId, draft);
      audio.holdTake(heldTry(draft));
      return {
        id: draft.takeId,
        startFrame: draft.startFrame,
        frameCount: draft.frameCount,
      };
    },
    held: (tryId) => {
      const draft = kept.get(tryId);
      return draft && heldTry(draft);
    },
    select: (tryId) => {
      if (tryId === liveTryId) {
        return;
      }
      hide();
      const draft = tryId === undefined ? undefined : kept.get(tryId);
      if (draft) {
        show(draft);
      }
    },
    change: (tryId, change) => {
      const sung = pending?.takeId === tryId ? pending : undefined;
      const draft = sung ?? kept.get(tryId);
      if (!draft) {
        return undefined;
      }
      const before = valuesUnder(draft, change);
      const changed = changeTake(draft, change);
      if (sung) {
        pending = changed;
        if (changed.frameCount > 0) {
          audio.showLiveTake(heldTry(changed));
        }
        return { status: 'changed', before };
      }
      kept.set(tryId, changed);
      if (tryId === liveTryId) {
        show(changed);
      }
      return { status: 'changed', before };
    },
    remove: (tryId) => {
      if (tryId === liveTryId) {
        hide();
      }
      kept.delete(tryId);
    },
    discard: () => {
      hide();
      kept.clear();
    },
    insert: async (target) => {
      const { projectId, recordingId, tryId } = target;
      const draft = kept.get(tryId);
      if (!draft) {
        return false;
      }
      try {
        await requestWithAxios(axios, api.recording.insertTake.base, {
          params: { projectId, recordingId },
          data: {
            takeId: draft.takeId,
            startFrame: draft.startFrame,
            tempo: draft.tempo,
            transpose: draft.transpose,
            octave: draft.octave,
            gainDb: draft.gainDb,
            movedFrames: draft.movedFrames,
            sampleRate: target.sampleRate,
            frameCount: target.frameCount,
            samples: createSoundFile(
              draft.samples.slice(0, draft.frameCount),
              'take.f32',
            ),
            played: draft.played && createSoundFile(draft.played, 'played.f32'),
          },
        });
      } catch (error) {
        console.error('Failed to insert the loop try', error);
        return false;
      }
      kept.delete(tryId);
      if (liveTryId === tryId) {
        liveTryId = undefined;
        audio.reloadRecording(tryId);
        wave.hide(tryId, true);
      }
      return true;
    },
    clear: () => {
      loudness.end();
      kept.clear();
      pending = undefined;
      if (liveTryId !== undefined) {
        wave.hide(liveTryId, false);
        liveTryId = undefined;
      }
    },
  };
};
