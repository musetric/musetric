import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createVolumeStop, pressVolumeKey } from '../volumeStop.js';

type Step = readonly [offset: number, afterMs?: number];

const setup = () => {
  const onPush = vi.fn();
  const onHint = vi.fn();
  const stop = createVolumeStop({ onPush, onHint });
  const drag = (percent: number, overFull: boolean, steps: readonly Step[]) => {
    const move = stop.begin(percent, overFull);
    const seen = steps.map((step) => {
      const [offset, afterMs = 50] = step;
      vi.advanceTimersByTime(afterMs);
      const asked = percent + offset;
      return move(asked, asked - 100);
    });
    stop.release();
    return seen;
  };
  const hints = () =>
    onHint.mock.calls.filter((call) => call[0] !== undefined).length;
  return { stop, drag, hints, onPush, onHint };
};

describe('the stop of a volume at 100 %', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it.each([
    {
      name: 'ends a drag from under 100 %',
      percent: 60,
      overFull: false,
      offsets: [20, 45, 80],
      expected: [80, 100, 100],
    },
    {
      name: 'lets a volume over 100 % move freely until it first comes to it',
      percent: 130,
      overFull: false,
      offsets: [10, -10, -30, -20, 10],
      expected: [140, 120, 100, 100, 100],
    },
    {
      name: 'does not hold a drag from the part over 100 %',
      percent: 130,
      overFull: true,
      offsets: [-60, 20, -130],
      expected: [70, 150, 0],
    },
    {
      name: 'does not hold it when the volume is lower either',
      percent: 60,
      overFull: true,
      offsets: [30, 70],
      expected: [90, 130],
    },
  ])('$name', (row) => {
    const { drag } = setup();

    const seen = drag(
      row.percent,
      row.overFull,
      row.offsets.map((offset): Step => [offset]),
    );

    expect(seen).toEqual(row.expected);
  });

  it.each([
    ['one swing', 60, [[30], [60], [90]]],
    ['a swing, a small way back and up again', 60, [[60], [30], [42]]],
    ['a push that is held', 60, [[60], [100], [140, 3000], [141, 3000]]],
    ['a trembling finger', 100, [[8], [2], [9], [1], [10]]],
    [
      'going down to listen and back',
      60,
      [[60], [-10, 200], [-10, 2000], [60]],
    ],
  ] satisfies [string, number, Step[]][])(
    'says nothing after %s',
    (_case, percent, steps) => {
      const { drag, hints } = setup();

      drag(percent, false, steps);

      expect(hints()).toBe(0);
    },
  );

  it('hints once in a drag, however often the finger pushes', () => {
    const { drag, hints, onPush } = setup();

    drag(100, false, [[20], [0], [20], [0], [20], [0], [20], [0], [20]]);

    expect(hints()).toBe(1);
    expect(onPush).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['from the knob', [[15, 6000]]],
    ['from the middle of the lower part', [[-50, 800], [-20], [15]]],
  ] satisfies [string, Step[]][])(
    'counts lifting the finger and trying again %s',
    (_case, steps) => {
      const { drag, hints } = setup();

      drag(60, false, [[60]]);
      drag(100, false, steps);

      expect(hints()).toBe(1);
    },
  );

  it('keeps the hint for four seconds after the drag', () => {
    const { drag, onHint } = setup();

    drag(100, false, [[20], [0], [20]]);
    vi.advanceTimersByTime(3900);
    expect(onHint).toHaveBeenLastCalledWith(1);
    vi.advanceTimersByTime(200);

    expect(onHint).toHaveBeenLastCalledWith(undefined);
  });

  it('takes the hint away once the volume is over 100 %', () => {
    const { drag, onHint } = setup();

    drag(100, false, [[20], [0], [20]]);
    drag(100, true, [[10]]);

    expect(onHint).toHaveBeenLastCalledWith(undefined);
  });

  it('answers a tap only while it hints', () => {
    const { stop, drag, hints } = setup();

    expect(stop.answerTap()).toBe(false);
    drag(100, false, [[20], [0], [20]]);

    expect(stop.answerTap()).toBe(true);
    expect(hints()).toBe(2);
  });
});

describe('a step of a volume by a key', () => {
  it.each([
    { name: 'moves it by 10 %', percent: 60, key: 'ArrowRight', to: 70 },
    {
      name: 'stops at 100 % on the way up',
      percent: 95,
      key: 'ArrowUp',
      to: 100,
    },
    {
      name: 'stops there on the way down',
      percent: 105,
      key: 'ArrowDown',
      to: 100,
    },
    {
      name: 'goes on by the next press',
      percent: 100,
      key: 'ArrowRight',
      to: 110,
    },
    {
      name: 'stays while held',
      percent: 100,
      key: 'ArrowRight',
      repeat: true,
      to: 100,
    },
    { name: 'ends at 150 %', percent: 145, key: 'ArrowRight', to: 150 },
    { name: 'ends at 0 %', percent: 5, key: 'ArrowLeft', to: 0 },
    { name: 'goes to 0 % at once', percent: 150, key: 'Home', to: 0 },
    { name: 'goes to 100 % first', percent: 60, key: 'End', to: 100 },
    { name: 'goes to 150 % then', percent: 100, key: 'End', to: 150 },
    {
      name: 'leaves it to another key',
      percent: 60,
      key: 'Enter',
      to: undefined,
    },
  ])('$name', (row) => {
    const event = {
      key: row.key,
      shiftKey: false,
      repeat: row.repeat ?? false,
    };

    expect(pressVolumeKey(row.percent, event)).toBe(row.to);
  });

  it('moves it by 1 % with Shift, over 100 % too', () => {
    const event = { key: 'ArrowRight', shiftKey: true, repeat: false };

    expect(pressVolumeKey(100, event)).toBe(101);
  });
});
