import { describe, expect, it } from 'vitest';
import { createOutputRender, type RenderState } from '../outputRender.js';

const quantaMs = [10, (1024 / 48000) * 1000, (4096 / 48000) * 1000];
const readingsEveryMs = [3, 20, 100, 500, 1000];
const phases = 8;

const timeByQuanta = (quantumMs: number, phase: number) => (ms: number) =>
  (Math.ceil((ms + (phase * quantumMs) / phases) / quantumMs) * quantumMs) /
  1000;

const readFor = (
  timeAt: (ms: number) => number,
  everyMs: number,
  untilMs: number,
) => {
  const render = createOutputRender(timeAt(0));
  const states: RenderState[] = [];
  for (let ms = everyMs; ms <= untilMs; ms += everyMs) {
    states.push(render.observe(timeAt(ms), ms));
  }
  return states;
};

describe('output render', () => {
  it('never stands while the time moves by quanta of 10, 21 or 85 ms, whatever the cadence and the phase of its readings', () => {
    for (const quantumMs of quantaMs) {
      for (const everyMs of readingsEveryMs) {
        for (let phase = 0; phase < phases; phase += 1) {
          const states = readFor(
            timeByQuanta(quantumMs, phase),
            everyMs,
            60000,
          );
          const started = states.indexOf('starts');
          expect(started).toBeGreaterThanOrEqual(0);
          expect(
            states.slice(started + 1).every((state) => state === 'renders'),
          ).toBe(true);
        }
      }
    }
  });

  it('stands once its time stays over readings 200 ms apart, and starts again when it moves', () => {
    const render = createOutputRender(1);
    expect(render.observe(1.01, 10)).toBe('starts');
    expect(render.observe(1.01, 110)).toBe('renders');
    expect(render.observe(1.01, 210)).toBe('stands');
    expect(render.stands()).toBe(true);
    expect(render.observe(1.5, 230)).toBe('starts');
    expect(render.stands()).toBe(false);
  });

  it('stands after a restart until its time moves', () => {
    const render = createOutputRender(1);
    expect(render.observe(1.01, 10)).toBe('starts');
    render.restart(2);
    expect(render.observe(2, 11)).toBe('stands');
    expect(render.observe(2.001, 14)).toBe('starts');
  });
});
