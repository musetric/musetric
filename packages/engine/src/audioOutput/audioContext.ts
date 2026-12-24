import { defaultSampleRate } from '@musetric/utils';

const androidOutputBufferSeconds = 0.02;

export const createAudioContext = (): AudioContext =>
  new AudioContext({
    sampleRate: defaultSampleRate,
    latencyHint: navigator.userAgent.includes('Android')
      ? androidOutputBufferSeconds
      : 'interactive',
  });
