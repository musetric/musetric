import { type Engine } from '@musetric/engine';
import {
  type MeasureCall,
  measureCallSchema,
  measureRequestSchema,
  type PageMessage,
} from '../calls.js';
import { createDriverPort } from './driverPort.js';
import { createPageHooks } from './hooks.js';
import { createInputBridge } from './input.js';
import {
  createProcedures,
  type MeasureProcedures,
  runProcedure,
} from './procedures.js';
import { readProjectId } from './project.js';
import { openWorkerChannel } from './workerChannel.js';
import { createWorkerWatch } from './workerWatch.js';

const answerLength = 1_000_000;

declare const musetricEngine: Engine | undefined;

const servePage = () => {
  const port = createDriverPort();
  const post = (message: PageMessage) => {
    port.post(JSON.stringify(message));
  };
  const input = createInputBridge((id, played) => {
    post({ kind: 'input', id, input: played });
  });
  const workers = createWorkerWatch(openWorkerChannel());
  const running = new Map<number, string>();
  let procedures: MeasureProcedures | undefined = undefined;

  const open = () => {
    input.abandon();
    if (running.size > 0) {
      throw new Error(
        `The page still runs ${[...running.values()].join(', ')} of an earlier command: wait until it ends or load the page anew`,
      );
    }
    if (typeof musetricEngine === 'undefined') {
      throw new Error('The page has no engine to measure');
    }
    procedures ??= createProcedures(
      createPageHooks(musetricEngine, {
        workers,
        notifyStarted: () => {
          post({ kind: 'started' });
        },
      }),
      input,
    );
    const sources: string = import.meta.env.frontendMeasureSources;
    return { sources, projectId: readProjectId() };
  };

  const run = (call: MeasureCall): unknown => {
    if (call.name === 'open') {
      return open();
    }
    if (!procedures) {
      throw new Error(`The command called ${call.name} before open`);
    }
    return runProcedure(procedures, call.name, call);
  };

  port.listen((text) => {
    const request = measureRequestSchema.parse(JSON.parse(text));
    const { id } = request;
    const answer = (value: unknown) => {
      const answerText = value === undefined ? 'null' : JSON.stringify(value);
      for (let start = 0; start < answerText.length; start += answerLength) {
        const end = start + answerLength;
        post({
          kind: 'answer',
          id,
          text: answerText.slice(start, end),
          last: end >= answerText.length,
        });
      }
    };
    const fail = (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      post({ kind: 'failed', id, reason });
    };
    try {
      const call = measureCallSchema.parse(request.call);
      const value = run(call);
      if (!(value instanceof Promise)) {
        answer(value);
        return;
      }
      running.set(id, call.name);
      void value
        .finally(() => {
          running.delete(id);
        })
        .then(answer, fail);
    } catch (error) {
      fail(error);
    }
  });
};

servePage();
