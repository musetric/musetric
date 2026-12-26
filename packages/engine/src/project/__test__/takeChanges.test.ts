import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/stretch';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recordingStreamChannel } from '../../player/recordingStream.cross.js';
import { spectrogramDataChannel } from '../../spectrogram/protocol.cross.js';
import { createProjectAudio } from '../audio.worker.js';
import { type TakeChange } from '../takeChange.cross.js';
import { createStoredTakes, type TakeLinks } from '../takeChange.worker.js';
import { createTakeDelivery } from '../takeDelivery.worker.js';
import { createVoiceWaveReads } from '../voiceWave.worker.js';

const rate = 48000;

const host = vi.hoisted(() => ({
  take: { octave: 0, gainDb: 0, movedFrames: 0 },
  list: vi.fn(),
}));

vi.mock('../../audioRequest/audioRequest.worker.js', () => ({
  getRecordingPieces: host.list,
  getRecordingPieceRange: async () => new Promise(() => undefined),
}));

vi.mock('../stemPageReaders.worker.js', () => {
  const reader = {
    open: async () => Promise.resolve({ frameCount: rate, pageStarts: [0] }),
    close: () => undefined,
    setWanted: () => undefined,
    read: async () => new Promise(() => undefined),
  };
  return {
    createStemPageReaders: () => ({
      lead: reader,
      backing: reader,
      instrumental: reader,
    }),
  };
});

const listTake = async () =>
  Promise.resolve({
    pieces: [
      {
        takeId: 'take',
        blobId: 'piece',
        sampleRate: rate,
        frameCount: rate,
        songStartFrame: 0,
        tempo: 1,
        transpose: 0,
        correctionDb: 0,
        ...host.take,
      },
    ],
  });

const refusal = (status: number) =>
  new AxiosError('refused', undefined, undefined, undefined, {
    status,
    statusText: '',
    data: undefined,
    headers: {},
    config: { headers: new AxiosHeaders() },
  });

const holdRequests = () => {
  const requests: {
    data: TakeChange;
    accept: () => void;
    refuse: (status: number) => void;
    lose: () => void;
  }[] = [];
  vi.spyOn(axios, 'request').mockImplementation(async (config) => {
    const data: TakeChange = JSON.parse(JSON.stringify(config.data));
    const answer = Promise.withResolvers<{ data: undefined }>();
    requests.push({
      data,
      accept: () => {
        host.take = { ...host.take, ...data };
        answer.resolve({ data: undefined });
      },
      refuse: (status) => {
        answer.reject(refusal(status));
      },
      lose: () => {
        answer.reject(new AxiosError('lost'));
      },
    });
    return answer.promise;
  });
  const next = async (count: number) =>
    vi.waitFor(() => {
      expect(requests).toHaveLength(count);
      return requests[count - 1];
    });
  return { requests, next };
};

type ShownTake = TakeChange & { transpose?: number; songStartFrame?: number };

const openTake = async (links?: TakeLinks) => {
  const spectrogram = new MessageChannel();
  let shown: ShownTake | undefined = undefined;
  spectrogram.port2.onmessage = (
    event: MessageEvent<{ payload?: { takes?: ShownTake[] } }>,
  ) => {
    shown = event.data.payload?.takes?.at(-1) ?? shown;
  };
  const audio = createProjectAudio({
    spectrogramPort: spectrogramDataChannel.outbound(spectrogram.port1),
    livePreview: {
      show: () => undefined,
      place: () => undefined,
      clear: () => undefined,
    },
    voiceWave: createVoiceWaveReads(() => undefined),
    keepAwake: false,
    songReads: { onFailing: () => undefined, onGone: () => undefined },
  });
  audio.setActiveRecording(2);
  await audio.mount(
    {
      projectId: 1,
      sampleRate: rate,
      stemBlobIds: { lead: 'lead', backing: 'backing', instrumental: 'song' },
    },
    new AbortController().signal,
  );
  const takes = createStoredTakes(audio, (takeId) =>
    links?.holds(takeId) ? links : undefined,
  );
  return {
    audio,
    change: async (change: TakeChange, takeId = 'take') =>
      takes.change({ projectId: 1, recordingId: 2, takeId }, change),
    shows: async (values: ShownTake) =>
      vi.waitFor(() => {
        expect(shown).toMatchObject(values);
      }),
  };
};

beforeEach(() => {
  initSync({
    module: readFileSync(
      createRequire(import.meta.url).resolve('@musetric/dsp/stretch.wasm'),
    ),
  });
  host.take = { octave: 0, gainDb: 0, movedFrames: 0 };
  host.list.mockImplementation(listTake);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('takes back only the refused one of two changes at the same time', async () => {
  const { next, requests } = holdRequests();
  const take = await openTake();
  const octave = take.change({ octave: 1 });
  const gain = take.change({ gainDb: 6 });
  await take.shows({ octave: 1, gainDb: 6 });

  const first = await next(1);
  expect(requests).toHaveLength(1);
  first.refuse(409);
  expect(await octave).toEqual({ status: 'failed' });
  await take.shows({ octave: 0, gainDb: 6 });

  const second = await next(2);
  expect(second.data).toEqual({ gainDb: 6 });
  second.accept();
  expect(await gain).toEqual({ status: 'changed', before: { gainDb: 0 } });
  await take.shows({ octave: 0, gainDb: 6 });
});

it('keeps what a later change has set when an earlier one is refused', async () => {
  const { next } = holdRequests();
  const take = await openTake();
  const first = take.change({ octave: 1 });
  const second = take.change({ octave: 2 });

  (await next(1)).refuse(409);
  expect(await first).toEqual({ status: 'failed' });
  await take.shows({ octave: 2 });

  (await next(2)).refuse(404);
  expect(await second).toEqual({ status: 'missing' });
  await take.shows({ octave: 0 });
});

it('shows a moved take where it lies now, and back when the host refuses', async () => {
  const { next } = holdRequests();
  const take = await openTake();
  const move = take.change({ movedFrames: -480 });
  await take.shows({ songStartFrame: -480 });

  (await next(1)).refuse(409);
  expect(await move).toEqual({ status: 'failed' });
  await take.shows({ songStartFrame: 0 });
});

it('lays a take elsewhere only until it is put back, and tells the host nothing', async () => {
  const { next, requests } = holdRequests();
  const take = await openTake();
  const move = take.change({ movedFrames: -480 });
  (await next(1)).accept();
  await move;

  take.audio.layTake({ takeId: 'take', movedFrames: 960 });
  await take.shows({ songStartFrame: 960 });
  take.audio.layTake(undefined);
  await take.shows({ songStartFrame: -480 });

  expect(requests).toHaveLength(1);
});

it('lays a change over a list that was asked for before the host had it', async () => {
  const { next } = holdRequests();
  const take = await openTake();
  const octave = take.change({ octave: 1 });
  const gain = take.change({ gainDb: 6 });
  (await next(1)).accept();
  await octave;

  const asked = Promise.withResolvers<undefined>();
  const early = await listTake();
  host.list.mockImplementationOnce(async () => {
    await asked.promise;
    return early;
  });
  take.audio.reloadRecording();
  await vi.waitFor(() => {
    expect(host.list).toHaveBeenCalledTimes(2);
  });
  (await next(2)).accept();
  await gain;
  asked.resolve(undefined);
  await take.shows({ octave: 1, gainDb: 6 });

  host.take = { octave: -1, gainDb: 3, movedFrames: 0 };
  take.audio.reloadRecording();
  await take.shows({ octave: -1, gainDb: 3 });
});

const openSungTake = async (open: boolean) => {
  const sent: { type?: string; octave?: number }[] = [];
  const link = { open };
  const delivery = createTakeDelivery({
    realtime: {
      isOpen: () => link.open,
      sendJson: (message) => {
        sent.push(message);
      },
      sendBinary: () => undefined,
    },
    onRefused: () => undefined,
    onDelivered: () => undefined,
    onRestored: () => undefined,
    onMoved: () => undefined,
  });
  const take = await openTake(delivery);
  const stream = new MessageChannel();
  const worklet = recordingStreamChannel.inbound(stream.port2);
  delivery.begin(
    {
      takeId: 'sung',
      recordingId: 2,
      sampleRate: rate,
      frameCount: rate,
      latencyFrameCount: 0,
      tempo: 1,
      transpose: 3,
      octave: 0,
      gainDb: 0,
      port: stream.port1,
    },
    take.audio.patchLiveTake,
  );
  worklet.methods.chunk({
    sequence: 1,
    startFrame: 0,
    offset: 0,
    samples: new Float32Array(16),
  });
  await take.shows({ transpose: 3, octave: 0 });
  return {
    ...take,
    sent,
    change: async (change: TakeChange) => take.change(change, 'sung'),
    lose: () => {
      link.open = false;
      delivery.disconnect();
    },
    connect: () => {
      link.open = true;
      delivery.connect();
    },
    hostHolds: (octave: number, resumed: boolean) => {
      const told = { sessionId: 'sung', recordingId: 2, octave };
      delivery.apply(
        resumed
          ? { type: 'recording.resumed', ...told, runs: [] }
          : {
              type: 'recording.started',
              ...told,
              tempo: 1,
              transpose: 3,
              gainDb: 0,
            },
      );
    },
  };
};

it('changes the octave of a take that is still sung', async () => {
  const { next } = holdRequests();
  const take = await openSungTake(true);
  take.hostHolds(0, false);

  const lower = take.change({ octave: -1 });
  await take.shows({ octave: -1 });
  (await next(1)).accept();
  expect(await lower).toEqual({ status: 'changed', before: { octave: 0 } });

  const upper = take.change({ octave: 1 });
  await take.shows({ octave: 1 });
  (await next(2)).refuse(500);
  expect(await upper).toEqual({ status: 'failed' });
  await take.shows({ octave: -1 });
});

it('starts a take on the host in the octave it was given without a connection', async () => {
  const { requests } = holdRequests();
  const take = await openSungTake(false);

  const lower = take.change({ octave: -1 });
  await take.shows({ octave: -1 });
  take.connect();
  expect(take.sent).toMatchObject([{ type: 'recording.start', octave: -1 }]);
  take.hostHolds(-1, false);

  expect(await lower).toEqual({ status: 'changed', before: { octave: 0 } });
  expect(requests).toEqual([]);
});

it('tells the host the octave again when the connection was lost meanwhile', async () => {
  const { next, requests } = holdRequests();
  const take = await openSungTake(true);
  take.hostHolds(0, false);

  const lower = take.change({ octave: -1 });
  (await next(1)).lose();
  take.lose();
  await take.shows({ octave: -1 });
  take.connect();
  expect(take.sent.at(-1)).toMatchObject({ type: 'recording.resume' });
  expect(requests).toHaveLength(1);
  take.hostHolds(0, true);

  const again = await next(2);
  expect(again.data).toEqual({ octave: -1 });
  again.accept();
  expect(await lower).toEqual({ status: 'changed', before: { octave: 0 } });
  await take.shows({ octave: -1 });
});

it('tells the host the new place of a take that waited for the connection', async () => {
  const { next } = holdRequests();
  const take = await openSungTake(false);

  const moved = take.change({ octave: -1, movedFrames: 480 });
  await take.shows({ octave: -1, songStartFrame: 480 });
  take.connect();
  const [start] = take.sent;
  expect(start).toMatchObject({ type: 'recording.start', octave: -1 });
  expect(start).not.toHaveProperty('movedFrames');
  take.hostHolds(-1, false);

  const asked = await next(1);
  expect(asked.data).toEqual({ octave: -1, movedFrames: 480 });
  asked.accept();
  expect(await moved).toMatchObject({ status: 'changed' });
});
