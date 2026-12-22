import { EventEmitter, once } from 'node:events';
import {
  type MeasureCall,
  openedSchema,
  type PageMessage,
  pageMessageSchema,
} from '../calls.js';
import { hashMeasureSources } from '../measureBuild.vite.js';
import { type MeasureInput } from '../measureInput.js';
import { deviceLinks, type MeasureDevice } from './device.js';
import { createPageInput } from './input.js';
import { type LinkEnds } from './link.js';

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const parsePageMessage = (text: string) => {
  try {
    return pageMessageSchema.safeParse(JSON.parse(text));
  } catch {
    return undefined;
  }
};

type Waiting = PromiseWithResolvers<string> & { parts: string[] };

const createCalls = () => {
  const waiting = new Map<number, Waiting>();
  let broken: Error | undefined = undefined;
  let lastId = 0;
  const settle = (id: number) => {
    const call = waiting.get(id);
    waiting.delete(id);
    return call;
  };
  return {
    answer: (message: Extract<PageMessage, { kind: 'answer' }>) => {
      const { id, text, last } = message;
      waiting.get(id)?.parts.push(text);
      if (last) {
        const call = settle(id);
        call?.resolve(call.parts.join(''));
      }
    },
    reject: (id: number, reason: string) => {
      settle(id)?.reject(new Error(reason));
    },
    fail: (reason: string) => {
      broken ??= new Error(reason);
      for (const call of waiting.values()) {
        call.reject(broken);
      }
      waiting.clear();
    },
    start: () => {
      const call: Waiting = { ...Promise.withResolvers<string>(), parts: [] };
      if (broken) {
        throw broken;
      }
      lastId += 1;
      waiting.set(lastId, call);
      return { id: lastId, answered: call.promise };
    },
  };
};

type PageEvents = {
  started: [];
  input: [id: number, input: MeasureInput];
};

const linkPage = async (device: MeasureDevice) => {
  const calls = createCalls();
  const events = new EventEmitter<PageEvents>();
  const ends: LinkEnds = {
    deliver: (text) => {
      const parsed = parsePageMessage(text);
      if (!parsed) {
        calls.fail('The page sent an invalid message');
        return;
      }
      if (!parsed.success) {
        calls.fail('The page sent a message this command does not know');
        return;
      }
      const message = parsed.data;
      if (message.kind === 'answer') {
        calls.answer(message);
      }
      if (message.kind === 'failed') {
        calls.reject(message.id, message.reason);
      }
      if (message.kind === 'started') {
        events.emit('started');
      }
      if (message.kind === 'input') {
        events.emit('input', message.id, message.input);
      }
    },
    fail: calls.fail,
  };
  const link = await deviceLinks[device.kind](device, ends);
  const callText = async (call: MeasureCall) => {
    const { id, answered } = calls.start();
    void link.send(JSON.stringify({ id, call })).catch((error: unknown) => {
      calls.reject(id, describe(error));
    });
    return answered;
  };
  const input = createPageInput({ link, callText }, device.kind);
  events.on('input', (id, played) => {
    void input(played)
      .then(async () => callText({ name: 'inputDone', id }))
      .catch((error: unknown) => {
        calls.fail(describe(error));
      });
  });
  return {
    callText,
    input,
    started: async () => once(events, 'started'),
    close: link.close,
  };
};

type LinkedPage = Awaited<ReturnType<typeof linkPage>>;

const openLinkedPage = async (page: LinkedPage, device: MeasureDevice) => {
  const opened = openedSchema.parse(
    JSON.parse(await page.callText({ name: 'open' })),
  );
  const sources = hashMeasureSources();
  if (opened.sources !== sources) {
    throw new Error(
      `The page was built from other sources of @musetric/measure, ${opened.sources}, than this command, ${sources}: build Musetric again, or start its dev server again`,
    );
  }
  if (device.projectId !== undefined) {
    await page.callText({ name: 'openProject', projectId: device.projectId });
    return device.projectId;
  }
  if (opened.projectId === undefined) {
    throw new Error(
      `Open a project in Musetric on the ${device.kind} first, or name it with --project`,
    );
  }
  return opened.projectId;
};

export type MeasurePage = {
  projectId: number;
  callText: (call: MeasureCall) => Promise<string>;
  started: () => Promise<unknown>;
  input: (input: MeasureInput) => Promise<void>;
  reload: () => Promise<void>;
  close: () => void;
};

export const openMeasurePage = async (
  device: MeasureDevice,
): Promise<MeasurePage> => {
  const page = await linkPage(device);
  const projectId = await openLinkedPage(page, device).catch(
    (error: unknown) => {
      page.close();
      throw error;
    },
  );
  return {
    ...page,
    projectId,
    reload: async () => {
      await page.callText({ name: 'reload' });
    },
  };
};
