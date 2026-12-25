import { type api } from '@musetric/api';
import { type MessagePortLike } from '@musetric/utils/cross/messagePort';
import { getRecordingList } from '../audioRequest/audioRequest.worker.js';
import { type ProjectAudio } from './audio.worker.js';
import { type engineProjectChannel } from './protocol.cross.js';

export type RecordingListEvent = Extract<
  api.project.realtime.Event,
  { type: 'recording.peaksChanged' | 'recording.changed' | 'recording.list' }
>;

export const isRecordingListEvent = (
  event: api.project.realtime.Event,
): event is RecordingListEvent =>
  event.type === 'recording.peaksChanged' ||
  event.type === 'recording.changed' ||
  event.type === 'recording.list';

export type RecordingList = {
  getActiveId: () => number | undefined;
  apply: (recordings: api.recording.Item[]) => void;
  read: (projectId: number, signal: AbortSignal) => Promise<void>;
  readAgain: (projectId: number, signal: AbortSignal) => void;
  applyEvent: (
    event: RecordingListEvent,
    finishedTakeId: string | undefined,
  ) => void;
  clear: () => void;
};

export type CreateRecordingListOptions = {
  port: ReturnType<typeof engineProjectChannel.inbound<MessagePortLike>>;
  audio: ProjectAudio;
};

export const createRecordingList = (
  options: CreateRecordingListOptions,
): RecordingList => {
  const { port, audio } = options;
  let activeId: number | undefined = undefined;
  let told = 0;

  const apply = (recordings: api.recording.Item[]) => {
    port.methods.recordingsChanged({ recordings });
    activeId = recordings.find((recording) => recording.active)?.id;
    audio.setActiveRecording(activeId);
  };

  const read = async (projectId: number, signal: AbortSignal) => {
    const toldBefore = told;
    const { recordings } = await getRecordingList(projectId, signal);
    signal.throwIfAborted();
    if (told === toldBefore) {
      apply(recordings);
    }
  };

  return {
    getActiveId: () => activeId,
    apply,
    read,
    readAgain: (projectId, signal) => {
      read(projectId, signal).catch((error: unknown) => {
        if (!signal.aborted) {
          console.error('Failed to read the recordings again', error);
        }
      });
    },
    applyEvent: (event, finishedTakeId) => {
      if (event.type === 'recording.list') {
        told += 1;
        apply(event.recordings);
        return;
      }
      if (event.recordingId !== activeId) {
        return;
      }
      if (event.type === 'recording.peaksChanged') {
        port.methods.recordingPeaksChanged({
          recordingId: event.recordingId,
          startPeakIndex: event.startPeakIndex,
          peaks: new Float32Array(event.peaks),
        });
        return;
      }
      port.methods.recordingContentChanged({ recordingId: event.recordingId });
      audio.reloadRecording(finishedTakeId);
    },
    clear: () => {
      activeId = undefined;
    },
  };
};
