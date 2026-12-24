import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/stretch';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { spectrogramDataChannel } from '../../spectrogram/protocol.cross.js';
import { createProjectAudio } from '../audio.worker.js';
import { type TakeChange } from '../takeChange.cross.js';
import { createStoredTakes } from '../takeChange.worker.js';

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

type ShownTake = TakeChange & { songStartFrame?: number };

const openTake = async () => {
  const spectrogram = new MessageChannel();
  let shown: ShownTake | undefined = undefined;
  spectrogram.port2.onmessage = (
    event: MessageEvent<{ payload?: { takes?: ShownTake[] } }>,
  ) => {
    shown = event.data.payload?.takes?.[0] ?? shown;
  };
  const audio = createProjectAudio({
    spectrogramPort: spectrogramDataChannel.outbound(spectrogram.port1),
    livePreview: {
      show: () => undefined,
      place: () => undefined,
      clear: () => undefined,
    },
    keepAwake: false,
  });
  audio.setActiveRecording(2);
  await audio.mount(
    { projectId: 1, sampleRate: rate },
    new AbortController().signal,
  );
  const takes = createStoredTakes(audio);
  return {
    audio,
    change: async (change: TakeChange) =>
      takes.change({ projectId: 1, recordingId: 2, takeId: 'take' }, change),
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
