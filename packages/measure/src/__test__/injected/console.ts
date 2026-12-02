const channelName = 'musetric-measure-console';
const socketUrl = 'ws://127.0.0.1:9336/page';
const retryMs = 250;
const pollMs = 1000;
const goneMs = 5000;
const measureTag = '[measure]';

const evaluate = async (expression: unknown) => {
  try {
    const value: unknown = await (0, eval)(String(expression));
    return { result: { value } };
  } catch (error) {
    return { result: {}, exceptionDetails: { text: String(error) } };
  }
};

type Emit = (message: object) => void;

const watchRequests = (sessionId: string, enabled: Set<string>, emit: Emit) => {
  const fetchNative = fetch;
  let count = 0;
  const watchedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!enabled.has('Network.enable')) {
      return fetchNative(input, init);
    }
    count += 1;
    const requestId = `${sessionId}.${count}`;
    const end = (method: string) => {
      emit({
        method,
        params: { requestId, timestamp: performance.now() / 1000 },
      });
    };
    const sentAt = performance.now();
    emit({
      method: 'Network.requestWillBeSent',
      params: {
        requestId,
        request: {
          url: new URL(
            input instanceof Request ? input.url : String(input),
            location.href,
          ).href,
        },
        wallTime: (performance.timeOrigin + sentAt) / 1000,
        timestamp: sentAt / 1000,
      },
    });
    const response = await fetchNative(input, init).catch((error: unknown) => {
      end('Network.loadingFailed');
      throw error;
    });
    void response
      .clone()
      .arrayBuffer()
      .then(
        () => {
          end('Network.loadingFinished');
        },
        () => {
          end('Network.loadingFailed');
        },
      );
    return response;
  };
  // eslint-disable-next-line musetric/no-global-state -- the console sees the requests of the page and of its workers only through their fetch
  Object.assign(globalThis, { fetch: watchedFetch });
};

type ConsoleRequest = {
  id: number;
  method: string;
  params?: { expression?: string };
  sessionId?: string;
};

const createTarget = (sessionId: string, enabled: Set<string>, emit: Emit) => {
  const info = console.info.bind(console);
  console.info = (...args: unknown[]) => {
    info(...args);
    if (enabled.has('Runtime.enable') && args[0] === measureTag) {
      emit({
        method: 'Runtime.consoleAPICalled',
        params: { type: 'info', args: args.map((value) => ({ value })) },
      });
    }
  };
  watchRequests(sessionId, enabled, emit);
  return async (request: ConsoleRequest) => {
    const { id, method, params } = request;
    if (method === 'Runtime.evaluate') {
      return { id, result: await evaluate(params?.expression) };
    }
    enabled.add(method);
    return { id, result: {} };
  };
};

type DriverLink = {
  reset: () => void;
  send: (text: string) => Promise<void>;
  take: () => Promise<string[]>;
};

const connectSocket = (link: DriverLink) => {
  const socket = new WebSocket(
    `${socketUrl}?url=${encodeURIComponent(location.href)}`,
  );
  socket.addEventListener('open', async () => {
    link.reset();
    while (socket.readyState === WebSocket.OPEN) {
      for (const text of await link.take()) {
        socket.send(text);
      }
    }
  });
  socket.addEventListener('message', (event) => {
    void link.send(String(event.data));
  });
  socket.addEventListener('close', () => {
    link.reset();
    setTimeout(() => {
      connectSocket(link);
    }, retryMs);
  });
};

type ChannelMessage =
  | { kind: 'hello'; sessionId: string; url: string }
  | { kind: 'toWorker'; sessionId: string; request: ConsoleRequest }
  | { kind: 'fromWorker'; sessionId: string; message: object }
  | { kind: 'reset' };

const startPage = (channel: BroadcastChannel) => {
  const enabled = new Set<string>();
  const workers = new Map<string, string>();
  const outbox: string[] = [];
  let seenAt = -goneMs;
  let wake: () => void = () => undefined;
  const leave = () => {
    outbox.length = 0;
    enabled.clear();
    channel.postMessage({ kind: 'reset' });
    wake();
  };
  const emit = (message: object) => {
    if (performance.now() - seenAt > goneMs) {
      leave();
      return;
    }
    outbox.push(JSON.stringify(message));
    wake();
  };
  const attach = (url: string, sessionId: string) => {
    emit({
      method: 'Target.attachedToTarget',
      params: { sessionId, targetInfo: { type: 'worker', url } },
    });
  };
  const answer = createTarget('page', enabled, emit);
  channel.addEventListener('message', (event: MessageEvent<ChannelMessage>) => {
    const { data } = event;
    if (data.kind === 'hello') {
      workers.set(data.sessionId, data.url);
      if (enabled.has('Target.setAutoAttach')) {
        attach(data.url, data.sessionId);
      }
    }
    if (data.kind === 'fromWorker') {
      emit({ ...data.message, sessionId: data.sessionId });
    }
  });
  const link: DriverLink = {
    reset: () => {
      seenAt = performance.now();
      leave();
    },
    send: async (text) => {
      seenAt = performance.now();
      const { sessionId, ...request }: ConsoleRequest = JSON.parse(text);
      if (sessionId !== undefined) {
        channel.postMessage({ kind: 'toWorker', sessionId, request });
        return;
      }
      const reply = await answer(request);
      if (request.method === 'Target.setAutoAttach') {
        workers.forEach(attach);
      }
      emit(reply);
    },
    take: async () => {
      seenAt = performance.now();
      if (outbox.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, pollMs);
        });
      }
      return outbox.splice(0);
    },
  };
  if (import.meta.env.TAURI_ENV_PLATFORM === 'ios') {
    // eslint-disable-next-line musetric/no-global-state -- the driver reaches the console of an iPhone's page only through Runtime.evaluate
    Object.assign(globalThis, { musetricConsole: link });
  } else {
    connectSocket(link);
  }
};

const startWorker = (channel: BroadcastChannel) => {
  const sessionId = crypto.getRandomValues(new Uint32Array(2)).join('.');
  const enabled = new Set<string>();
  const post = (message: object) => {
    channel.postMessage({ kind: 'fromWorker', sessionId, message });
  };
  const answer = createTarget(sessionId, enabled, post);
  channel.addEventListener('message', (event: MessageEvent<ChannelMessage>) => {
    const { data } = event;
    if (data.kind === 'reset') {
      enabled.clear();
    }
    if (data.kind === 'toWorker' && data.sessionId === sessionId) {
      void answer(data.request).then(post);
    }
  });
  channel.postMessage({ kind: 'hello', sessionId, url: location.href });
};

const channel = new BroadcastChannel(channelName);
if (typeof document === 'undefined') {
  startWorker(channel);
} else {
  startPage(channel);
}
