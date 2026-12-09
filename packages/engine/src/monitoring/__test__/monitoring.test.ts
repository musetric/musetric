import { describe, expect, it, vi } from 'vitest';
import { heard, openStand, speaker } from './stand.js';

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

  it('tells the engine the phone, whose built-in microphone it hears through its curve', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    expect(stand.phones).toEqual([{ model: 'SM-S928B', builtInIds: ['22'] }]);
  });

  it('starts with the reverb off', async () => {
    const stand = openStand();
    expect(stand.store.get().monitorReverb).toBe(0);
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    expect(stand.calls).toContain('reverb 0');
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

  it('opens the voice silent during a calibration', async () => {
    const stand = openStand();
    stand.monitoring.setLevel(0.8);
    stand.store.update((state) => {
      state.calibrating = true;
    });
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.monitoring.setLevel(0.6);
    stand.store.update((state) => {
      state.calibrating = false;
    });
    expect(stand.calls.filter((call) => call.startsWith('level'))).toEqual([
      'level 0.8',
      'level 0',
      'level 0',
      'level 0.6',
    ]);
  });
});
