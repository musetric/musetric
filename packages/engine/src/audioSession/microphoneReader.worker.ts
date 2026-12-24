import { microphoneReaderChannel } from './microphoneReader.cross.js';
import {
  createMicrophoneReading,
  type MicrophoneReading,
} from './microphoneReading.worker.js';

const serveMicrophone = (): void => {
  const port = microphoneReaderChannel.inbound(self);
  let reading: MicrophoneReading | undefined = undefined;

  port.bindHandlers({
    open: (message) => {
      reading = createMicrophoneReading(port, message);
    },
    tellPageTime: (answer) => {
      reading?.tellPageTime(answer);
    },
    setClock: (clock) => {
      reading?.setClock(clock);
    },
    close: async () => {
      await reading?.close();
      self.close();
    },
  });
};

serveMicrophone();
