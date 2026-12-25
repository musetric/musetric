import { type api } from '@musetric/api';
import { type LiveTakeChunk } from '../player/protocol.cross.js';
import { recordingStreamChannel } from '../player/recordingStream.cross.js';
import { type TakeRefusal } from './protocol.cross.js';
import { type ProjectRealtime } from './realtime.worker.js';
import {
  createRecordingStream,
  type RecordingStream,
} from './recordingStream.worker.js';
import {
  createTakePages,
  type HeldTake,
  type TakePages,
} from './takePages.worker.js';

export type TakeStart = {
  takeId: string;
  recordingId: number;
  sampleRate: number;
  frameCount: number;
  latencyFrameCount: number;
  tempo: number;
  transpose: number;
  octave: number;
  gainDb: number;
  port: MessagePort;
};

type TakeLink = 'offline' | 'starting' | 'resuming' | 'ready' | 'closing';

type Take = {
  start: Omit<TakeStart, 'port'>;
  pages: TakePages;
  stream: RecordingStream;
  link: TakeLink;
  sent: boolean;
  accepted: boolean;
  finishing: boolean;
  asked: boolean;
  linked: PromiseWithResolvers<number | undefined>;
};

const toHeldTake = (take: Take): HeldTake => ({
  takeId: take.start.takeId,
  tempo: take.start.tempo,
  transpose: take.start.transpose,
  octave: take.start.octave,
  gainDb: take.start.gainDb,
  correctionDb: 0,
  movedFrames: 0,
  runs: take.pages.runs(),
  read: take.pages.read,
});

export type TakeEvent = Extract<
  api.project.realtime.Event,
  {
    type:
      | 'recording.started'
      | 'recording.resumed'
      | 'recording.runMoved'
      | 'recording.finished'
      | 'error';
  }
>;

type FinishedEvent = Extract<TakeEvent, { type: 'recording.finished' }>;

export type TakeDelivery = {
  begin: (
    start: TakeStart,
    onChunk: (chunk: LiveTakeChunk, take: HeldTake) => void,
  ) => void;
  holds: (takeId: string) => boolean;
  delivered: () => boolean;
  latest: (recordingId: number) => HeldTake | undefined;
  finish: (takeId: string, sequence: number) => Promise<HeldTake | undefined>;
  setOctave: (takeId: string, octave: number) => void;
  isLinked: (takeId: string) => boolean;
  nextLink: (takeId: string) => Promise<number | undefined>;
  connect: () => void;
  disconnect: () => void;
  endAll: () => void;
  loseAll: () => void;
  apply: (event: TakeEvent) => void;
  clear: () => void;
};

export type TakeDeliveryOptions = {
  realtime: Pick<ProjectRealtime, 'isOpen' | 'sendJson' | 'sendBinary'>;
  onRefused: (takeId: string, reason: TakeRefusal) => void;
  onDelivered: () => void;
  onRestored: (cut: boolean) => void;
  onMoved: (take: HeldTake) => void;
};

export const createTakeDelivery = (
  options: TakeDeliveryOptions,
): TakeDelivery => {
  const { realtime, onRefused, onDelivered, onRestored, onMoved } = options;
  let takes: Take[] = [];
  let restoring: { cut: boolean } | undefined = undefined;

  const find = (takeId: string) =>
    takes.find((take) => take.start.takeId === takeId);

  const settle = () => {
    if (!restoring || !takes.every((take) => take.link === 'ready')) {
      return;
    }
    const { cut } = restoring;
    restoring = undefined;
    onRestored(cut);
  };

  const sendStart = (take: Take) => {
    const { takeId, ...start } = take.start;
    take.pages.hold([]);
    take.link = 'starting';
    take.sent = true;
    realtime.sendJson({ type: 'recording.start', sessionId: takeId, ...start });
  };

  const link = () => {
    const take = takes.at(0);
    if (!take || take.link !== 'offline' || !realtime.isOpen()) {
      return;
    }
    if (!take.sent) {
      sendStart(take);
      return;
    }
    take.link = 'resuming';
    realtime.sendJson({
      type: 'recording.resume',
      sessionId: take.start.takeId,
    });
  };

  const send = (take: Take) => {
    for (
      let packet = take.pages.cut(take.finishing);
      packet;
      packet = take.pages.cut(take.finishing)
    ) {
      realtime.sendBinary(packet);
    }
    if (take.finishing) {
      take.link = 'closing';
      take.asked = true;
      realtime.sendJson({ type: 'recording.finish', tap: take.stream.tap() });
    }
  };

  const pump = () => {
    const take = takes.at(0);
    if (take?.link === 'ready' && realtime.isOpen()) {
      send(take);
    }
  };

  const end = (take: Take) => {
    if (!take.sent) {
      sendStart(take);
    }
    take.stream.close();
    take.finishing = true;
    send(take);
  };

  const drop = (take: Take) => {
    takes = takes.filter((item) => item !== take);
    take.linked.resolve(undefined);
    take.stream.close();
    link();
    if (takes.length === 0) {
      onDelivered();
    }
    settle();
  };

  const refuse = (take: Take, reason: TakeRefusal) => {
    drop(take);
    onRefused(take.start.takeId, reason);
  };

  const accept = (take: Take, octave: number) => {
    take.link = 'ready';
    take.accepted = true;
    take.linked.resolve(octave);
    take.linked = Promise.withResolvers();
    pump();
    settle();
  };

  const applyFinished = (take: Take, finished: FinishedEvent) => {
    if (finished.cut && take.finishing) {
      if (restoring) {
        restoring.cut = true;
      }
      drop(take);
      return;
    }
    if (take.link === 'closing' || (take.link === 'resuming' && take.asked)) {
      drop(take);
      return;
    }
    if (take.link === 'resuming' && !take.accepted) {
      sendStart(take);
      return;
    }
    if (take.link === 'starting') {
      refuse(take, finished.held ? 'held' : 'busy');
      return;
    }
    refuse(take, 'ended');
  };

  return {
    begin: (start, onChunk) => {
      const { port: streamPort, ...format } = start;
      const pages = createTakePages(start.sampleRate, start.tempo);
      const take: Take = {
        start: format,
        pages,
        stream: createRecordingStream({
          port: recordingStreamChannel.outbound(streamPort),
          onChunk: (chunk) => {
            pages.push(chunk);
            onChunk(chunk, toHeldTake(take));
            pump();
          },
        }),
        link: 'offline',
        sent: false,
        accepted: false,
        finishing: false,
        asked: false,
        linked: Promise.withResolvers(),
      };
      takes.push(take);
      link();
    },
    holds: (takeId) => find(takeId) !== undefined,
    delivered: () => takes.length === 0,
    latest: (recordingId) => {
      const take = takes.findLast(
        (item) => item.finishing && item.start.recordingId === recordingId,
      );
      return take && toHeldTake(take);
    },
    finish: async (takeId, sequence) => {
      const take = find(takeId);
      if (!take) {
        return undefined;
      }
      await take.stream.waitForFlush(sequence);
      take.stream.close();
      take.finishing = true;
      pump();
      return toHeldTake(take);
    },
    setOctave: (takeId, octave) => {
      const take = find(takeId);
      if (take) {
        take.start = { ...take.start, octave };
      }
    },
    isLinked: (takeId) => {
      const take = find(takeId);
      return !take || take.link === 'ready' || take.link === 'closing';
    },
    nextLink: async (takeId) => find(takeId)?.linked.promise,
    connect: () => {
      link();
      settle();
    },
    disconnect: () => {
      restoring ??= { cut: false };
      for (const take of takes) {
        take.link = 'offline';
      }
    },
    endAll: () => {
      if (!realtime.isOpen()) {
        return;
      }
      for (const take of takes) {
        if (take.link === 'resuming') {
          return;
        }
        if (take.link !== 'closing') {
          end(take);
        }
      }
    },
    loseAll: () => {
      for (const take of [...takes]) {
        refuse(take, 'gone');
      }
    },
    apply: (event) => {
      if (event.type === 'recording.runMoved') {
        const moved = find(event.sessionId);
        if (
          moved?.pages.move(event.run, event.startFrame, event.shift) &&
          moved.finishing &&
          takes.findLast((item) => item.finishing) === moved
        ) {
          onMoved(toHeldTake(moved));
        }
        return;
      }
      const take = takes.at(0);
      if (!take) {
        return;
      }
      if (event.type === 'error') {
        if (take.link === 'starting') {
          refuse(take, 'failed');
        }
        return;
      }
      if (event.sessionId !== take.start.takeId) {
        return;
      }
      if (event.type === 'recording.started' && take.link === 'starting') {
        accept(take, event.octave);
        return;
      }
      if (event.type === 'recording.resumed' && take.link === 'resuming') {
        take.pages.hold(event.runs);
        accept(take, event.octave);
        return;
      }
      if (event.type === 'recording.finished') {
        applyFinished(take, event);
      }
    },
    clear: () => {
      for (const take of takes) {
        take.stream.close();
        take.linked.resolve(undefined);
      }
      takes = [];
    },
  };
};
