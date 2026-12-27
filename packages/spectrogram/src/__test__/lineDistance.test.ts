import { describe, expect, it } from 'vitest';
import { defaultSpectrogramConfig } from '../defaultConfig.cross.js';
import { createLineDistance, getTimePrice } from '../lineDistance.cross.js';

const stepSeconds = 0.01;
const middle = 60;
const noteCents = 6000;
const price = getTimePrice(defaultSpectrogramConfig.comparison);

type Line = (milliseconds: number) => number;

const hold =
  (cents: number): Line =>
  () =>
    noteCents + cents;

const glide =
  (cents: number, late = 0): Line =>
  (milliseconds) => {
    const share = (milliseconds - late) / 140 + 0.5;
    return noteCents + cents * Math.min(1, Math.max(0, share));
  };

const vibrate =
  (cents: number, line: Line): Line =>
  (milliseconds) =>
    line(milliseconds) + cents * Math.sin((2 * Math.PI * milliseconds) / 170);

const draw = (line: Line): Float32Array =>
  Float32Array.from({ length: 2 * middle + 1 }, (_, step) =>
    line((step - middle) * 1000 * stepSeconds),
  );

const measure = (led: Line, sung: Line): number[] => {
  const reference = draw(led);
  const target = draw(sung);
  const lines = { stepSeconds, reference, target };
  const measureDistance = createLineDistance(lines, price);
  return Array.from(target, (_, step) => Math.round(measureDistance(step)));
};

const measureLevel = (led: Line, sung: Line): number[] => {
  const reference = draw(led);
  return Array.from(draw(sung), (cents, step) =>
    Math.round(Math.abs(cents - reference[step])),
  );
};

describe('the distance between two pitch lines', () => {
  it('is no more than the time by which a glide comes late or early', () => {
    for (const late of [20, 40, 100, -40]) {
      const distances = measure(glide(700), glide(700, late));
      expect(Math.max(...distances)).toBe(Math.abs(late));
      expect(distances[middle]).toBe(Math.abs(late));
    }
    expect(Math.max(...measure(glide(-700), glide(-700, 40)))).toBe(40);
  });

  it('leaves a glide far off that comes much too late', () => {
    const distances = measure(glide(700), glide(700, 200));
    expect(distances[middle + 10]).toBeGreaterThan(200);
  });

  it('is the difference of the notes where either line holds one', () => {
    const pairs: [Line, Line][] = [
      [hold(0), hold(100)],
      [hold(0), vibrate(100, hold(0))],
      [vibrate(100, hold(0)), hold(0)],
      [glide(700), hold(350)],
      [hold(350), glide(700)],
      [glide(-600), hold(-500)],
      [vibrate(50, hold(0)), vibrate(50, hold(200))],
    ];
    for (const [led, sung] of pairs) {
      expect(measure(led, sung)).toEqual(measureLevel(led, sung));
    }
  });

  it('takes the voice as late or as early, never as both at once', () => {
    const fall: Line = (milliseconds) => glide(300)(-milliseconds);
    const swap: Line = (milliseconds) => (milliseconds < 0 ? 6300 : 6000);
    const swapped: Line = (milliseconds) => (milliseconds < 0 ? 6000 : 6300);
    expect(measure(glide(300), fall)).toEqual(measureLevel(glide(300), fall));
    expect(measure(swap, swapped)).toEqual(measureLevel(swap, swapped));
  });

  it('takes a leap and a glide over the same notes as one another', () => {
    const leap: Line = (milliseconds) => (milliseconds < 0 ? 6000 : 6700);
    expect(Math.max(...measure(glide(700), leap))).toBeLessThanOrEqual(75);
    expect(Math.max(...measure(leap, glide(700)))).toBeLessThanOrEqual(75);
  });
});
