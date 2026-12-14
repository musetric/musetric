/* eslint-disable musetric/no-classes, musetric/no-this-expression */
import { awakeOutputProcessorName } from './awakeOutput.cross.js';

export class AwakeOutputProcessor
  extends AudioWorkletProcessor
  implements AudioWorkletProcessorImpl
{
  constructor() {
    super();
    this.port.onmessage = () => undefined;
  }

  process(): boolean {
    return true;
  }
}

registerProcessor(awakeOutputProcessorName, AwakeOutputProcessor);
