import { stemTypes } from '@musetric/audio/es';
import { startFaultLog } from '../common/faultLog.cross.js';
import { waveformChannel } from './protocol.cross.js';
import { createWaveformRuntime } from './runtime.worker.js';

startFaultLog('waves', self);
const port = waveformChannel.inbound(self);

const reportError = () => {
  for (const stemType of stemTypes) {
    port.methods.setStemState({
      stemType,
      status: 'error',
    });
  }
  port.methods.setRecordingState({
    status: 'error',
  });
};
self.addEventListener('error', reportError);
self.addEventListener('unhandledrejection', reportError);
self.addEventListener('messageerror', reportError);

port.bindBoot((message) => {
  createWaveformRuntime({
    port,
    keepAwake: message.keepAwake,
  });
  port.methods.booted();
});
