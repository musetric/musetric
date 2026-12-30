import { type RouteRun, type SungPart } from '@musetric/engine';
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

const show = (run: RouteRun, sung?: SungPart, calibrating = false) =>
  getRouteNotice(t, { device: 'output', run, sung }, song, calibrating);

describe('the one notice of a changed device', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('names the device', () => {
    const stop = { run: 'take', sung: 'kept' } as const;
    expect([
      getRouteNotice(t, { device: 'output', ...stop }, song, false).title,
      getRouteNotice(t, { device: 'microphone', ...stop }, song, false).title,
    ]).toEqual(['The sound output changed', 'The microphone changed']);
  });

  it.each([
    ['song', undefined, 'The song stopped.'],
    ['take', 'kept', 'The take ended there. What you sang until then is kept.'],
    ['take', undefined, 'The take did not begin.'],
    ['try', 'kept', 'The try ended there. What you sang until then is kept.'],
    ['try', 'dropped', 'The try ended there and is not kept.'],
    ['try', undefined, 'The try did not begin.'],
    ['timing', undefined, 'Nothing was calibrated.'],
    ['clicks', undefined, 'Nothing was calibrated.'],
    ['volume', undefined, 'Nothing was calibrated.'],
  ] as const)('tells what became of %s, sung: %s', (run, sung, text) => {
    expect(show(run, sung).text).toBe(text);
  });

  it('has its button in the line too', () => {
    const shorts = (['song', 'take', 'try'] as const).map(
      (run) => show(run).main?.short,
    );
    expect(shorts).toEqual(['Play', 'Again', 'Again']);
  });

  it('comes anew for the song after that of a take was closed', () => {
    expect(show('song').id).not.toBe(show('take', 'kept').id);
  });

  it('has no button while a calibration runs or is open', () => {
    expect(show('take', 'kept', true).main).toBeUndefined();
  });

  it('comes as a line whatever was stopped', () => {
    for (const run of ['song', 'take', 'try', 'timing', 'volume'] as const) {
      expect(show(run).folded).toBe(true);
    }
  });

  it('does the song and the take again, and leaves a calibration to its window', () => {
    show('song').main?.press();
    expect(holder.play).toHaveBeenCalledOnce();
    show('take', 'kept').main?.press();
    show('try', 'kept').main?.press();
    expect(holder.pressRecord.mock.calls).toEqual([[song], [song]]);
    for (const run of ['timing', 'clicks', 'volume'] as const) {
      expect(show(run).main).toBeUndefined();
    }
  });
});
