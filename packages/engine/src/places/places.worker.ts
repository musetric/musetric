import { findPlaces } from './places.es.js';
import { placesChannel } from './protocol.cross.js';

const port = placesChannel.inbound(self);

port.bindHandlers({
  find: (message) => {
    port.methods.found({ places: findPlaces(message) });
  },
});
