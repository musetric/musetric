import { createControlledPromise } from '@musetric/utils';
import { type FoundVoice, type VoiceInput } from './judgeVoice.cross.js';
import placesWorkerUrl from './places.worker.ts?worker&url';
import { placesChannel } from './protocol.cross.js';

export const judgeInWorker = async (input: VoiceInput): Promise<FoundVoice> => {
  const worker = new Worker(placesWorkerUrl, { type: 'module' });
  const port = placesChannel.outbound(worker);
  const judgement = createControlledPromise<FoundVoice>();
  worker.onerror = () => {
    judgement.reject(new Error('The worker of the places failed'));
  };
  port.bindHandlers({
    judged: (message) => {
      judgement.resolve(message);
    },
  });
  port.methods.judge(input);
  try {
    return await judgement.promise;
  } finally {
    worker.terminate();
  }
};
