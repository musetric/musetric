import {
  createPlayheadPresenter,
  type PlayheadBounds,
  type PlayheadValue,
} from '@musetric/transport';
import { describe, expect, it } from 'vitest';
import { rate } from './player.fixtures.js';

const line: PlayheadValue = {
  revision: 1,
  frameIndex: rate,
  outputFrame: rate,
  startOutputFrame: 0,
  outputOffset: 0,
  rate: 1,
  endFrame: Number.POSITIVE_INFINITY,
};

describe('the presenter of the playhead', () => {
  it('stands at the last frame the output has, and goes on from it by a new offset', () => {
    const presenter = createPlayheadPresenter(rate);
    const draw = (
      ms: number,
      bounds?: PlayheadBounds,
      outputOffset = line.outputOffset,
    ) =>
      (presenter.present({ ...line, outputOffset }, ms, bounds) / rate) * 1000;
    const standsAt = { toOutputFrame: 1.05 * rate };
    const goesFrom = { fromOutputFrame: 1.05 * rate };

    const drawn = [
      draw(1000),
      draw(1040),
      draw(1060, standsAt),
      draw(1150, standsAt),
      draw(1180, goesFrom, -0.15),
      draw(1200, goesFrom, -0.15),
      draw(1220, goesFrom, -0.15),
    ];

    expect(drawn.map(Math.round)).toEqual([
      1000, 1040, 1050, 1050, 1050, 1050, 1070,
    ]);
  });
});
