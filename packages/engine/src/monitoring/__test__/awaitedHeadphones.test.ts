import { describe, expect, it, vi } from 'vitest';
import { canHearVoice } from '../voiceState.js';
import { heard, heardState, openStand, speaker } from './stand.js';

const usb = { kind: 'output', output: 'usb' } as const;
const own = { outputKind: 'wired', outputId: 'own' } as const;
const other = { outputKind: 'wired', outputId: 'other' } as const;
const onSpeaker = { outputKind: 'speaker', outputId: 'speaker' } as const;
const usbOutput = { outputKind: 'usb', outputId: 'interface' } as const;

const keptCorrection = (pair: string, frameCount: number) => [
  pair,
  {
    outputLatencyFrameCount: 0,
    latencyCorrectionFrameCount: 0,
    outputCorrectionFrameCount: frameCount,
    source: 'calibrated',
  },
];

type HearOptions = { confirmed?: boolean; awaitsHeadphones?: boolean };

const hearIn = async (
  output: typeof own | typeof other | typeof usbOutput,
  options: HearOptions = {},
) => {
  const { confirmed = false, awaitsHeadphones = true } = options;
  const kept = [
    keptCorrection('audioinput:input|audiooutput:own', 120),
    keptCorrection('audioinput:input|audiooutput:speaker', 40),
    keptCorrection('audioinput:built-in|audiooutput:speaker', 3216),
  ];
  const storage = new Map([
    [
      'musetric.calibration.native.latencyByDevicePair',
      JSON.stringify(Object.fromEntries(kept)),
    ],
  ]);
  if (confirmed) {
    storage.set('musetric.monitoring.headphones', 'yes');
  }
  const stand = openStand(undefined, storage, awaitsHeadphones);
  await stand.plug(output);
  const opened = stand.monitoring.setPercent(70);
  await stand.answer(0, heard);
  await opened;
  stand.calls.length = 0;
  const sent = () =>
    stand.calls.filter((call) => call === 'close' || call.startsWith('open'));
  const pull = async (inputId?: string) => {
    stand.tell({ type: 'monitoring', opening: 1, muted: speaker });
    await stand.plug({ ...onSpeaker, inputId });
  };
  return { ...stand, sent, pull };
};

const awaiting = {
  monitoring: { status: 'muted', refusal: speaker },
  monitorPercent: 70,
};

describe('a voice that awaits headphones in the engine', () => {
  it('sends nothing at a pull and a plug of the same headphones', async () => {
    const stand = await hearIn(own);
    await stand.pull();
    expect(stand.store.get().outputCorrectionFrameCount).toBe(40);
    expect(stand.store.get()).toMatchObject(awaiting);
    expect(canHearVoice(stand.store.get())).toBe(false);
    stand.tell({ type: 'monitoring', opening: 1, delayMs: heard.delayMs });
    await stand.plug(own);
    expect(stand.sent()).toEqual([]);
    expect(stand.store.get()).toMatchObject({
      monitoring: heardState,
      monitorPercent: 70,
    });
    expect(stand.store.get().routeStop).toBeUndefined();
  });

  it('opens anew once for the correction of other headphones, after the engine opened there', async () => {
    const stand = await hearIn(own);
    await stand.pull();
    stand.tell({ type: 'monitoring', opening: 1, delayMs: heard.delayMs });
    expect(stand.sent()).toEqual([]);
    await stand.plug(other);
    await stand.answer(1, heard);
    await vi.waitFor(() => {
      expect(stand.store.get().monitoring).toEqual(heardState);
    });
    expect(stand.sent()).toEqual(['close', 'open default 3']);
    expect(stand.corrections).toEqual([120, undefined]);
  });

  it('awaits the headphones with the microphone that the pull left', async () => {
    const stand = await hearIn(own);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'input';
    });
    await stand.answer(1, heard);
    await vi.waitFor(() => {
      expect(stand.store.get().monitoring).toEqual(heardState);
    });
    stand.calls.length = 0;
    stand.tell({ type: 'monitoring', opening: 2, muted: speaker });
    await stand.plug({ ...onSpeaker, inputId: 'built-in' });
    expect(stand.store.get()).toMatchObject(awaiting);
    await stand.answer(2, { kind: 'muted', refusal: speaker });
    expect(stand.store.get()).toMatchObject(awaiting);
    expect(canHearVoice(stand.store.get())).toBe(false);
    expect(stand.sent()).toEqual(['close', 'open default 5']);
  });

  it('takes no correction of the speaker into a headset with its own microphone', async () => {
    const stand = await hearIn(own);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'input';
    });
    await stand.answer(1, heard);
    await vi.waitFor(() => {
      expect(stand.store.get().monitoring).toEqual(heardState);
    });
    stand.tell({ type: 'monitoring', opening: 2, muted: speaker });
    await stand.plug({ ...onSpeaker, inputId: 'built-in' });
    expect(stand.store.get().outputCorrectionFrameCount).toBe(3216);
    await stand.answer(2, { kind: 'muted', refusal: speaker });
    expect(stand.store.get()).toMatchObject(awaiting);
    stand.tell({ type: 'monitoring', opening: 3, delayMs: heard.delayMs });
    await stand.plug(own);
    await stand.answer(3, heard);
    await vi.waitFor(() => {
      expect(stand.store.get().monitoring).toEqual(heardState);
    });
    expect(stand.corrections).toEqual([120, 120, undefined, 120]);
  });

  it('stays unseen on the speaker while the app is left and back', async () => {
    const stand = await hearIn(own);
    await stand.pull();
    stand.tell({ type: 'monitoring', opening: 1, muted: { kind: 'left' } });
    expect(stand.store.get()).toMatchObject(awaiting);
    expect(canHearVoice(stand.store.get())).toBe(false);
    const byAir = { kind: 'output', output: 'bluetooth' } as const;
    stand.tell({ type: 'monitoring', opening: 1, muted: byAir });
    expect(stand.store.get().monitoring).toEqual({
      status: 'muted',
      refusal: byAir,
    });
  });

  it('keeps headphones told before the answer of an opening on the speaker', async () => {
    const stand = await hearIn(own);
    await stand.pull();
    stand.reopenEngine();
    expect(stand.store.get()).toMatchObject(awaiting);
    await vi.waitFor(() => {
      expect(stand.sent()).toEqual(['open default 2']);
    });
    stand.tell({ type: 'monitoring', opening: 2, delayMs: heard.delayMs });
    await stand.answer(1, { kind: 'muted', refusal: speaker });
    await new Promise((done) => {
      setTimeout(done, 0);
    });
    expect(stand.store.get().monitoring).toEqual(heardState);
  });
});

describe('a USB output that may drive loudspeakers', () => {
  it('has the voice back by itself once its headphones were confirmed', async () => {
    const stand = await hearIn(usbOutput, { confirmed: true });
    await stand.pull();
    stand.tell({ type: 'monitoring', opening: 1, delayMs: heard.delayMs });
    await stand.plug(usbOutput);
    expect(stand.sent()).toEqual([]);
    expect(stand.usbAnswers).toEqual([true]);
    expect(stand.store.get()).toMatchObject({
      monitoring: heardState,
      monitorPercent: 70,
    });
  });

  it('puts the voice to 0 % while nobody has confirmed them, and keeps its volume', async () => {
    const stand = await hearIn(other);
    await stand.pull();
    stand.tell({ type: 'monitoring', opening: 1, muted: usb });
    await stand.plug(usbOutput);
    expect(stand.sent()).toEqual(['close']);
    expect(stand.usbAnswers).toEqual([false]);
    expect(stand.store.get()).toMatchObject({
      monitoring: { status: 'off' },
      monitorPercent: 0,
    });
    expect(canHearVoice(stand.store.get())).toBe(true);
    stand.storage.set('musetric.monitoring.headphones', 'yes');
    void stand.monitoring.open();
    await stand.answer(1, heard);
    expect(stand.usbAnswers).toEqual([false, true]);
    expect(stand.store.get().monitorPercent).toBe(70);
  });
});

describe('a voice in an engine that does not wait at rest', () => {
  it('is closed on the speaker and opened by the headphones', async () => {
    const stand = await hearIn(own, { awaitsHeadphones: false });
    await stand.pull();
    expect(stand.store.get()).toMatchObject({
      monitoring: { status: 'refused', refusal: speaker },
      monitorPercent: 70,
    });
    expect(stand.sent()).toEqual(['close']);
    await stand.plug(usbOutput);
    await stand.answer(1, heard);
    expect(stand.sent()).toEqual(['close', 'open default 3']);
    expect(stand.usbAnswers).toEqual([true, true]);
  });
});
