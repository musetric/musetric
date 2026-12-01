/* eslint-disable musetric/no-classes, musetric/no-this-expression */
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
    port.bindHandlers({
      start: (message) => {
        this.runtime ??= createMicrophoneCalibrationRuntime({
          port,
          capture: loadCapture(message.captureModule),
          sampleRate,
        });
        this.runtime.handleStart(message, currentTime);
      },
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
