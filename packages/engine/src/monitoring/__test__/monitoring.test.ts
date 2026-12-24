import { describe, expect, it, vi } from 'vitest';
import {
  canHearVoice,
  canTryVoice,
  type MonitoringRefusal,
} from '../../state.js';
import { heard, openStand, speaker } from './stand.js';

const outputKinds = [
  'speaker',
  'wired',
  'bluetooth',
  'usb',
  'hdmi',
  'usbHeadset',
  'other',
] as const;

describe('the voice in the headphones', () => {
  it('waits on the speaker, then follows the voice heard and lost', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, { kind: 'muted', refusal: speaker });
    await opened;
    expect(stand.store.get().monitoring).toEqual({
      status: 'muted',
      refusal: speaker,
    });
    stand.tell({ type: 'monitoring', opening: 1, delayMs: 15.1 });
    expect(stand.store.get().monitoring).toEqual({
      status: 'heard',
      delayMs: 15.1,
    });
    stand.tell({ type: 'monitoringLost', opening: 1, reason: 'it broke' });
    expect(stand.store.get().monitoring).toEqual({ status: 'lost' });
    stand.monitoring.close();
    expect(stand.calls.at(-1)).toBe('close');
  });

  it('keeps a change told before the answer of its opening', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 1');
    });
    stand.tell({ type: 'monitoring', opening: 1, muted: speaker });
    await stand.answer(0, heard);
    await opened;
    expect(stand.store.get().monitoring).toEqual({
      status: 'muted',
      refusal: speaker,
    });
  });

  it('asks nothing of the engine after a close during the opening', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    stand.monitoring.close();
    await opened;
    expect(stand.calls).toEqual(['close']);
    expect(stand.store.get().monitoring).toEqual({ status: 'off' });
  });

  it('forgets an answer and a loss of an earlier opening', async () => {
    const stand = openStand();
    const first = stand.monitoring.open();
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 1');
    });
    stand.monitoring.close();
    const second = stand.monitoring.open();
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 3');
    });
    stand.tell({ type: 'monitoringLost', opening: 1, reason: 'closed' });
    await stand.answer(1, heard);
    await second;
    await stand.answer(0, heard);
    await first;
    expect(stand.store.get().monitoring).toEqual({
      status: 'heard',
      delayMs: 14.2,
    });
  });

  it('opens the voice again in an engine opened again', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.reopenEngine();
    await stand.answer(1, { ...heard, delayMs: 16 });
    await vi.waitFor(() => {
      expect(stand.store.get().monitoring).toEqual({
        status: 'heard',
        delayMs: 16,
      });
    });
    expect(stand.calls.filter((call) => call.startsWith('open'))).toEqual([
      'open default 1',
      'open default 2',
    ]);
  });

  it('opens another microphone only after the take', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.store.update((state) => {
      state.transport.recording = true;
    });
    stand.store.update((state) => {
      state.microphoneDeviceId = '9';
    });
    expect(stand.calls).not.toContain('close');
    stand.store.update((state) => {
      state.transport.recording = false;
    });
    await vi.waitFor(() => {
      expect(stand.calls.at(-1)).toBe('open 9 3');
    });
  });

  it('knows without a microphone where the voice cannot be heard', () => {
    const stand = openStand();
    const seen = outputKinds.map((outputKind) => {
      stand.plug({ outputKind });
      expect(canTryVoice(stand.store.get())).toBe(
        canHearVoice(stand.store.get()),
      );
      return [outputKind, canHearVoice(stand.store.get())];
    });
    expect(seen).toEqual([
      ['speaker', false],
      ['wired', true],
      ['bluetooth', false],
      ['usb', true],
      ['hdmi', false],
      ['usbHeadset', true],
      ['other', false],
    ]);
    expect(stand.calls).toEqual([]);
  });

  it('leaves a voice that plays to the engine when the output changes', async () => {
    const stand = openStand();
    stand.plug({ outputKind: 'wired' });
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.plug({ outputKind: 'speaker' });
    expect(stand.store.get().monitoring.status).toBe('heard');
    stand.tell({ type: 'monitoring', opening: 1, muted: speaker });
    stand.plug({ outputKind: 'wired' });
    stand.tell({ type: 'monitoring', opening: 1, delayMs: 14.2 });
    expect(stand.store.get().monitoring.status).toBe('heard');
    expect(stand.calls).not.toContain('close');
  });

  const late = { kind: 'late', delayMs: 71, mostMs: 60 } as const;

  it.each<[string, (stand: ReturnType<typeof openStand>) => void]>([
    [
      'another output',
      (stand) => {
        stand.plug({ outputKind: 'wired', outputId: 'other headphones' });
      },
    ],
    [
      'another microphone',
      (stand) => {
        stand.plug({ outputKind: 'wired', inputId: 'other microphone' });
      },
    ],
    [
      'a calibration',
      (stand) => {
        stand.store.update((state) => {
          state.outputCorrectionFrameCount = 120;
        });
      },
    ],
  ])('keeps a refusal of a late voice until %s', async (_, change) => {
    const stand = openStand();
    stand.plug({ outputKind: 'wired' });
    const opened = stand.monitoring.open();
    await stand.answer(0, { kind: 'refused', refusal: late });
    await opened;
    stand.plug({ outputKind: 'wired' });
    expect(canHearVoice(stand.store.get())).toBe(false);
    change(stand);
    expect(canHearVoice(stand.store.get())).toBe(true);
  });

  it.each<MonitoringRefusal>([
    late,
    { kind: 'untimed' },
    { kind: 'unknownOutput' },
  ])('lets a voice refused as $kind be tried again', async (refusal) => {
    const stand = openStand();
    stand.plug({ outputKind: 'wired' });
    const refused = stand.monitoring.open();
    await stand.answer(0, { kind: 'refused', refusal });
    await refused;
    expect(canTryVoice(stand.store.get())).toBe(true);
    const opened = stand.monitoring.open();
    await stand.answer(1, heard);
    await opened;
    expect(stand.store.get().monitoring.status).toBe('heard');
    expect(canHearVoice(stand.store.get())).toBe(true);
  });

  it('opens the voice silent during a calibration', async () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.voiceLevel.gainDb = -9;
    });
    stand.monitoring.setPercent(80);
    stand.store.update((state) => {
      state.calibrating = true;
    });
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.monitoring.setPercent(60);
    stand.store.update((state) => {
      state.calibrating = false;
    });
    expect(stand.calls.filter((call) => call.startsWith('level'))).toEqual([
      'level 0',
      'level 0.6',
    ]);
  });

  it('plays the voice at the level of its take, raised by 9 dB and the mix', async () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.voiceLevel.gainDb = 5;
    });
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.monitoring.setPercent(150);
    stand.monitoring.setPercent(50);
    stand.store.update((state) => {
      state.voiceLevel.gainDb = 11;
    });
    stand.monitoring.setPercent(0);
    const levels = stand.calls
      .filter((call) => call.startsWith('level'))
      .map((call) => Number(call.slice('level '.length)));
    expect(levels).toEqual([
      expect.closeTo(5.012, 3),
      expect.closeTo(7.518, 3),
      expect.closeTo(2.506, 3),
      expect.closeTo(5, 6),
      0,
    ]);
    expect(stand.storage.get('musetric.monitoring.voicePercent')).toBe('0');
  });
});
