import { openWorkerChannel, type WorkerChannel } from './workerChannel.js';

const epochNow = () => performance.timeOrigin + performance.now();

const watchRequests = (channel: WorkerChannel) => {
  const workerId = crypto.getRandomValues(new Uint32Array(2)).join('.');
  const fetchNative = fetch;
  let watching = false;
  let count = 0;
  channel.listen((message) => {
    if (message.kind === 'watchRequests') {
      ({ watching } = message);
    }
  });
  const watchedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!watching) {
      return fetchNative(input, init);
    }
    count += 1;
    const id = `${workerId}.${count}`;
    const end = (failed: boolean) => {
      channel.post({ kind: 'requestEnded', id, endedAt: epochNow(), failed });
    };
    channel.post({
      kind: 'requestSent',
      id,
      url: input instanceof Request ? input.url : String(input),
      sentAt: epochNow(),
    });
    const response = await fetchNative(input, init).catch((error: unknown) => {
      end(true);
      throw error;
    });
    void response
      .clone()
      .arrayBuffer()
      .then(
        () => {
          end(false);
        },
        () => {
          end(true);
        },
      );
    return response;
  };
  // eslint-disable-next-line musetric/no-global-state -- the measure build sees the requests of a worker only through its fetch
  Object.assign(globalThis, { fetch: watchedFetch });
};

watchRequests(openWorkerChannel());
