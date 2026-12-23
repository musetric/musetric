const kept = 'yes';

export type KeptAnswer = {
  load: () => boolean;
  save: () => void;
};

const createKeptAnswer = (storageKey: string): KeptAnswer => ({
  load: () => {
    try {
      return localStorage.getItem(storageKey) === kept;
    } catch (error) {
      console.error(`Failed to load ${storageKey}`, error);
      return false;
    }
  },
  save: () => {
    try {
      localStorage.setItem(storageKey, kept);
    } catch (error) {
      console.error(`Failed to keep ${storageKey}`, error);
    }
  },
});

export const headphonesAreOn = createKeptAnswer(
  'musetric.monitoring.headphones',
);

export const ownVoiceIsKnown = createKeptAnswer('musetric.monitoring.known');
