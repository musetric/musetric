import { createKeptAnswer } from '@musetric/engine';
import { create } from 'zustand';

const ownVoiceIsKnown = createKeptAnswer('musetric.monitoring.known');

type OwnVoiceKnown = {
  known: boolean;
  setKnown: () => void;
};

export const useOwnVoiceKnown = create<OwnVoiceKnown>()((set) => ({
  known: ownVoiceIsKnown.load(),
  setKnown: () => {
    ownVoiceIsKnown.save();
    set({ known: true });
  },
}));
