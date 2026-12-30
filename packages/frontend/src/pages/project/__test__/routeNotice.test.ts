import { type RouteRun } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../translations/en.json' with { type: 'json' };
import { getRouteNotice } from '../useRouteNotice.js';

const holder = vi.hoisted(() => ({
  play: vi.fn(async () => Promise.resolve()),
  pressRecord: vi.fn(),
}));
vi.mock('../../../engine/engine.js', () => ({
  engine: { player: { play: holder.play } },
}));
vi.mock('../calibration/takeActions.js', () => ({
  pressRecord: holder.pressRecord,
}));

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const t = ((key: keyof typeof en) => en[key]) as TFunction;
const song = { projectId: 1, subtitle: [], lead: undefined };

const show = (run: RouteRun, kept = false) =>
  getRouteNotice(t, { device: 'output', run, kept }, song);

describe('the one notice of a changed device', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('names the device', () => {
    const stop = { run: 'take', kept: true } as const;
    expect([
      getRouteNotice(t, { device: 'output', ...stop }, song).title,
      getRouteNotice(t, { device: 'microphone', ...stop }, song).title,
    ]).toEqual(['The sound output changed', 'The microphone changed']);
  });

  it.each([
    ['song', false, 'The song stopped.'],
    ['take', true, 'The take ended there. What you sang until then is kept.'],
    ['take', false, 'The take was not recorded.'],
    ['try', true, 'The try ended there. What you sang until then is kept.'],
    ['try', false, 'The try ended there and is not kept.'],
    ['timing', false, 'Nothing was calibrated.'],
    ['clicks', false, 'Nothing was calibrated.'],
    ['volume', false, 'Nothing was calibrated.'],
  ] as const)('tells what became of %s, kept: %s', (run, kept, text) => {
    expect(show(run, kept).text).toBe(text);
  });

  it('does the song and the take again, and leaves a calibration to its window', () => {
    show('song').main?.press();
    expect(holder.play).toHaveBeenCalledOnce();
    show('take', true).main?.press();
    show('try', true).main?.press();
    expect(holder.pressRecord.mock.calls).toEqual([[song], [song]]);
    for (const run of ['timing', 'clicks', 'volume'] as const) {
      expect(show(run).main).toBeUndefined();
    }
  });
});
