import { describe, expect, it, vi } from 'vitest';
import { canHearVoice } from '../voiceState.js';
import { heard, heardState, late, openStand, speaker } from './stand.js';

const outputKinds = [
  'speaker',
  'wired',
  'bluetooth',
  'usb',
  'hdmi',
  'usbHeadset',
  'other',
] as const;

describe('the voice in the headphones when its devices change', () => {
  it('knows without a microphone where the voice cannot be heard', async () => {
    const stand = openStand();
    const seen: [string, boolean][] = [];
    for (const outputKind of outputKinds) {
      await stand.plug({ outputKind });
      seen.push([outputKind, canHearVoice(stand.store.get())]);
    }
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
    await stand.plug({ outputKind: 'wired' });
    const opened = stand.monitoring.setPercent(100);
    await stand.answer(0, { kind: 'refused', refusal: late });
    await opened;
    stand.monitoring.close();
    expect(canHearVoice(stand.store.get())).toBe(false);
    expect(stand.store.get().monitorPercent).toBe(0);
  });

  it('leaves a voice that plays to the engine when the output changes', async () => {
    const stand = openStand();
    await stand.plug({ outputKind: 'wired' });
    const opened = stand.monitoring.setPercent(100);
    await stand.answer(0, heard);
    await opened;
    await stand.plug({ outputKind: 'speaker' });
    expect(stand.store.get().monitoring.status).toBe('heard');
    stand.tell({ type: 'monitoring', opening: 1, muted: speaker });
    await stand.plug({ outputKind: 'wired' });
    stand.tell({ type: 'monitoring', opening: 1, delayMs: 14.2 });
    expect(stand.store.get().monitoring.status).toBe('heard');
    expect(stand.calls).not.toContain('close');
    expect(stand.store.get().routeStop).toBeUndefined();
  });

  it('falls silent on the speaker and sounds again in headphones without telling a stop', async () => {
    const stand = openStand('100');
    const ended = stand.route.begin('take');
    ended.end();
    await stand.plug({ outputKind: 'speaker' });
    expect(stand.store.get().monitoring).toEqual({
      status: 'refused',
      refusal: speaker,
    });
    await stand.plug({ outputKind: 'wired', outputId: 'headphones' });
    expect(canHearVoice(stand.store.get())).toBe(true);
    expect(stand.store.get().routeStop).toBeUndefined();
  });

  it('hears of its devices from the route alone', () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.audioDevices = [
        {
          deviceId: 'speaker',
          groupId: '',
          kind: 'audiooutput',
          label: 'speaker',
          outputKind: 'speaker',
        },
      ];
    });
    expect(canHearVoice(stand.store.get())).toBe(true);
  });

  it.each<[string, (stand: ReturnType<typeof openStand>) => Promise<void>]>([
    [
      'another output',
      async (stand) => {
        await stand.plug({ outputKind: 'wired', outputId: 'other headphones' });
      },
    ],
    [
      'another microphone',
      async (stand) => {
        await stand.plug({ outputKind: 'wired', inputId: 'other microphone' });
      },
    ],
    [
      'a calibration',
      async (stand) => {
        stand.store.update((state) => {
          state.outputCorrectionFrameCount = 120;
        });
        return Promise.resolve();
      },
    ],
  ])('keeps a refusal of a late voice until %s', async (_, change) => {
    const stand = openStand();
    await stand.plug({ outputKind: 'wired' });
    const opened = stand.monitoring.setPercent(100);
    await stand.answer(0, { kind: 'refused', refusal: late });
    await opened;
    await stand.plug({ outputKind: 'wired' });
    expect(canHearVoice(stand.store.get())).toBe(false);
    await change(stand);
    expect(canHearVoice(stand.store.get())).toBe(true);
    await stand.answer(1, heard);
    await vi.waitFor(() => {
      expect(stand.store.get()).toMatchObject({
        monitoring: heardState,
        monitorPercent: 100,
      });
    });
  });
});
