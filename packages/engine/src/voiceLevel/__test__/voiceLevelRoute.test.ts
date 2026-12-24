import { afterEach, describe, expect, it, vi } from 'vitest';
import { voiceLevelStorageKey } from '../store.js';
import { openStand, reverseOutputs } from './voiceLevel.fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the level of the voice when the route changes', () => {
  it('keeps a level measured while the browser first shows the devices', async () => {
    const stand = openStand({ hidden: true });
    const listening = await stand.voiceLevel.listen(undefined);
    listening.sing();
    stand.showDevices();
    await listening.finish();
    expect(listening.keep()).toBe(true);
    expect(stand.calls[0]).toBe('open left');
    expect(stand.store.get().voiceLevel.gainDb).toBe(23.5);
  });

  it('refuses a level when the microphone changes during measurement', async () => {
    const stand = openStand();
    const listening = await stand.voiceLevel.listen(undefined);
    listening.sing();
    stand.choose('right');
    stand.choose('left');
    await expect(listening.finish()).rejects.toThrow('audio route changed');
    expect(listening.keep()).toBe(false);
    expect(stand.storage.has(voiceLevelStorageKey)).toBe(false);
    expect(stand.calls).toContain('close');
  });

  it('refuses a level when the system opens a different microphone', async () => {
    const stand = openStand({ openedInputId: 'right' });
    await expect(stand.voiceLevel.listen(undefined)).rejects.toThrow(
      'audio route changed',
    );
    expect(stand.storage.has(voiceLevelStorageKey)).toBe(false);
    expect(stand.calls).toEqual(['open left', 'close']);
  });

  it.each(['', '0'])(
    'does not treat an unknown opened input id %s as another microphone',
    async (openedInputId) => {
      const stand = openStand({ openedInputId });
      const listening = await stand.voiceLevel.listen(undefined);
      listening.sing();
      await listening.finish();
      expect(listening.keep()).toBe(true);
    },
  );

  it('refuses a level when the output changes during measurement', async () => {
    const stand = openStand();
    const listening = await stand.voiceLevel.listen(undefined);
    listening.sing();
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'speaker';
    });
    await expect(listening.finish()).rejects.toThrow('audio route changed');
    expect(listening.keep()).toBe(false);
    expect(stand.storage.has(voiceLevelStorageKey)).toBe(false);
  });

  it('refuses a level when the default output changes during measurement', async () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.audioOutputDeviceId = undefined;
    });
    const listening = await stand.voiceLevel.listen(undefined);
    listening.sing();
    stand.store.update((state) => {
      state.audioDevices = reverseOutputs(state.audioDevices);
    });
    await expect(listening.finish()).rejects.toThrow('audio route changed');
    expect(listening.keep()).toBe(false);
  });

  it('cannot keep a measured level under another microphone', async () => {
    const stand = openStand();
    const listening = await stand.voiceLevel.listen(undefined);
    listening.sing();
    await listening.finish();
    stand.choose('right');
    expect(listening.keep()).toBe(false);
    expect(stand.storage.has(voiceLevelStorageKey)).toBe(false);
  });
});
