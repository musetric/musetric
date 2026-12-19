/* eslint-disable musetric/no-classes, musetric/no-this-expression */
import {
  finishVoiceLevel,
  hearVoiceLevel,
  loseVoiceLevel,
  openVoiceLevel,
  singVoiceLevel,
} from '@musetric/dsp/capture';
import { loadCapture } from '../audioSession/sampleRing.cross.js';
import {
  voiceLevelChannel,
  voiceLevelProcessorName,
} from './protocol.cross.js';

export class VoiceLevelProcessor
  extends AudioWorkletProcessor
  implements AudioWorkletProcessorImpl
{
  handle: number | undefined = undefined;

  constructor() {
    super();
    const port = voiceLevelChannel.inbound(this.port);
    port.bindBoot((message) => {
      try {
        loadCapture(message.captureModule);
        this.handle = openVoiceLevel(sampleRate);
        port.methods.ready();
      } catch (error) {
        port.methods.failed({
          message: error instanceof Error ? error.message : String(error),
        });
      }
      port.bindHandlers({
        sing: () => {
          if (this.handle !== undefined) {
            singVoiceLevel(this.handle);
          }
        },
        finish: () => {
          if (this.handle === undefined) {
            port.methods.failed({
              message: 'The voice was not being measured',
            });
            return;
          }
          const words = Array.from(finishVoiceLevel(this.handle));
          this.handle = undefined;
          port.methods.heard({ words });
        },
      });
    });
  }

  process(
    inputs: (Float32Array[] | undefined)[],
    outputs: Float32Array[][],
  ): boolean {
    for (let channel = 0; channel < outputs[0].length; channel += 1) {
      outputs[0][channel].fill(0);
    }
    const heard = inputs[0]?.[0];
    if (this.handle !== undefined && heard) {
      hearVoiceLevel(this.handle, heard);
    } else if (this.handle !== undefined) {
      loseVoiceLevel(this.handle, outputs[0][0].length);
    }
    return true;
  }
}

registerProcessor(voiceLevelProcessorName, VoiceLevelProcessor);
