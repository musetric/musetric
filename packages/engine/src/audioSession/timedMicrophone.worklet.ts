/* eslint-disable musetric/no-classes, musetric/no-this-expression */
import { fillMonoOutput } from './monoOutput.worklet.js';
import {
  timedChunksChannel,
  timedMicrophoneChannel,
  timedMicrophoneProcessorName,
} from './protocol.cross.js';
import { loadCapture } from './sampleRing.cross.js';
import { createTimedMicrophoneRuntime } from './timedMicrophoneRuntime.worklet.js';

export class TimedMicrophoneProcessor
  extends AudioWorkletProcessor
  implements AudioWorkletProcessorImpl
{
  constructor() {
    super();
    const port = timedMicrophoneChannel.inbound(this.port);
    port.bindBoot((message) => {
      const runtime = createTimedMicrophoneRuntime(
        loadCapture(message.captureModule),
        sampleRate,
        () => {
          port.methods.ready();
        },
      );
      timedChunksChannel.inbound(message.chunks).bindHandlers({
        push: runtime.push,
      });
      this.handleProcess = (channel) => {
        runtime.process(channel, currentFrame);
      };
    });
  }

  handleProcess = (channel: Float32Array) => {
    channel.fill(0);
  };

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    fillMonoOutput(outputs, this.handleProcess);
    return true;
  }
}

registerProcessor(timedMicrophoneProcessorName, TimedMicrophoneProcessor);
