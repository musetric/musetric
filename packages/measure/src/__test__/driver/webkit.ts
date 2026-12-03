import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { type WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { findInspectedPage } from './inspector.js';
import { type LinkEnds, type PageLink } from './link.js';

const connectMs = 10_000;
const pollMs = 50;
const receiveFunction = 'function (text) { return this.receive(text); }';
const takeFunction = 'function () { return this.take(); }';

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const calledSchema = z.object({
  result: z.object({
    value: z.unknown().optional(),
    description: z.string().optional(),
  }),
  wasThrown: z.boolean().optional(),
});

const takenSchema = z.object({
  pageId: z.string(),
  texts: z.array(z.string()),
});

export const linkIphonePage = async (
  port: number,
  ends: LinkEnds,
): Promise<PageLink> => {
  const { inspector, objectId } = await findInspectedPage(port);
  const closed = new AbortController();
  inspector.listen({ receive: () => undefined, lose: ends.fail });
  const call = async (called: object) => {
    const { result, wasThrown } = calledSchema.parse(
      await inspector.send('Runtime.callFunctionOn', {
        objectId,
        returnByValue: true,
        ...called,
      }),
    );
    if (wasThrown) {
      throw new Error(result.description ?? 'The page threw');
    }
    return takenSchema.parse(result.value);
  };
  const take = async () => call({ functionDeclaration: takeFunction });
  const { pageId } = await take();
  const deliver = (taken: z.infer<typeof takenSchema>) => {
    if (taken.pageId !== pageId) {
      throw new Error('it is another page');
    }
    taken.texts.forEach(ends.deliver);
  };
  const poll = async () => {
    while (!closed.signal.aborted) {
      const taken = await take();
      deliver(taken);
      if (taken.texts.length === 0) {
        await setTimeout(pollMs);
      }
    }
  };
  void poll().catch((error: unknown) => {
    ends.fail(
      `The page was loaded anew or left during the run: ${describe(error)}`,
    );
  });
  return {
    send: async (text) => {
      deliver(
        await call({
          functionDeclaration: receiveFunction,
          arguments: [{ value: text }],
          userGesture: true,
        }),
      );
    },
    close: () => {
      closed.abort();
      inspector.close();
    },
  };
};

const waitForPage = async (server: WebSocketServer): Promise<WebSocket> => {
  const [socket]: WebSocket[] = await once(server, 'connection', {
    signal: AbortSignal.timeout(connectMs),
  }).catch((error: unknown) => {
    throw new Error(
      'No page of a measure build connected: start Musetric built with frontendMeasure=true and bring its window forward',
      { cause: error },
    );
  });
  return socket;
};

export const linkMacPage = async (
  port: number,
  ends: LinkEnds,
): Promise<PageLink> => {
  const server = new WebSocketServer({ host: '127.0.0.1', port });
  await once(server, 'listening');
  const close = () => {
    for (const client of server.clients) {
      client.terminate();
    }
    server.close();
  };
  const socket = await waitForPage(server).catch((error: unknown) => {
    close();
    throw error;
  });
  socket.on('message', (data) => {
    ends.deliver(String(data));
  });
  socket.on('error', (error) => {
    ends.fail(`The connection of the page broke: ${error.message}`);
  });
  socket.on('close', () => {
    ends.fail('The page closed its connection during the run');
  });
  server.on('connection', () => {
    ends.fail('The page connected again during the run');
  });
  return {
    send: async (text) =>
      new Promise((resolve, reject) => {
        socket.send(text, (error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      }),
    close,
  };
};
