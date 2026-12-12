import { type NewestColumns } from '../analysis/edges.js';

export type DrawnFrame = [
  startedAt: number,
  playheadFrame: number,
  playing: number,
];

export type RenderedFrameLog = {
  startedAt: number;
  submittedAt: number;
  doneAt: number;
  playing: boolean;
  playheadFrame: number;
  metrics: Record<string, number>;
};

export type EdgeLog = {
  startedAt: number;
  playheadFrame: number;
  renderedAt: number;
  pitchEdge: number;
  energyEdge: number;
  writtenEnd: number;
  level: number;
  newest?: NewestColumns;
};

export type SpectrogramLog = {
  drawn: DrawnFrame[];
  frames: RenderedFrameLog[];
  edges: EdgeLog[];
};

export type WorkerMessage =
  | { kind: 'watchFrames' }
  | { kind: 'framesWatched' }
  | { kind: 'takeFrames' }
  | { kind: 'framesTaken'; log: SpectrogramLog }
  | { kind: 'watchRequests'; watching: boolean }
  | { kind: 'requestSent'; id: string; url: string; sentAt: number }
  | { kind: 'requestEnded'; id: string; endedAt: number; failed: boolean };

export type WorkerChannel = {
  post: (message: WorkerMessage) => void;
  listen: (listener: (message: WorkerMessage) => void) => () => void;
};

export const openWorkerChannel = (): WorkerChannel => {
  const channel = new BroadcastChannel('musetric-measure');
  return {
    post: (message) => {
      channel.postMessage(message);
    },
    listen: (listener) => {
      const receive = (event: MessageEvent<WorkerMessage>) => {
        listener(event.data);
      };
      channel.addEventListener('message', receive);
      return () => {
        channel.removeEventListener('message', receive);
      };
    },
  };
};
