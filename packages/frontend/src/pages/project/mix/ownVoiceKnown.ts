import { create } from 'zustand';
import { ownVoiceIsKnown } from './keptAnswer.js';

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
