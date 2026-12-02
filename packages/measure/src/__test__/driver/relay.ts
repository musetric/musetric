import { once } from 'node:events';
import { type IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

const pageWaitMs = 10_000;
const driverPath = '/driver';

const addressSchema = z.object({ port: z.number() });

const replySchema = z.object({
  id: z.number().optional(),
  result: z
    .object({
      result: z
        .object({
          objectId: z.string().optional(),
          value: z.unknown().optional(),
          description: z.string().optional(),
        })
        .optional(),
      wasThrown: z.boolean().optional(),
    })
    .optional(),
  error: z.object({ message: z.string() }).optional(),
});

type Deliver = (text: string) => void;

export type PageLink = {
  url: string;
  send: (text: string) => void;
  close: () => void;
};

export const linkPageSocket = async (
  server: WebSocketServer,
  deliver: Deliver,
): Promise<PageLink> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          'No page of a measure build connected: start Musetric built with frontendMeasure=true and bring its window forward',
        ),
      );
    }, pageWaitMs);
    const connect = (socket: WebSocket, request: IncomingMessage) => {
      const url = new URL(request.url ?? '', 'ws://127.0.0.1').searchParams.get(
        'url',
      );
      if (typeof url !== 'string') {
        return;
      }
      clearTimeout(timer);
      server.off('connection', connect);
      socket.on('message', (data) => {
        deliver(String(data));
      });
      resolve({
        url,
        send: (text) => {
          socket.send(text);
        },
        close: () => {
          socket.terminate();
        },
      });
    };
    server.on('connection', connect);
  });

export const linkPageInspector =
  (url: string, inspectorUrl: string) =>
  async (_server: WebSocketServer, deliver: Deliver): Promise<PageLink> => {
    const socket = new WebSocket(inspectorUrl);
    await once(socket, 'open');
    const closed = new AbortController();
    const pending = new Map<
      number,
      (reply: z.infer<typeof replySchema>) => void
    >();
    let nextId = 0;
    socket.on('message', (data) => {
      const reply = replySchema.parse(JSON.parse(String(data)));
      if (reply.id !== undefined) {
        pending.get(reply.id)?.(reply);
        pending.delete(reply.id);
      }
    });
    const send = (method: string, params: object) => {
      nextId += 1;
      socket.send(JSON.stringify({ id: nextId, method, params }));
      return nextId;
    };
    const call = async (method: string, params: object) =>
      new Promise<unknown>((resolve, reject) => {
        pending.set(send(method, params), (reply) => {
          const { result, error } = reply;
          if (error || result?.wasThrown) {
            reject(new Error(error?.message ?? result?.result?.description));
            return;
          }
          resolve(result?.result?.objectId ?? result?.result?.value);
        });
      });
    const close = () => {
      closed.abort();
      socket.close();
    };
    await call('Runtime.evaluate', {
      expression: 'musetricConsole.reset()',
    }).catch((error: unknown) => {
      close();
      throw new Error(
        'The page has no measure console: build Musetric with frontendMeasure=true',
        { cause: error },
      );
    });
    const poll = async () => {
      while (!closed.signal.aborted) {
        const promiseObjectId = await call('Runtime.evaluate', {
          expression: 'musetricConsole.take()',
        });
        const texts = await call('Runtime.awaitPromise', {
          promiseObjectId,
          returnByValue: true,
        });
        send('Runtime.releaseObject', { objectId: promiseObjectId });
        z.array(z.string()).parse(texts).forEach(deliver);
      }
    };
    void poll().catch((error: unknown) => {
      if (!closed.signal.aborted) {
        console.error('Lost the console of the page', error);
      }
    });
    return {
      url,
      send: (text) => {
        send('Runtime.evaluate', {
          expression: `void musetricConsole.send(${JSON.stringify(text)})`,
        });
      },
      close,
    };
  };

export const openConsoleRelay = async (
  port: number,
  linkPage: (server: WebSocketServer, deliver: Deliver) => Promise<PageLink>,
) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port });
  await once(server, 'listening');
  const drivers = new Set<WebSocket>();
  const stop = () => {
    for (const client of server.clients) {
      client.terminate();
    }
    server.close();
  };
  const page = await linkPage(server, (text) => {
    for (const driver of drivers) {
      driver.send(text);
    }
  }).catch((error: unknown) => {
    stop();
    throw error;
  });
  server.on('connection', (socket, request) => {
    if (request.url !== driverPath) {
      return;
    }
    drivers.add(socket);
    socket.on('message', (data) => {
      page.send(String(data));
    });
  });
  return {
    url: page.url,
    webSocketUrl: `ws://127.0.0.1:${addressSchema.parse(server.address()).port}${driverPath}`,
    close: () => {
      page.close();
      stop();
    },
  };
};
