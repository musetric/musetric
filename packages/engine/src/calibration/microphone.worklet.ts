/* eslint-disable musetric/no-classes, musetric/no-this-expression */
import { forgetHeardClicks } from '@musetric/dsp/capture';
import { loadCapture } from '../audioSession/sampleRing.cross.js';
import {
  createMicrophoneCalibrationRuntime,
  type MicrophoneCalibrationRuntime,
} from './microphoneRuntime.worklet.js';
import {
  microphoneCalibrationChannel,
  microphoneCalibrationProcessorName,
} from './protocol.cross.js';

export class MicrophoneCalibrationProcessor
  extends AudioWorkletProcessor
  implements AudioWorkletProcessorImpl
{
  runtime: MicrophoneCalibrationRuntime | undefined = undefined;

  constructor() {
    super();
    const port = microphoneCalibrationChannel.inbound(this.port);
    const guard = (act: () => void) => {
      try {
        act();
      } catch (error) {
        this.runtime = undefined;
        port.methods.failed({
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };
    port.bindBoot((message) => {
      guard(() => {
        this.runtime = createMicrophoneCalibrationRuntime({
          port,
          capture: loadCapture(message.captureModule),
          sampleRate,
        });
      });
      const run = (act: (runtime: MicrophoneCalibrationRuntime) => void) => {
        guard(() => {
          if (!this.runtime) {
            throw new Error('The calibration started without its boot');
          }
          act(this.runtime);
        });
      };
      port.bindHandlers({
        start: (started) => {
          run((runtime) => {
            runtime.handleStart(started, currentTime);
          });
        },
        startRound: (started) => {
          run((runtime) => {
            runtime.startRound(started);
          });
        },
        forgetHeard: () => {
          guard(forgetHeardClicks);
        },
        release: () => {
          guard(() => {
            this.runtime?.release();
            this.runtime = undefined;
          });
        },
      });
    });
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.runtime) {
      this.runtime.process(inputs, outputs, currentFrame);
    } else {
      for (let channel = 0; channel < outputs[0].length; channel += 1) {
        outputs[0][channel].fill(0);
      }
    }
    return true;
  }
}

registerProcessor(
  microphoneCalibrationProcessorName,
  MicrophoneCalibrationProcessor,
);
