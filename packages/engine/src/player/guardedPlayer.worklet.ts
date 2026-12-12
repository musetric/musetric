import { initSync, playerOutput } from '@musetric/dsp/stretch';
import { type PortDispatch } from '@musetric/utils/cross/messagePort';
import { type EngineFault } from '../protocol.cross.js';
import { createOutputBreak } from './outputBreak.worklet.js';
import {
  playerChannel,
  playerDataChannel,
  type PlayerInboundMethods,
} from './protocol.cross.js';
import { createPlayerRuntime, type PlayerRuntime } from './runtime.worklet.js';
import { createUnderrunCount } from './underrunCount.worklet.js';

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

export type CreateGuardedPlayerOptions = {
  port: MessagePort;
  sampleRate: number;
  getCurrentFrame: () => number;
  measure: boolean;
};

export type GuardedPlayer = {
  process: (inputs: Float32Array[][], output: Float32Array[]) => void;
  injectFault?: (fault: EngineFault) => void;
};

export const createGuardedPlayer = (
  options: CreateGuardedPlayerOptions,
): GuardedPlayer => {
  let runtime: PlayerRuntime | undefined = undefined;
  let failed = false;
  let fault: EngineFault | undefined = undefined;
  let takeFramesSent = 0;
  let sendFailed: PlayerInboundMethods['failed'] | undefined = undefined;
  let sendMeasured: (() => void) | undefined = undefined;
  const underruns = options.measure
    ? createUnderrunCount(options.sampleRate)
    : undefined;
  const injectFault = options.measure
    ? (next: EngineFault) => {
        fault = next;
      }
    : undefined;

  const fail = (error: unknown) => {
    failed = true;
    runtime = undefined;
    sendMeasured?.();
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the player fails and goes silent
    sendFailed?.({ reason: describeError(error) });
  };

  const dispatch: PortDispatch = (handler, payload) => {
    if (failed) {
      return;
    }
    try {
      handler(payload);
    } catch (error) {
      fail(error);
    }
  };

  const port = playerChannel.inboundSync(options.port, dispatch);
  sendFailed = port.methods.failed;
  if (underruns) {
    sendMeasured = () => {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- the measure build answers a measure command or tells its counts at a failure, once
      port.methods.measured({ underruns: underruns.read(), takeFramesSent });
    };
  }
  port.bindBoot((message) => {
    const { stretchModule, outputBreakMs } = message;
    if (!stretchModule) {
      throw new Error('The worklet boots with the module of the stretch');
    }
    runtime = createPlayerRuntime({
      port,
      dataPort: playerDataChannel.inboundSync(message.dataPort, dispatch),
      playheadPorts: message.playheadPorts,
      sampleRate: options.sampleRate,
      stretch: initSync({ module: stretchModule }),
      getCurrentFrame: options.getCurrentFrame,
      observeOutputBreak:
        outputBreakMs === undefined
          ? undefined
          : createOutputBreak(options.sampleRate, outputBreakMs),
      measure:
        injectFault &&
        ((command) => {
          if (command.fault) {
            injectFault(command.fault);
          }
          sendMeasured?.();
        }),
      countTakeFrames: options.measure
        ? (frameCount) => {
            takeFramesSent += frameCount;
          }
        : undefined,
    });
    port.methods.booted();
  });

  return {
    process: (inputs, output) => {
      underruns?.observe(output[0].length);
      if (fault === 'uncaught') {
        fault = undefined;
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- a fault the measure build injects, once
        throw new Error('A fault injected out of the player');
      }
      if (runtime) {
        try {
          if (fault === 'caught') {
            fault = undefined;
            // eslint-disable-next-line musetric/no-audio-thread-allocations -- a fault the measure build injects, once
            throw new Error('A fault injected into the player');
          }
          if (fault === 'trap') {
            fault = undefined;
            playerOutput(-1);
          }
          runtime.process(inputs, output);
          return;
        } catch (error) {
          fail(error);
        }
      }
      for (let channel = 0; channel < output.length; channel += 1) {
        output[channel].fill(0);
      }
    },
    injectFault,
  };
};
