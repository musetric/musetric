import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getMasterAudioRange, getMasterWave } from '../audioRequest.worker.js';

const origin = 'http://127.0.0.1';
const answers = vi.fn<(request: Request) => Promise<Response>>();
const { baseURL } = axios.defaults;

const readRequest = (index: number): Request => answers.mock.calls[index][0];

beforeEach(() => {
  axios.defaults.baseURL = origin;
  vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) =>
    answers(
      input instanceof Request ? input : new Request(`${origin}${input}`, init),
    ),
  );
});

afterEach(() => {
  axios.defaults.baseURL = baseURL;
  answers.mockReset();
  vi.unstubAllGlobals();
});

it('asks again for what may change and names the file it may keep', async () => {
  answers.mockImplementation(async (request) =>
    Promise.resolve(
      new Response(new Uint8Array(4), {
        status: request.headers.has('range') ? 206 : 200,
      }),
    ),
  );
  const { signal } = new AbortController();

  await getMasterWave(1, 'lead', signal);
  await getMasterAudioRange({
    projectId: 1,
    type: 'lead',
    blobId: 'lead-file',
    from: 0,
    to: 4,
    signal,
  });

  expect(readRequest(0).url).toContain('/api/audio/project/1/master/lead/wave');
  expect(readRequest(0).cache).toBe('no-cache');
  expect(readRequest(1).url).toContain('/master/lead/content/lead-file');
  expect(readRequest(1).headers.get('range')).toBe('bytes=0-3');
  expect(readRequest(1).cache).toBe('default');
});

it('tells what the server said when it refuses', async () => {
  answers.mockResolvedValue(
    new Response(new TextEncoder().encode('{"message":"No such song"}'), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }),
  );

  const refused = getMasterWave(1, 'lead', new AbortController().signal);

  await expect(refused).rejects.toMatchObject({ response: { status: 404 } });
});

it('gives up a request that is no longer wanted', async () => {
  answers.mockImplementation(
    async (request) =>
      new Promise((_, reject) => {
        request.signal.addEventListener('abort', () => {
          reject(new DOMException('gone', 'AbortError'));
        });
      }),
  );
  const controller = new AbortController();

  const asked = getMasterWave(1, 'lead', controller.signal);
  controller.abort();

  await expect(asked).rejects.toSatisfy(axios.isCancel);
});
