import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../store.js';
import { ownVoice } from '../ownVoice.js';

const holder = vi.hoisted(() => ({
  engine: {},
  storage: new Map<string, string>(),
}));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

const setup = (outputKind: string, answer?: string) => {
  holder.storage.clear();
  if (answer !== undefined) {
    holder.storage.set('musetric.monitoring.headphones', answer);
  }
  const monitoring = { open: vi.fn(), setPercent: vi.fn() };
  holder.engine = {
    monitoring,
    microphoneAccess: { use: async () => Promise.resolve(true) },
    store: {
      get: () => ({
        monitorPercent: 0,
        microphoneAccess: { status: 'allowed' },
        audioDevices: [
          {
            deviceId: 'output',
            groupId: '',
            kind: 'audiooutput',
            label: 'output',
            outputKind,
          },
        ],
      }),
    },
  };
  return monitoring;
};

const isAsked = () => useProjectStore.getState().headphonesQuestionOpen;

describe('the own voice turned up from 0 %', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: holder.storage.get.bind(holder.storage),
      setItem: holder.storage.set.bind(holder.storage),
    });
    useProjectStore.getState().setHeadphonesQuestionOpen(false);
  });

  it('asks on a USB output whether the headphones are on, and opens after a yes', async () => {
    const monitoring = setup('usb');
    ownVoice.setPercent(40);
    await vi.waitFor(() => {
      expect(isAsked()).toBe(true);
    });
    expect(monitoring.setPercent).not.toHaveBeenCalled();
    expect(monitoring.open).not.toHaveBeenCalled();
    ownVoice.confirmHeadphones();
    expect(isAsked()).toBe(false);
    expect(monitoring.open).toHaveBeenCalledOnce();
    expect(holder.storage.get('musetric.monitoring.headphones')).toBe('yes');
  });

  it.each([
    ['a USB output confirmed before', 'usb', 'yes'],
    ['wired headphones', 'wired', undefined],
  ])('asks nothing on %s', (_, outputKind, answer) => {
    const monitoring = setup(outputKind, answer);
    ownVoice.setPercent(40);
    expect(isAsked()).toBe(false);
    expect(monitoring.setPercent).toHaveBeenCalledWith(40);
  });
});
