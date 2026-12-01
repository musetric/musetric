import { awakeOutputProcessorName } from './awakeOutput.cross.js';
import awakeOutputWorkletUrl from './awakeOutput.worklet.ts?worker&url';

export type AwakeOutput = {
  attach: (context: AudioContext) => void;
};

export const createAwakeOutput = (
  initialContext: AudioContext,
): AwakeOutput => {
  let context = initialContext;
  let node: AudioWorkletNode | undefined = undefined;

  const followVisibility = () => {
    if (!node) {
      return;
    }
    if (document.visibilityState === 'visible') {
      node.disconnect();
    } else {
      node.connect(node.context.destination);
    }
  };

  const attach = (next: AudioContext) => {
    context = next;
    node = undefined;
    void next.audioWorklet.addModule(awakeOutputWorkletUrl).then(() => {
      if (context !== next) {
        return;
      }
      node = new AudioWorkletNode(next, awakeOutputProcessorName, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
      });
      followVisibility();
    });
  };

  document.addEventListener('visibilitychange', followVisibility);
  attach(initialContext);

  return { attach };
};
