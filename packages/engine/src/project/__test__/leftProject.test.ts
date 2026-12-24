import { type FetchRange, type MasterPages } from '@musetric/audio/decoder';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { recordingStreamChannel } from '../../player/recordingStream.cross.js';
import { heldTakeKey } from '../../player/takeKey.cross.js';
import { createStemPageReaders } from '../stemPageReaders.worker.js';
import {
  createProject,
  rate,
  stubStemWorkers,
  takeStart,
} from './projectPage.js';
import { activeRecording, flushPorts, stemBlobIds } from './takeHost.js';

const parts = { samples: true, mean: false };

vi.mock('@musetric/audio/decoder', () => ({
  openMasterPages: async (
    fetchRange: FetchRange,
    signal: AbortSignal,
  ): Promise<MasterPages> => {
    const [pageCount] = await fetchRange(0, 1, signal);
    return {
      frameCount: pageCount * rate,
      sampleRate: rate,
      channelCount: 2,
      pageStarts: Array.from({ length: pageCount }, (_, at) => at * rate),
      read: async (index, _parts, readSignal) => {
        await fetchRange(index + 1, index + 2, readSignal);
        return {
          index,
          startFrame: index * rate,
          frameCount: rate,
          samples: new Float32Array(2 * rate),
          mean: new Float32Array(rate),
        };
      },
      free: () => undefined,
    };
  },
}));

const secondsOf = (projectId: number) => projectId + 1;

const recordingOf = (projectId: number) => ({
  ...activeRecording,
  id: projectId * 10,
});

type Asked = {
  what: 'list' | 'stems' | 'pieces' | 'take' | 'master';
  projectId: number;
  from: number;
  signal: AbortSignal | undefined;
  answer: () => void;
};

type Hangs = (asked: Asked, earlier: Asked[]) => boolean;

const hangsWhenAskedAgain: Hangs = (asked, earlier) =>
  asked.what === 'pieces' && earlier.some((other) => other.what === 'pieces');

const serveHost = (hangs: Hangs, heedsAbort = true) => {
  const requests: Asked[] = [];
  const serve = async <Answer>(
    request: Omit<Asked, 'projectId' | 'answer'> & { url: string },
    respond: (projectId: number) => Answer,
  ) => {
    const { url, ...rest } = request;
    const projectId = Number(/project\/(\d+)/.exec(url)?.[1]);
    const { promise, resolve, reject } = Promise.withResolvers<Answer>();
    const answer = () => {
      resolve(respond(projectId));
    };
    const asked = { ...rest, projectId, answer };
    const hung = hangs(asked, [...requests]);
    requests.push(asked);
    if (!hung) {
      answer();
    } else if (heedsAbort) {
      rest.signal?.addEventListener('abort', () => {
        reject(new Error('The request was given up'));
      });
    }
    return promise;
  };
  const kinds = [
    { end: '/recording/list', what: 'list' },
    { end: '/stems', what: 'stems' },
    { end: '/pieces', what: 'pieces' },
    { end: '/take', what: 'take' },
  ] as const;
  vi.spyOn(axios, 'request').mockImplementation(async (config) => {
    const { url = '' } = config;
    const what = kinds.find((kind) => url.endsWith(kind.end))?.what ?? 'master';
    const signal =
      config.signal instanceof AbortSignal ? config.signal : undefined;
    return serve({ what, url, from: 0, signal }, (projectId) => {
      const recordings = [recordingOf(projectId)];
      return { data: { ...stemBlobIds, recordings, pieces: [] } };
    });
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('range') ?? '';
    const from = Number(/\d+/.exec(range)?.[0]);
    const signal = init.signal ?? undefined;
    return serve(
      { what: 'master', url, from, signal },
      (projectId) =>
        new Response(Uint8Array.of(secondsOf(projectId)), { status: 206 }),
    );
  });
  return requests;
};

type OpenProject = ReturnType<typeof createProject>;

const singTake = (engine: OpenProject['engine'], draft: boolean) => {
  const stream = new MessageChannel();
  engine.startRecordingStream({ ...takeStart(stream.port1), draft });
  const worklet = recordingStreamChannel.inbound(stream.port2);
  const samples = Float32Array.of(0.5);
  worklet.methods.chunk({ sequence: 1, startFrame: 0, offset: 0, samples });
  worklet.methods.flush({ sequence: 2 });
  engine.finishRecordingStream({ takeId: 'take', sequence: 2 });
};

const singTry = async (project: OpenProject) => {
  singTake(project.engine, true);
  project.engine.settleLoopTry({ keep: true });
  const settled = await project.told('loopTrySettled');
  return settled?.loopTry?.id ?? '';
};

const ofKind = (requests: Asked[], what: string) =>
  requests.filter((asked) => asked.what === what);

const waitForKind = async (requests: Asked[], what: string, count: number) =>
  vi.waitFor(
    () => {
      const asked = ofKind(requests, what);
      expect(asked).toHaveLength(count);
      return asked;
    },
    { timeout: 4000 },
  );

const aborted = (requests: Asked[]) =>
  requests.map((asked) => asked.signal?.aborted);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const hanging = [
  { what: 'list', count: 1 },
  { what: 'stems', count: 1 },
  { what: 'pieces', count: 1 },
  { what: 'master', count: 3 },
].flatMap((hung) => [1, 2].map((next) => ({ ...hung, next })));

it.each(hanging)(
  'opens project $next when project 1 is left while its $what hangs',
  async (hung) => {
    const { what, count, next } = hung;
    const errors = vi.spyOn(console, 'error');
    const isHung: Hangs = (asked, earlier) =>
      asked.what === what &&
      earlier.filter((other) => other.what === what).length < count;
    const requests = serveHost(isHung);
    const project = createProject();
    project.engine.mount({ projectId: 1, sampleRate: rate });
    await waitForKind(requests, what, count);

    project.engine.unmount();
    const opened = await project.open(next);
    await flushPorts();

    expect(opened).toEqual({ frameCount: secondsOf(next) * rate });
    expect(aborted(ofKind(requests, what))).toEqual(
      ofKind(requests, what).map((_asked, order) => order < count),
    );
    expect(project.received.map((message) => message.type)).toEqual([
      ...(what === 'list' ? [] : ['recordingsChanged']),
      'unmounted',
      'recordingsChanged',
      'mounted',
    ]);
    expect(errors).not.toHaveBeenCalled();
  },
);

it('keeps the recordings of a project that was left out of the next one', async () => {
  const requests = serveHost(
    (asked) => asked.what === 'list' && asked.projectId === 1,
    false,
  );
  const project = createProject();
  project.engine.mount({ projectId: 1, sampleRate: rate });
  const [list] = await waitForKind(requests, 'list', 1);
  project.engine.unmount();
  await project.open(2);
  list.answer();
  await flushPorts();

  expect(
    project.received.filter((message) => message.type === 'recordingsChanged'),
  ).toEqual([
    { type: 'recordingsChanged', payload: { recordings: [recordingOf(2)] } },
  ]);
  const left = requests.filter((asked) => asked.projectId === 1);
  const kinds = new Set(left.map((asked) => asked.what));
  expect(kinds).toEqual(new Set(['list', 'stems']));
});

it('keeps the newer list when the one it asked for comes later', async () => {
  const requests = serveHost((asked) => asked.what === 'list');
  const project = createProject();
  project.engine.mount({ projectId: 1, sampleRate: rate });
  const [list] = await waitForKind(requests, 'list', 1);
  const [socket] = project.sockets;
  socket.open();
  const recordings = [{ ...recordingOf(1), name: 'Newer' }];
  socket.receive({ type: 'recording.list', recordings });
  list.answer();
  await project.told('mounted');

  expect(
    project.received.filter((message) => message.type === 'recordingsChanged'),
  ).toEqual([{ type: 'recordingsChanged', payload: { recordings } }]);
});

it('shows a take on its way only in its own project', async () => {
  serveHost(() => false);
  const project = createProject();
  const { engine, sockets, told } = project;
  await project.open(1);
  sockets[0].open();
  const stream = new MessageChannel();
  const start = takeStart(stream.port1);
  engine.startRecordingStream(start);
  const worklet = recordingStreamChannel.inbound(stream.port2);
  const sing = (sequence: number) => {
    const samples = Float32Array.of(0.5);
    const offset = sequence - 1;
    worklet.methods.chunk({ sequence, startFrame: 0, offset, samples });
  };
  sing(1);
  engine.unmount();
  await told('unmounted');
  await project.open(2);
  sing(2);
  worklet.methods.flush({ sequence: 3 });
  engine.finishRecordingStream({ takeId: start.takeId, sequence: 3 });
  await told('recordingStreamFinished');
  await flushPorts();
  expect(project.shownTakes()).toEqual([]);

  engine.unmount();
  await told('unmounted');
  await project.open(1);
  await flushPorts();
  expect(project.shownTakes()).toEqual([heldTakeKey('take', 0)]);
});

it('goes on while the host keeps back the answer to a change of a take', async () => {
  const requests = serveHost((asked) => asked.what === 'take');
  const project = createProject();
  const { engine, sockets, told } = project;
  await project.open(1);
  const [socket] = sockets;
  socket.open();
  singTake(engine, false);
  await vi.waitFor(() => {
    expect(socket.sent).toHaveLength(1);
  });
  socket.receive({ type: 'recording.started', sessionId: 'take', octave: 0 });
  await told('recordingStreamFinished');

  const change = { octave: 1 };
  engine.changeTake({ changeId: 1, projectId: 1, takeId: 'take', change });
  const [asked] = await waitForKind(requests, 'take', 1);
  engine.unmount();
  await told('unmounted');
  asked.answer();
  expect(await told('takeChanged')).toMatchObject({ changeId: 1 });
});

it('refuses a take that begins when its project was left', async () => {
  serveHost(() => false);
  const project = createProject();
  await project.open(2);
  project.sockets[0].open();
  project.engine.startRecordingStream(takeStart(new MessageChannel().port1));

  expect(await project.told('takeRefused')).toEqual({
    takeId: 'take',
    reason: 'failed',
  });
  expect(project.sockets).toHaveLength(1);
  expect(project.sockets[0].sent).toEqual([]);
});

it('closes a socket that still connects when its project is left', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  serveHost(() => false);
  const project = createProject();
  await project.open(1);
  expect(project.sockets[0].readyState).toBe(WebSocket.CONNECTING);

  project.engine.unmount();
  await project.told('unmounted');
  await vi.advanceTimersByTimeAsync(10_000);

  expect(project.sockets.map((socket) => socket.readyState)).toEqual([
    WebSocket.CLOSED,
  ]);
});

it('is silent about the pieces that it read again when the project was left', async () => {
  const errors = vi.spyOn(console, 'error');
  const requests = serveHost(hangsWhenAskedAgain);
  const project = createProject();
  await project.open(1);
  project.sockets[0].open();
  project.sockets[0].receive({
    type: 'recording.changed',
    recordingId: recordingOf(1).id,
  });
  await waitForKind(requests, 'pieces', 2);
  project.engine.unmount();
  await project.told('unmounted');
  await flushPorts();

  expect(aborted(ofKind(requests, 'pieces'))).toEqual([true, true]);
  expect(errors).not.toHaveBeenCalled();
});

it('reads a page while the one that was given up hangs', async () => {
  const requests = serveHost((asked) => asked.from === 1);
  stubStemWorkers();
  const { lead } = createStemPageReaders(false);
  const { signal } = new AbortController();
  const master = { projectId: 1, blobId: stemBlobIds.lead, sampleRate: rate };
  await lead.open(master, signal);
  const seek = new AbortController();
  const left = lead.read(0, parts, seek.signal);
  const next = lead.read(1, parts, signal);
  await vi.waitFor(() => {
    expect(requests.at(-1)?.from).toBe(1);
  });
  seek.abort();

  await expect(left).rejects.toBe(seek.signal.reason);
  expect((await next).index).toBe(1);
});

it('inserts a try of a loop whose project was left', async () => {
  const requests = serveHost((asked) => asked.what === 'take');
  const project = createProject();
  await project.open(1);
  const tryId = await singTry(project);

  project.engine.insertLoopTry({
    projectId: 1,
    tryId,
    sampleRate: rate,
    frameCount: rate,
  });
  project.engine.unmount();
  const [insertion] = await waitForKind(requests, 'take', 1);
  insertion.answer();
  await project.told('unmounted');

  expect(insertion.signal).toBeUndefined();
  expect(project.received.at(-2)).toEqual({
    type: 'loopTryInserted',
    payload: { inserted: true },
  });
});

it('leaves a project whose pieces hang after a try was inserted', async () => {
  const requests = serveHost(hangsWhenAskedAgain);
  const project = createProject();
  await project.open(1);
  const tryId = await singTry(project);

  project.engine.insertLoopTry({
    projectId: 1,
    tryId,
    sampleRate: rate,
    frameCount: rate,
  });
  project.engine.unmount();
  await project.told('unmounted');

  expect(ofKind(requests, 'take')).toHaveLength(1);
});
