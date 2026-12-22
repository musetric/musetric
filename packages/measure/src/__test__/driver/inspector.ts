import { once } from 'node:events';
import { WebSocket } from 'ws';
import { z } from 'zod';

const openMs = 10_000;
const answerMs = 30_000;
const pageTitle = 'Musetric';
const pageObject = 'globalThis.musetricMeasure';

const targetListSchema = z.array(
  z.object({
    type: z.string(),
    title: z.string(),
    webSocketDebuggerUrl: z.string().optional(),
  }),
);

const messageSchema = z.object({
  id: z.number().optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});

const parseMessage = (data: string) => {
  try {
    return messageSchema.parse(JSON.parse(data));
  } catch {
    return undefined;
  }
};

const foundSchema = z.object({
  result: z.object({ objectId: z.string().optional() }),
});

type InspectorListener = {
  receive: (method: string, params: unknown) => void;
  lose: (reason: string) => void;
};

export type Inspector = {
  send: (method: string, params: object) => Promise<unknown>;
  listen: (listener: InspectorListener) => void;
  close: () => void;
};

const openInspector = async (url: string): Promise<Inspector> => {
  const socket = new WebSocket(url);
  await once(socket, 'open', { signal: AbortSignal.timeout(openMs) });
  const pending = new Map<number, PromiseWithResolvers<unknown>>();
  let listener: InspectorListener | undefined = undefined;
  let lastId = 0;
  let reason = 'The debugging connection of the page closed';
  socket.on('message', (data) => {
    const message = parseMessage(String(data));
    if (!message) {
      reason = 'The debugging connection sent an invalid message';
      socket.close();
      return;
    }
    if (message.id === undefined) {
      try {
        if (message.method !== undefined) {
          listener?.receive(message.method, message.params);
        }
      } catch {
        reason = 'The debugging connection sent an invalid message';
        socket.close();
      }
      return;
    }
    const waiting = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) {
      waiting?.reject(new Error(message.error.message));
      return;
    }
    waiting?.resolve(message.result);
  });
  socket.on('error', (error) => {
    reason = `The debugging connection of the page broke: ${error.message}`;
  });
  socket.on('close', () => {
    for (const waiting of pending.values()) {
      waiting.reject(new Error(reason));
    }
    pending.clear();
    listener?.lose(reason);
  });
  return {
    send: async (method, params) => {
      lastId += 1;
      const id = lastId;
      const answered = Promise.withResolvers<unknown>();
      const timer = setTimeout(() => {
        pending.delete(id);
        answered.reject(
          new Error(`The page did not answer ${method} within ${answerMs} ms`),
        );
      }, answerMs);
      pending.set(id, answered);
      socket.send(JSON.stringify({ id, method, params }));
      return answered.promise.finally(() => {
        clearTimeout(timer);
      });
    },
    listen: (next) => {
      listener = next;
    },
    close: () => {
      listener = undefined;
      socket.close();
    },
  };
};

export type InspectedPage = {
  inspector: Inspector;
  objectId: string;
};

const inspectPage = async (url: string): Promise<InspectedPage | undefined> => {
  const inspector = await openInspector(url);
  const found = await inspector
    .send('Runtime.evaluate', { expression: pageObject })
    .catch((error: unknown) => {
      inspector.close();
      throw error;
    });
  const { objectId } = foundSchema.parse(found).result;
  if (objectId === undefined) {
    inspector.close();
    return undefined;
  }
  return { inspector, objectId };
};

export const findInspectedPage = async (
  port: number,
): Promise<InspectedPage> => {
  const response = await fetch(`http://127.0.0.1:${port}/json`);
  const targets = targetListSchema.parse(await response.json());
  const pages: InspectedPage[] = [];
  for (const { type, title, webSocketDebuggerUrl } of targets) {
    if (
      type === 'page' &&
      title === pageTitle &&
      webSocketDebuggerUrl !== undefined
    ) {
      const page = await inspectPage(webSocketDebuggerUrl);
      if (page) {
        pages.push(page);
      }
    }
  }
  if (pages.length !== 1) {
    for (const page of pages) {
      page.inspector.close();
    }
    throw new Error(
      pages.length === 0
        ? 'No open page of Musetric carries the measurements: build it with frontendMeasure=true'
        : `${pages.length} open pages of Musetric carry the measurements: leave one`,
    );
  }
  return pages[0];
};
