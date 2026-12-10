import { stemTypes } from '@musetric/audio/es';
import { waveformChannel } from './protocol.cross.js';
import { createWaveformRuntime } from './runtime.worker.js';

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
