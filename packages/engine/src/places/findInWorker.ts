import { createControlledPromise } from '@musetric/utils';
import { type FoundPlace, type PlacesInput } from './places.es.js';
import placesWorkerUrl from './places.worker.ts?worker&url';
import { placesChannel } from './protocol.cross.js';

export const findInWorker = async (
  input: PlacesInput,
): Promise<FoundPlace[]> => {
  const worker = new Worker(placesWorkerUrl, { type: 'module' });
  const port = placesChannel.outbound(worker);
  const search = createControlledPromise<FoundPlace[]>();
  worker.onerror = () => {
    search.reject(new Error('The worker of the places failed'));
  };
  port.bindHandlers({
    found: (message) => {
      search.resolve(message.places);
    },
  });
  port.methods.find(input);
  try {
    return await search.promise;
  } finally {
    worker.terminate();
  }
};
