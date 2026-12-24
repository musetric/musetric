import { type AudioInputSourceKind } from '@musetric/audio/recording';
import { type MonitoringState } from '@musetric/engine';
import { describe, expect, it } from 'vitest';
import { getOwnVoiceAdvice, isAboutMicrophone } from '../ownVoiceAdvice.js';

const off: MonitoringState = { status: 'off' };

const speaker: MonitoringState = {
  status: 'refused',
  refusal: { kind: 'output', output: 'speaker' },
};

const advise = (
  monitoring: MonitoringState,
  sourceKind: AudioInputSourceKind,
) =>
  getOwnVoiceAdvice({
    audioDevices: [
      {
        deviceId: 'in',
        groupId: '',
        kind: 'audioinput',
        label: '',
        sourceKind,
      },
    ],
    microphoneAccess: { status: 'allowed' },
    monitoring,
  });

describe('what the audio settings say of hearing oneself', () => {
  it.each([
    ['only the output is slow', speaker, 'builtIn', 'wired'],
    ['both are slow', speaker, 'bluetooth', 'wiredAndOwn'],
    ['only the microphone is slow', off, 'bluetooth', 'own'],
    ['neither is slow', off, 'wiredHeadset', 'ready'],
  ] as const)(
    'names what to connect where %s',
    (_, monitoring, source, kind) => {
      const advice = advise(monitoring, source);
      expect(advice.kind).toBe(kind);
      expect(isAboutMicrophone(advice)).toBe(source === 'bluetooth');
    },
  );

  it.each(['needsApp', 'notOnComputer'] as const)(
    'names the phone apps where the voice is unavailable: %s',
    (reason) => {
      const advice = advise({ status: 'unavailable', reason }, 'bluetooth');
      expect(advice.kind).toBe('app');
      expect(isAboutMicrophone(advice)).toBe(false);
    },
  );

  it.each([
    [30, 'ready'],
    [31, 'littleLate'],
  ])('tells the delay only past 30 ms: %s ms', (delayMs, kind) => {
    expect(advise({ status: 'heard', delayMs }, 'builtIn').kind).toBe(kind);
  });

  it.each([
    ['muted', 'wired'],
    ['refused', 'unknownOutput'],
  ] as const)(
    'calls an unnamed output unknown only once it is refused: %s',
    (status, kind) => {
      const refusal = { kind: 'unknownOutput' } as const;
      expect(advise({ status, refusal }, 'builtIn').kind).toBe(kind);
    },
  );
});
