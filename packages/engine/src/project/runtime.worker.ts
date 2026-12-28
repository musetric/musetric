import { initSync } from '@musetric/dsp/stretch';
import { type MessagePortLike } from '@musetric/utils/cross/messagePort';
import { getStemBlobIds } from '../audioRequest/audioRequest.worker.js';
import { loadCapture } from '../audioSession/sampleRing.cross.js';
import { createAwakeThread } from '../common/awakeThread.cross.js';
import { createPlayhead } from '../player/playhead.cross.js';
import { playerDataChannel } from '../player/protocol.cross.js';
import { type spectrogramDataChannel } from '../spectrogram/protocol.cross.js';
import { createLiveLoudness } from '../takeLoudness/liveLoudness.worker.js';
import { createProjectAudio } from './audio.worker.js';
import { createHostedTakes } from './hostedTakes.worker.js';
import { createLeadLevelRead } from './leadLevel.worker.js';
import {
  createLivePreview,
  createPreviewConverter,
} from './livePreview.worker.js';
import { createLiveTakes } from './liveTakes.worker.js';
import { createLoopTries } from './loopTries.worker.js';
import { type engineProjectChannel } from './protocol.cross.js';
import {
  createRecordingList,
  isRecordingListEvent,
} from './recordingList.worker.js';
import {
  readLivePacket,
  type RecordingStream,
} from './recordingStream.worker.js';
import { createProjectRooms, type ProjectRoom } from './rooms.worker.js';
import { type TakeChangeOutcome } from './takeChange.cross.js';
import { createStoredTakes } from './takeChange.worker.js';
import { createTakeHearing } from './takeHearing.worker.js';
import { type RecordingPlace } from './takeSources.worker.js';
import { createVoiceWaveReads } from './voiceWave.worker.js';

const measure = import.meta.env.frontendMeasure === 'true';

export type CreateProjectWorkerRuntimeOptions = {
  stretchModule: WebAssembly.Module;
  captureModule: WebAssembly.Module;
  sampleRate: number;
  keepAwake: boolean;
  port: ReturnType<typeof engineProjectChannel.inbound<MessagePortLike>>;
  spectrogramPort: ReturnType<
    typeof spectrogramDataChannel.outbound<MessagePort>
  >;
};

export const createProjectWorkerRuntime = (
  options: CreateProjectWorkerRuntimeOptions,
): void => {
  const { port, spectrogramPort, sampleRate, keepAwake } = options;
  initSync({ module: options.stretchModule });

  const awakeThread = createAwakeThread(keepAwake);

  const playhead = createPlayhead(sampleRate);
  const livePreview = createLivePreview({
    convert: createPreviewConverter(
      loadCapture(options.captureModule),
      sampleRate,
    ),
    playhead,
    write: (offset, samples) => {
      spectrogramPort.methods.writeLiveTake({ offset, samples });
    },
  });

  const voiceWave = createVoiceWaveReads(port.methods.voiceWaveRead);

  const audio = createProjectAudio({
    spectrogramPort,
    livePreview,
    voiceWave,
    sampleRate,
    keepAwake,
    songReads: {
      onFailing: port.methods.pagesFailing,
      onGone: () => {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        rooms.lose();
      },
    },
  });

  const recordingList = createRecordingList({ port, audio });

  const loopTries = createLoopTries({
    audio,
    loudness: createLiveLoudness({
      sampleRate,
      onHeard: (heard) => {
        port.methods.loopTryHeard({ heard });
      },
    }),
    wave: {
      draw: port.methods.tryWaveChanged,
      hide: (tryId, inserted) => {
        port.methods.tryWaveHidden({ tryId, inserted });
      },
    },
  });

  let draft: RecordingStream | undefined = undefined;
  let finishedTakeId: string | undefined = undefined;

  const liveTakes = createLiveTakes({
    audio,
    sampleRate,
    onSung: (heard) => {
      port.methods.takeSung({ heard });
    },
  });
  const hostedTakes = createHostedTakes(liveTakes);

  const showSavedTake = (takeId: string) => {
    finishedTakeId = takeId;
    audio.reloadRecording(takeId);
  };

  let lifetime = new AbortController();

  const hearTake = createTakeHearing({
    sampleRate,
    getSinger: audio.getSinger,
    answers: port.methods,
  });

  const rooms = createProjectRooms({
    onOpen: (projectId, reopened) => {
      port.methods.setRealtimeState({ status: 'success' });
      if (reopened) {
        port.methods.recordingWaveChanged({ projectId });
        audio.reconnect();
        audio.reloadRecording(finishedTakeId);
        recordingList.readAgain(projectId, lifetime.signal);
      }
    },
    onEvent: (event) => {
      if (event.type === 'recording.changed') {
        const projectId = rooms.shown()?.projectId;
        if (projectId !== undefined) {
          port.methods.recordingWaveChanged({
            projectId,
            recordingId: event.recordingId,
          });
        }
      }
      if (isRecordingListEvent(event)) {
        recordingList.applyEvent(event, finishedTakeId);
        return;
      }
      if (event.type === 'recording.runMoved') {
        const { sessionId: takeId, run, startFrame, shift } = event;
        hostedTakes.move({ takeId, run, startFrame, shift });
        port.methods.runMoved({ takeId, run, shift });
      }
      if (event.type === 'recording.resumed') {
        for (const [run, held] of event.runs.entries()) {
          if (held.shift !== 0) {
            port.methods.runMoved({
              takeId: event.sessionId,
              run,
              shift: held.shift,
            });
          }
        }
      }
      if (event.type === 'recording.finished' && !event.unsaved) {
        showSavedTake(event.sessionId);
      }
    },
    onPacket: (packet) => {
      const { takeId, chunk } = readLivePacket(packet);
      hostedTakes.receive(takeId, chunk);
      loopTries.receive(takeId, chunk);
    },
    onClose: (droppedAt) => {
      port.methods.setRealtimeState({ status: 'error', droppedAt });
    },
    onRestored: (cut) => {
      port.methods.realtimeRestored({ cut });
    },
    onTakeRefused: (takeId, reason) => {
      port.methods.takeRefused({ takeId, reason });
    },
    onTakeMoved: audio.holdTake,
    onTakeHeld: port.methods.takeHeld,
    onGone: () => {
      recordingList.clear();
      port.methods.songGone();
    },
  });

  const storedTakes = createStoredTakes(
    audio,
    (takeId) => rooms.delivering(takeId)?.takes,
  );

  const enterRoom = (projectId: number) => {
    if (rooms.shown()?.projectId !== projectId) {
      rooms.enter(projectId);
    }
  };

  const holdLatestTake = (room: ProjectRoom) => {
    const recordingId = recordingList.getActiveId();
    const take =
      recordingId === undefined ? undefined : room.takes.latest(recordingId);
    if (take) {
      audio.holdTake(take);
    }
  };

  const openProject = async (message: RecordingPlace, signal: AbortSignal) => {
    try {
      const room = rooms.enter(message.projectId);
      const [stemBlobIds] = await Promise.all([
        getStemBlobIds(message.projectId, signal),
        recordingList.read(message.projectId, signal),
      ]);
      room.stemBlobIds ??= stemBlobIds;
      const mounted = await audio.mount({ ...message, stemBlobIds }, signal);
      holdLatestTake(room);
      port.methods.mounted({ frameCount: mounted.frameCount });
    } catch (error) {
      if (!signal.aborted) {
        console.error('Failed to load and decode project audio track', error);
        port.methods.setState({ status: 'error' });
      }
    }
  };

  const closeDraft = () => {
    draft?.close();
    draft = undefined;
  };

  if (measure) {
    // eslint-disable-next-line musetric/no-global-state -- the measure build gives the external driver one entry point
    Object.assign(globalThis, {
      musetricProject: {
        dropRealtime: () => {
          rooms.shown()?.realtime.drop();
        },
      },
    });
  }

  port.bindHandlers({
    connectPlayhead: (message) => {
      playhead.connect(message.playheadPort);
    },
    previewLiveTake: livePreview.capture,
    connectPlayer: (message) => {
      port.methods.playerConnected({
        mounted: audio.connectPlayer(
          playerDataChannel.outbound(message.playerPort),
        ),
      });
    },
    mount: (message) => {
      awakeThread.setActive(true);
      lifetime = new AbortController();
      void openProject(message, lifetime.signal);
    },
    unmount: () => {
      awakeThread.setActive(false);
      lifetime.abort();
      loopTries.clear();
      recordingList.clear();
      closeDraft();
      rooms.leave();
      hostedTakes.clear();
      audio.unmount();
      port.methods.unmounted();
    },
    leavePage: rooms.leavePage,
    applyRecordings: (message) => {
      recordingList.apply(message.recordings);
    },
    reconnectRealtime: () => {
      rooms.shown()?.realtime.reconnect();
    },
    requestTarget: audio.requestTarget,
    startRecordingStream: (message) => {
      closeDraft();
      if (message.draft) {
        loopTries.openDraft(message);
        draft = loopTries.receiveStream(message.port);
        return;
      }
      const room = rooms.shown();
      const recordingId = recordingList.getActiveId();
      if (room?.projectId !== message.projectId || recordingId === undefined) {
        port.methods.takeRefused({ takeId: message.takeId, reason: 'failed' });
        return;
      }
      rooms.begin(
        room,
        {
          takeId: message.takeId,
          recordingId,
          sampleRate: message.sampleRate,
          frameCount: message.frameCount,
          latencyFrameCount: message.latencyFrameCount,
          tempo: message.tempo,
          transpose: message.transpose,
          octave: message.octave,
          gainDb: message.gainDb,
          port: message.port,
        },
        (chunk, take) => {
          if (room === rooms.shown()) {
            liveTakes.patchLiveTake(chunk, take);
          }
        },
      );
    },
    finishRecordingStream: async (message) => {
      const { takeId, sequence } = message;
      const room = rooms.delivering(takeId);
      if (room) {
        const held = await room.takes.finish(takeId, sequence);
        const shown = room === rooms.shown() ? held : undefined;
        if (shown) {
          audio.holdTake(shown);
        }
        void hearTake(takeId, shown, lifetime.signal);
      } else {
        await draft?.waitForFlush(sequence);
        closeDraft();
      }
      port.methods.recordingStreamFinished({ takeId });
    },
    followHostedTake: (message) => {
      enterRoom(message.projectId);
      hostedTakes.follow(message);
    },
    endHostedTake: (message) => {
      const { takeId, kept } = message;
      if (kept === 'nothing') {
        audio.hideTake(takeId);
        return;
      }
      if (kept === 'recording' && finishedTakeId !== takeId) {
        showSavedTake(takeId);
      }
      void hearTake(takeId, hostedTakes.held(takeId), lifetime.signal);
    },
    followHostedLoopTry: (message) => {
      enterRoom(message.projectId);
      loopTries.openDraft(message);
    },
    endHostedLoopTry: loopTries.endDraft,
    settleLoopTry: (message) => {
      const loopTry = loopTries.settle(message.keep);
      port.methods.loopTrySettled({ loopTry });
      if (loopTry) {
        void hearTake(loopTry.id, loopTries.held(loopTry.id), lifetime.signal);
      }
    },
    selectLoopTry: (message) => {
      loopTries.select(message.tryId);
    },
    deleteLoopTry: (message) => {
      loopTries.remove(message.tryId);
    },
    discardLoopTries: loopTries.discard,
    insertLoopTry: async (message) => {
      const recordingId = recordingList.getActiveId();
      const inserted =
        recordingId !== undefined &&
        (await rooms.holdsSong(lifetime.signal)) &&
        (await loopTries.insert({ ...message, recordingId }));
      port.methods.loopTryInserted({ inserted });
    },
    changeTake: (message) => {
      const { changeId, projectId, takeId, change } = message;
      const recordingId = recordingList.getActiveId();
      const answer = (outcome: TakeChangeOutcome) => {
        port.methods.takeChanged({ changeId, outcome });
      };
      const tried = loopTries.change(takeId, change);
      if (tried || recordingId === undefined) {
        answer(tried ?? { status: 'missing' });
        return;
      }
      void storedTakes
        .change({ projectId, recordingId, takeId }, change)
        .then(answer);
    },
    followVoiceWave: voiceWave.follow,
    readLeadLevel: createLeadLevelRead({
      sampleRate,
      audio,
      getSignal: () => lifetime.signal,
      answer: port.methods.leadLevelRead,
    }),
  });
};
