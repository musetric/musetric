import { createMessageChannel } from '@musetric/utils/cross/messageChannel';
import { type Place, type PlacesInput } from './places.es.js';

export type PlacesOutboundMethods = {
  find: (message: PlacesInput) => void;
};

export type PlacesInboundMethods = {
  found: (message: { places: Place[] }) => void;
};

export const placesChannel = createMessageChannel<
  PlacesInboundMethods,
  PlacesOutboundMethods
>({
  inbound: { keys: ['found'] },
  outbound: { keys: ['find'] },
});
