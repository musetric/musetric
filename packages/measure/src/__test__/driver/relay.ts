import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

const pageWaitMs = 10_000;
const answerMs = 30_000;
const pollMs = 50;
const driverPath = '/driver';

const addressSchema = z.object({ port: z.number() });

const idSchema = z.object({ id: z.number().optional() });

const replySchema = z.object({
  id: z.number(),
  result: z
    .object({
      result: z.object({
        value: z.unknown().optional(),
        description: z.string().optional(),
      }),
      wasThrown: z.boolean().optional(),
    })
    .optional(),
  error: z.object({ message: z.string() }).optional(),
});

const takenSchema = z.object({
  pageId: z.string(),
  texts: z.array(z.string()),
});

export type PageEnds = {
  deliver: (text: string) => void;
  fail: (reason: string) => void;
};

export type PageLink = {
  url: string;
  send: (text: string) => void;
  close: () => void;
};

export const linkPageSocket = async (
  server: WebSocketServer,
  ends: PageEnds,
): Promise<PageLink> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          'No page of a measure build connected: start Musetric built with frontendMeasure=true and bring its window forward',
        ),
      );
    }, pageWaitMs);
    let linked = false;
    server.on('connection', (socket, request) => {
      const url = new URL(request.url ?? '', 'ws://127.0.0.1').searchParams.get(
        'url',
      );
      if (typeof url !== 'string') {
        return;
      }
      if (linked) {
        ends.fail('The page connected its console again during the run');
        return;
      }
      linked = true;
      clearTimeout(timer);
      socket.on('message', (data) => {
        ends.deliver(String(data));
      });
      socket.on('close', () => {
        ends.fail('The page closed its console during the run');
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
    });
  });

export const linkPageInspector =
  (url: string, inspectorUrl: string) =>
  async (_server: WebSocketServer, ends: PageEnds): Promise<PageLink> => {
    const socket = new WebSocket(inspectorUrl);
    await once(socket, 'open', { signal: AbortSignal.timeout(pageWaitMs) });
    const closed = new AbortController();
    const pending = new Map<
      number,
      (reply: z.infer<typeof replySchema>) => void
    >();
    let nextId = 0;
    socket.on('message', (data) => {
      const reply = replySchema.safeParse(JSON.parse(String(data)));
      if (reply.success) {
        pending.get(reply.data.id)?.(reply.data);
        pending.delete(reply.data.id);
      }
    });
    socket.on('close', () => {
      ends.fail('The bridge to the iPhone closed during the run');
    });
    const post = (expression: string) => {
      nextId += 1;
      socket.send(
        JSON.stringify({
          id: nextId,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true },
        }),
      );
      return nextId;
    };
    const evaluate = async (expression: string) =>
      new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(`The iPhone's page did not answer within ${answerMs} ms`),
          );
        }, answerMs).unref();
        pending.set(post(expression), (reply) => {
          clearTimeout(timer);
          const { result, error } = reply;
          if (error || result?.wasThrown) {
            reject(new Error(error?.message ?? result?.result.description));
            return;
          }
          resolve(result?.result.value);
        });
      });
    const { pageId } = takenSchema.parse(
      await evaluate('musetricConsole.reset()').catch((error: unknown) => {
        socket.close();
        throw new Error(
          'The page has no measure console: build Musetric with frontendMeasure=true',
          { cause: error },
        );
      }),
    );
    const deliver = (taken: unknown) => {
      const { pageId: takenFrom, texts } = takenSchema.parse(taken);
      if (takenFrom !== pageId) {
        throw new Error('The page was loaded anew during the run');
      }
      texts.forEach(ends.deliver);
    };
    const lose = (error: unknown) => {
      if (!closed.signal.aborted) {
        ends.fail(error instanceof Error ? error.message : String(error));
      }
    };
    const poll = async () => {
      while (!closed.signal.aborted) {
        deliver(await evaluate('musetricConsole.take()'));
        await new Promise((resolve) => {
          setTimeout(resolve, pollMs);
        });
      }
    };
    void poll().catch(lose);
    return {
      url,
      send: (text) => {
        void evaluate(`musetricConsole.send(${JSON.stringify(text)})`)
          .then(deliver)
          .catch(lose);
      },
      close: () => {
        closed.abort();
        post('musetricConsole.reset()');
        socket.close();
      },
    };
  };

export const openConsoleRelay = async (
  port: number,
  linkPage: (server: WebSocketServer, ends: PageEnds) => Promise<PageLink>,
) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port });
  await once(server, 'listening');
  const waiting = new Set<number>();
  const closed = new AbortController();
  let driver: WebSocket | undefined = undefined;
  let broken: string | undefined = undefined;
  const refuse = (id: number, reason: string) => {
    driver?.send(JSON.stringify({ id, error: { message: reason } }));
  };
  const stop = () => {
    closed.abort();
    for (const client of server.clients) {
      client.terminate();
    }
    server.close();
  };
  const page = await linkPage(server, {
    deliver: (text) => {
      const { id } = idSchema.parse(JSON.parse(text));
      if (id !== undefined) {
        waiting.delete(id);
      }
      driver?.send(text);
    },
    fail: (reason) => {
      if (closed.signal.aborted || broken !== undefined) {
        return;
      }
      broken = reason;
      for (const id of waiting) {
        refuse(id, reason);
      }
      waiting.clear();
    },
  }).catch((error: unknown) => {
    stop();
    throw error;
  });
  server.on('connection', (socket, request) => {
    if (request.url !== driverPath) {
      return;
    }
    driver = socket;
    socket.on('message', (data) => {
      const text = String(data);
      const { id } = idSchema.parse(JSON.parse(text));
      if (broken !== undefined) {
        if (id !== undefined) {
          refuse(id, broken);
        }
        return;
      }
      if (id !== undefined) {
        waiting.add(id);
      }
      page.send(text);
    });
  });
  return {
    url: page.url,
    webSocketUrl: `ws://127.0.0.1:${addressSchema.parse(server.address()).port}${driverPath}`,
    close: () => {
      stop();
      page.close();
    },
  };
};
