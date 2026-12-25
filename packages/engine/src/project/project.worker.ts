import { startFaultLog } from '../common/faultLog.cross.js';
import { spectrogramDataChannel } from '../spectrogram/protocol.cross.js';
import { engineProjectChannel } from './protocol.cross.js';
import { createProjectWorkerRuntime } from './runtime.worker.js';

startFaultLog('project', self);
const port = engineProjectChannel.inbound(self);

const reportError = () => {
  port.methods.setState({ status: 'error' });
};
self.addEventListener('error', reportError);
self.addEventListener('unhandledrejection', reportError);
self.addEventListener('messageerror', reportError);

port.bindBoot((message) => {
  try {
    createProjectWorkerRuntime({
      stretchModule: message.stretchModule,
      captureModule: message.captureModule,
      sampleRate: message.sampleRate,
      keepAwake: message.keepAwake,
      port,
      spectrogramPort: spectrogramDataChannel.outbound(message.spectrogramPort),
    });
  } catch (error) {
    port.methods.bootFailed({
      message: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  port.methods.booted();
});
