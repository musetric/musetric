import { createAwakeThread } from '../common/awakeThread.cross.js';
import { isWebKit } from '../common/webKit.js';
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

  const awakeThread = createAwakeThread(isWebKit(), () => {
    node?.port.postMessage(undefined);
  });

  const followState = () => {
    awakeThread.setActive(
      context.state !== 'running' && context.state !== 'closed',
    );
  };

  const attach = (next: AudioContext) => {
    context.removeEventListener('statechange', followState);
    context = next;
    context.addEventListener('statechange', followState);
    followState();
    node = undefined;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    void next.audioWorklet?.addModule(awakeOutputWorkletUrl).then(() => {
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
