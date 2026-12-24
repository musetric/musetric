import { rate } from './player.fixtures.js';

const noop = (): void => undefined;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

export type SeamOutputState = 'running' | 'suspended';

export type SeamContext = {
  context: AudioContext;
  turn: (state: SeamOutputState) => void;
};

export const createSeamContext = (
  readCurrentTime: () => number,
): SeamContext => {
  const events = new EventTarget();
  let state: SeamOutputState = 'running';
  return {
    context: fake<AudioContext>({
      sampleRate: rate,
      get currentTime() {
        return readCurrentTime();
      },
      get state() {
        return state;
      },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      audioWorklet: { addModule: async () => Promise.resolve() },
      createGain: () => ({
        connect: noop,
        disconnect: noop,
        gain: { value: 1, setValueAtTime: noop },
      }),
    }),
    turn: (next) => {
      state = next;
      events.dispatchEvent(new Event('statechange'));
    },
  };
};
