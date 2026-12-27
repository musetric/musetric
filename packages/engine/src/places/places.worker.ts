import { judgeVoice } from './judgeVoice.cross.js';
import { placesChannel } from './protocol.cross.js';

const port = placesChannel.inbound(self);

port.bindHandlers({
  judge: (message) => {
    port.methods.judged(judgeVoice(message));
  },
});
