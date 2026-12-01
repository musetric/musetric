/* eslint-disable musetric/no-classes, musetric/no-this-expression */
import {
  createGuardedPlayer,
  type GuardedPlayer,
} from './guardedPlayer.worklet.js';
import { playerProcessorName } from './protocol.cross.js';

const measure = import.meta.env.frontendMeasure === 'true';

export class PlayerProcessor
  extends AudioWorkletProcessor
  implements AudioWorkletProcessorImpl
{
  readonly player: GuardedPlayer;

  constructor() {
    super();
    this.player = createGuardedPlayer({
      port: this.port,
      sampleRate,
      getCurrentFrame: () => currentFrame,
      measure,
    });
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    this.player.process(inputs, outputs[0]);
    return true;
  }
}

registerProcessor(playerProcessorName, PlayerProcessor);
