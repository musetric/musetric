import { z } from 'zod';
import { findInspectedPage } from './inspector.js';
import { type LinkEnds, type PageLink } from './link.js';

const bindingName = 'musetricMeasureSend';
const receiveFunction = 'function (text) { this.receive(text); }';

const boundSchema = z.object({ name: z.string(), payload: z.string() });

const calledSchema = z.object({
  exceptionDetails: z
    .object({
      text: z.string(),
      exception: z.object({ description: z.string().optional() }).optional(),
    })
    .optional(),
});

export const linkChromiumPage = async (
  port: number,
  ends: LinkEnds,
): Promise<PageLink> => {
  const { inspector, objectId } = await findInspectedPage(port);
  inspector.listen({
    receive: (method, params) => {
      if (method === 'Runtime.executionContextsCleared') {
        ends.fail('The page was loaded anew during the run');
      }
      if (method === 'Runtime.bindingCalled') {
        const { name, payload } = boundSchema.parse(params);
        if (name === bindingName) {
          ends.deliver(payload);
        }
      }
    },
    lose: ends.fail,
  });
  await inspector.send('Runtime.enable', {});
  await inspector.send('Runtime.addBinding', { name: bindingName });
  return {
    send: async (text) => {
      const { exceptionDetails } = calledSchema.parse(
        await inspector.send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: receiveFunction,
          arguments: [{ value: text }],
          userGesture: true,
        }),
      );
      if (exceptionDetails) {
        throw new Error(
          exceptionDetails.exception?.description ?? exceptionDetails.text,
        );
      }
    },
    sendInput: inspector.send,
    close: inspector.close,
  };
};
