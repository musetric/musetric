import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import { type HeardVoice } from './level.js';

export type VoiceListening = {
  sing: () => void;
  finish: () => Promise<HeardVoice>;
};

export type VoiceLevelAudio = {
  listen: (microphone: EngineMicrophone) => Promise<VoiceListening>;
};
