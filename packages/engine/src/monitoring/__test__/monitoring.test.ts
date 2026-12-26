import { describe, expect, it, vi } from 'vitest';
import { canHearVoice, type MonitoringRefusal } from '../voiceState.js';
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

const storageKey = 'musetric.monitoring.voicePercent';
const heardState = { status: 'heard', delayMs: heard.delayMs };
const late = { kind: 'late', delayMs: 71, mostMs: 60 } as const;

describe('the voice in the headphones', () => {
  it('waits on the speaker, then follows the voice heard and lost', async () => {
    const stand = openStand();
    const opened = stand.monitoring.setPercent(100);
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
    void stand.monitoring.setPercent(0);
    expect(stand.calls.at(-1)).toBe('close');
  });

  it('stands at 0 % after a loss, and the last volume comes back', async () => {
    const stand = openStand();
    const opened = stand.monitoring.setPercent(70);
    await stand.answer(0, heard);
    await opened;
    stand.tell({ type: 'monitoringLost', opening: 1, reason: 'it broke' });
    expect(stand.store.get()).toMatchObject({
      monitoring: { status: 'lost' },
      monitorPercent: 0,
    });
    const again = stand.monitoring.open();
    await stand.answer(1, heard);
    await again;
    expect(stand.store.get()).toMatchObject({
      monitoring: heardState,
      monitorPercent: 70,
    });
  });

  it('starts at 0 % and keeps the last volume for the icon', async () => {
    const stand = openStand('130');
    expect(stand.store.get().monitorPercent).toBe(0);
    void stand.monitoring.open();
    expect(stand.store.get().monitorPercent).toBe(130);
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 1');
    });
    stand.monitoring.close();
    expect(stand.store.get().monitorPercent).toBe(0);
    expect(stand.calls.at(-1)).toBe('close');
    expect(openStand().store.get().monitorPercent).toBe(0);
  });

  it('brings back the volume a drag down to 0 % began with', () => {
    const stand = openStand();
    void stand.monitoring.setPercent(80);
    stand.monitoring.rememberPercent();
    void stand.monitoring.setPercent(20);
    void stand.monitoring.setPercent(0);
    expect(stand.storage.get(storageKey)).toBe('80');
    void stand.monitoring.open();
    expect(stand.store.get().monitorPercent).toBe(80);
  });

  it('mutes its reverb and brings back the last one over 0 %, also in another start', () => {
    const { monitoring, store, calls, storage } = openStand();
    monitoring.setReverb({
      ...store.get().monitorReverb,
      kind: 'hall',
      percent: 70,
    });
    monitoring.rememberReverb();
    monitoring.setReverb({ ...store.get().monitorReverb, percent: 0 });
    monitoring.toggleReverb();
    monitoring.toggleReverb();
    expect(calls).toEqual([
      'reverb hall 70',
      'reverb hall 0',
      'reverb hall 70',
      'reverb hall 0',
    ]);
    const again = openStand(undefined, storage);
    expect(again.store.get().monitorReverb.percent).toBe(0);
    again.monitoring.toggleReverb();
    expect(again.calls).toEqual(['reverb hall 70']);
  });

  it('keeps a change told before the answer of its opening', async () => {
    const stand = openStand();
    const opened = stand.monitoring.setPercent(100);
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
    const opened = stand.monitoring.setPercent(100);
    void stand.monitoring.setPercent(0);
    await opened;
    expect(stand.calls).toEqual(['level 0', 'close']);
    expect(stand.store.get().monitoring).toEqual({ status: 'off' });
  });

  it('forgets an answer and a loss of an earlier opening', async () => {
    const stand = openStand();
    const first = stand.monitoring.setPercent(100);
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 1');
    });
    void stand.monitoring.setPercent(0);
    const second = stand.monitoring.setPercent(100);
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
    const opened = stand.monitoring.setPercent(100);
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

  it.each([
    ['plays on', heard],
    ['stays refused', { kind: 'refused', refusal: late }],
  ] as const)(
    'while its delay is set by hand %s, then opens once',
    async (_, answer) => {
      const stand = openStand();
      stand.plug({ outputKind: 'wired' });
      const opened = stand.monitoring.setPercent(100);
      await stand.answer(0, answer);
      await opened;
      const setByHand = (frameCount: number | undefined) => {
        stand.store.update((state) => {
          state.delayByHand = true;
        });
        stand.store.update((state) => {
          state.outputCorrectionFrameCount = frameCount;
        });
      };
      const rest = () => {
        stand.store.update((state) => {
          state.delayByHand = false;
        });
      };
      const { monitoring } = stand.store.get();
      setByHand(480);
      setByHand(960);
      expect(stand.store.get().monitoring).toEqual(monitoring);
      rest();
      await stand.answer(1, heard);
      await vi.waitFor(() => {
        expect(stand.store.get().monitoring).toEqual(heardState);
      });
      setByHand(480);
      setByHand(960);
      rest();
      expect(stand.store.get().monitoring).toEqual(heardState);
      expect(stand.corrections).toEqual([undefined, 960]);
    },
  );

  it('opens another microphone only after the take', async () => {
    const stand = openStand();
    const opened = stand.monitoring.setPercent(100);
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

  it('stays refused as too late after the project is closed', async () => {
    const stand = openStand();
    stand.plug({ outputKind: 'wired' });
    const opened = stand.monitoring.setPercent(100);
    await stand.answer(0, { kind: 'refused', refusal: late });
    await opened;
    stand.monitoring.close();
    expect(canHearVoice(stand.store.get())).toBe(false);
    expect(stand.store.get().monitorPercent).toBe(0);
  });

  it('leaves a voice that plays to the engine when the output changes', async () => {
    const stand = openStand();
    stand.plug({ outputKind: 'wired' });
    const opened = stand.monitoring.setPercent(100);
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
    const opened = stand.monitoring.setPercent(100);
    await stand.answer(0, { kind: 'refused', refusal: late });
    await opened;
    stand.plug({ outputKind: 'wired' });
    expect(canHearVoice(stand.store.get())).toBe(false);
    change(stand);
    expect(canHearVoice(stand.store.get())).toBe(true);
    await stand.answer(1, heard);
    await vi.waitFor(() => {
      expect(stand.store.get()).toMatchObject({
        monitoring: heardState,
        monitorPercent: 100,
      });
    });
  });

  it.each<MonitoringRefusal>([
    late,
    { kind: 'untimed' },
    { kind: 'unknownOutput' },
  ])('lets a voice refused as $kind be tried again', async (refusal) => {
    const stand = openStand();
    stand.plug({ outputKind: 'wired' });
    const refused = stand.monitoring.setPercent(70);
    await stand.answer(0, { kind: 'refused', refusal });
    await refused;
    expect(canHearVoice(stand.store.get())).toBe(false);
    const opened = stand.monitoring.open();
    await stand.answer(1, heard);
    await opened;
    expect(stand.store.get()).toMatchObject({
      monitoring: heardState,
      monitorPercent: 70,
    });
    expect(canHearVoice(stand.store.get())).toBe(true);
  });

  it('opens the voice silent during a calibration', async () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.voiceLevel.gainDb = -9;
    });
    stand.store.update((state) => {
      state.calibrating = true;
    });
    const opened = stand.monitoring.setPercent(100);
    await stand.answer(0, heard);
    await opened;
    void stand.monitoring.setPercent(60);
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
    const opened = stand.monitoring.setPercent(100);
    await stand.answer(0, heard);
    await opened;
    void stand.monitoring.setPercent(150);
    void stand.monitoring.setPercent(50);
    stand.store.update((state) => {
      state.voiceLevel.gainDb = 11;
    });
    void stand.monitoring.setPercent(0);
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
    expect(stand.storage.get(storageKey)).toBe('100');
  });
});
