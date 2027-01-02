import { readEpochMs } from '../common/epochTime.cross.js';
import { startFaultLog } from '../common/faultLog.cross.js';
import { createPageTime } from '../common/pageTime.worker.js';
import { createPlayhead } from '../player/playhead.cross.js';
import { createPageFrames } from './pageFrames.worker.js';
import {
  spectrogramChannel,
  spectrogramDataChannel,
} from './protocol.cross.js';
import { createRenderHook } from './renderHook.worker.js';
import { createSpectrogramRuntime } from './runtime.worker.js';

startFaultLog('picture', self);
const profiling = import.meta.env.frontendSpectrogramProfiling === 'true';
const renderHook =
  import.meta.env.frontendMeasure === 'true' ? createRenderHook() : undefined;
if (renderHook) {
  // eslint-disable-next-line musetric/no-global-state -- the measure build gives the external driver one entry point
  Object.assign(globalThis, {
    musetricSpectrogram: { setRenderListener: renderHook.setListener },
  });
}
const port = spectrogramChannel.inbound(self);

const reportError = () => {
  port.methods.setState({
    status: 'error',
  });
};
self.addEventListener('error', reportError);
self.addEventListener('unhandledrejection', reportError);
self.addEventListener('messageerror', reportError);

const pageTime = createPageTime(readEpochMs, (askedAt) => {
  port.methods.askPageTime({ askedAt });
});

port.bindBoot(async (message) => {
  await createSpectrogramRuntime({
    port,
    dataPort: spectrogramDataChannel.inbound(message.dataPort),
    playhead: createPlayhead(message.sampleRate, { now: pageTime.now }),
    pageTime,
    sampleRate: message.sampleRate,
    profiling,
    keepAwake: message.keepAwake,
    pageVisible: message.visible,
    pageFrames: message.followPage ? createPageFrames() : undefined,
    onRendered: renderHook?.notify,
  });
  port.methods.booted();
  void pageTime.whenKnown();
});
