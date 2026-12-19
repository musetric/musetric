import { readRecordingPacket } from '../recordingStream.worker.js';
import { type FakeSocket } from './fakeSocket.js';

type HostMessage = {
  type: string;
  sessionId?: string;
  recordingId?: number;
  tap?: unknown;
  voice?: boolean;
};

export const readMessageType = (message: string): string => {
  const event: HostMessage = JSON.parse(message);
  return event.type;
};

export const readVoiceAsk = (message: string): HostMessage[] => {
  const event: HostMessage = JSON.parse(message);
  return event.type === 'recording.voice' ? [event] : [];
};

export const readFinishTap = (message: string): unknown[] => {
  const event: HostMessage = JSON.parse(message);
  return event.type === 'recording.finish' ? [event.tap] : [];
};

export type TakeRun = {
  startFrame: number;
  samples: number[];
};

type HostTake = {
  id: string;
  runs: TakeRun[];
  shifts: Map<number, number>;
};

export type HostStorage = {
  stored: Map<string, TakeRun[]>;
  faults: string[];
};

type HostRecording = {
  id: number;
};

export type ScriptedHost = {
  attach: (socket: FakeSocket) => void;
  serve: (count?: number) => void;
  answer: (count?: number) => void;
  idle: () => boolean;
  drop: (expire: boolean) => void;
  recordElsewhere: (sessionId: string) => void;
  refuseNextStart: () => void;
  leaveNextTake: () => void;
  saveLeftTakes: () => void;
  moveRun: (run: number, shift: number) => void;
};

export const createScriptedHost = (
  first: FakeSocket,
  storage: HostStorage,
  recording: HostRecording,
): ScriptedHost => {
  const { stored, faults } = storage;
  let socket = first;
  let processed = 0;
  let outbox: object[] = [];
  let open: HostTake | undefined = undefined;
  let parked: HostTake | undefined = undefined;
  let refused: string | undefined = undefined;
  let refusals = 0;
  let failures = 0;
  let left: HostTake[] = [];
  const cut = new Set<string>();

  const finished = (sessionId: string, unsaved = false) => ({
    type: 'recording.finished',
    sessionId,
    unsaved,
    cut: cut.has(sessionId),
  });

  const changed = { type: 'recording.changed', recordingId: recording.id };

  const commit = (take: HostTake) => {
    if (failures > 0) {
      failures -= 1;
      left.push(take);
      outbox.push(finished(take.id, true), changed);
      return;
    }
    if (stored.has(take.id)) {
      faults.push(`the take ${take.id} was stored twice`);
    }
    stored.set(take.id, take.runs);
    outbox.push(finished(take.id), changed, {
      type: 'recording.list',
      recordings: [recording],
    });
  };

  const commitOpen = () => {
    if (open) {
      commit(open);
      open = undefined;
    }
  };

  const write = (data: ArrayBuffer) => {
    if (refused !== undefined) {
      return;
    }
    if (!open) {
      faults.push('a packet came with no take open');
      return;
    }
    const packet = readRecordingPacket(data);
    const last = open.runs.at(-1);
    const run =
      last && packet.offset > 0 && last.startFrame === packet.startFrame
        ? last
        : { startFrame: packet.startFrame, samples: [] };
    if (run !== last) {
      open.runs.push(run);
    }
    if (packet.offset !== run.samples.length) {
      faults.push(
        `a packet at frame ${packet.offset} of a run that holds ${run.samples.length}`,
      );
    }
    run.samples.splice(packet.offset, packet.samples.length, ...packet.samples);
  };

  const start = (sessionId: string) => {
    commitOpen();
    if (parked) {
      cut.add(parked.id);
      commit(parked);
      parked = undefined;
    }
    if (refusals > 0) {
      refusals -= 1;
      refused = sessionId;
      outbox.push(finished(sessionId));
      return;
    }
    refused = undefined;
    open = { id: sessionId, runs: [], shifts: new Map() };
    outbox.push({
      type: 'recording.started',
      sessionId,
      recordingId: recording.id,
      tempo: 1,
      transpose: 0,
      octave: 0,
      gainDb: 0,
    });
  };

  const resume = (sessionId: string) => {
    commitOpen();
    if (parked?.id !== sessionId) {
      outbox.push(finished(sessionId));
      return;
    }
    open = parked;
    parked = undefined;
    outbox.push({
      type: 'recording.resumed',
      sessionId,
      recordingId: recording.id,
      runs: open.runs.map((run, index) => ({
        startFrame: run.startFrame,
        frameCount: run.samples.length,
        shift: open?.shifts.get(index) ?? 0,
      })),
    });
  };

  const finish = () => {
    if (refused !== undefined) {
      outbox.push(finished(refused));
      refused = undefined;
      return;
    }
    commitOpen();
  };

  const handle = (message: string | ArrayBuffer) => {
    if (typeof message !== 'string') {
      write(message);
      return;
    }
    const event: HostMessage = JSON.parse(message);
    const sessionId = event.sessionId ?? '';
    if (event.type === 'recording.start') {
      if (event.recordingId !== socket.projectId) {
        faults.push(`the take ${sessionId} came to another project`);
      }
      start(sessionId);
    }
    if (event.type === 'recording.resume') {
      resume(sessionId);
    }
    if (event.type === 'recording.finish') {
      finish();
    }
  };

  return {
    attach: (next) => {
      socket = next;
      processed = 0;
    },
    serve: (count = Number.POSITIVE_INFINITY) => {
      for (
        let served = 0;
        served < count && processed < socket.sent.length;
        served += 1
      ) {
        handle(socket.sent[processed]);
        processed += 1;
      }
    },
    answer: (count = Number.POSITIVE_INFINITY) => {
      const delivered = outbox.slice(0, count);
      outbox = outbox.slice(delivered.length);
      for (const event of delivered) {
        socket.receive(event);
      }
    },
    idle: () => outbox.length === 0 && processed === socket.sent.length,
    drop: (expire) => {
      outbox = [];
      processed = socket.sent.length;
      if (open && expire) {
        stored.set(open.id, open.runs);
        cut.add(open.id);
      }
      if (open && !expire) {
        parked = open;
      }
      open = undefined;
      refused = undefined;
      socket.hangUp();
    },
    recordElsewhere: (sessionId) => {
      const answered = outbox.length;
      start(sessionId);
      outbox = outbox.slice(0, answered);
    },
    refuseNextStart: () => {
      refusals += 1;
    },
    leaveNextTake: () => {
      failures += 1;
    },
    moveRun: (run, shift) => {
      const moved = open?.runs.at(run);
      if (!open || !moved) {
        faults.push('a run that the host does not hold moved');
        return;
      }
      open.shifts.set(run, shift);
      outbox.push({
        type: 'recording.runMoved',
        sessionId: open.id,
        run,
        startFrame: moved.startFrame,
        shift,
      });
    },
    saveLeftTakes: () => {
      const takes = left;
      left = [];
      for (const take of takes) {
        commit(take);
      }
    },
  };
};
