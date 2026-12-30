import { assertDefined } from '@musetric/utils';
import { type RouteChange } from '../route/table.js';
import { createAwakeOutput } from './awakeOutput.js';
import { type OutputSwitch } from './outputSwitch.js';

const measure = import.meta.env.frontendMeasure === 'true';

const createMeasureGain = (context: AudioContext, value: number) => {
  const node = context.createGain();
  node.gain.value = value;
  node.connect(context.destination);
  return node;
};

type SetSinkId = (sinkId: string) => Promise<void>;

type AudioContextWithSetSinkId = AudioContext & {
  setSinkId?: SetSinkId;
};

const getAudioContextSetSinkId = (
  context: AudioContext,
): SetSinkId | undefined => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const contextWithSetSinkId = context as AudioContextWithSetSinkId;
  if (contextWithSetSinkId.setSinkId) {
    return contextWithSetSinkId.setSinkId.bind(contextWithSetSinkId);
  }

  return undefined;
};

export type EngineMeasureGain = {
  setDb: (gainDb: number) => void;
  readDb: () => number;
};

export type EngineAudioOutput = {
  getOutputNode: () => AudioNode;
  measureGain?: EngineMeasureGain;
  supportsDeviceSelection: boolean;
  listenRoute?: (listener: (change: RouteChange) => void) => () => void;
  getDeviceId: () => string | undefined;
  setDeviceId: (deviceId: string | undefined) => Promise<void>;
  play: () => Promise<void>;
  attach: (context: AudioContext) => Promise<void>;
};

export const createEngineAudioOutput = (
  initialContext: AudioContext,
  outputSwitch: OutputSwitch,
): EngineAudioOutput => {
  let context = initialContext;
  let deviceId: string | undefined = undefined;
  let measureGain = measure ? createMeasureGain(context, 1) : undefined;
  const awakeOutput = createAwakeOutput(context);
  const readMeasureGain = () =>
    assertDefined(measureGain, 'The output has no gain to measure');

  const applyDeviceId = async (nextDeviceId: string | undefined) => {
    const setSinkId = getAudioContextSetSinkId(context);
    if (!setSinkId) {
      return;
    }
    await outputSwitch.run(context, async () => setSinkId(nextDeviceId ?? ''));
    deviceId = nextDeviceId;
  };

  return {
    getOutputNode: () => measureGain ?? context.destination,
    measureGain: measure
      ? {
          setDb: (gainDb) => {
            readMeasureGain().gain.value = 10 ** (gainDb / 20);
          },
          readDb: () => 20 * Math.log10(readMeasureGain().gain.value),
        }
      : undefined,
    supportsDeviceSelection: getAudioContextSetSinkId(context) !== undefined,
    getDeviceId: () => deviceId,
    setDeviceId: applyDeviceId,
    play: async () => Promise.resolve(),
    attach: async (next) => {
      context = next;
      measureGain &&= createMeasureGain(next, measureGain.gain.value);
      awakeOutput.attach(next);
      if (deviceId !== undefined) {
        await applyDeviceId(deviceId);
      }
    },
  };
};
