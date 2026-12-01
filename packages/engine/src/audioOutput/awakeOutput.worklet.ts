/* eslint-disable musetric/no-classes */
import { awakeOutputProcessorName } from './awakeOutput.cross.js';

export class AwakeOutputProcessor
  extends AudioWorkletProcessor
  implements AudioWorkletProcessorImpl
{
  process(): boolean {
    return true;
  }
}

registerProcessor(awakeOutputProcessorName, AwakeOutputProcessor);
