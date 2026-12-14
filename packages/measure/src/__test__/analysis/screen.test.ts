import { describe, expect, it } from 'vitest';
import {
  findThumbProgress,
  type GrayScreen,
  type ScreenBox,
} from './screen.js';

const background = 46;
const bright = 190;
const railAhead = 126;

const rail: ScreenBox = { left: 127, top: 40, width: 826, height: 6 };

const drawBar = (progress: number, thumbRadius: number): GrayScreen => {
  const width = 1080;
  const height = 80;
  const pixels = new Uint8Array(width * height).fill(background);
  const thumbX = rail.left + rail.width * progress;
  const thumbY = rail.top + rail.height / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const apart = Math.hypot(x + 0.5 - thumbX, y + 0.5 - thumbY);
      const onRail =
        y >= rail.top &&
        y < rail.top + rail.height &&
        x >= rail.left &&
        x < rail.left + rail.width;
      if (apart <= thumbRadius || (onRail && x < thumbX)) {
        pixels[y * width + x] = bright;
      } else if (onRail) {
        pixels[y * width + x] = railAhead;
      }
    }
  }
  return { width, height, pixels };
};

describe('findThumbProgress', () => {
  for (const thumbRadius of [18, 16.875]) {
    for (const progress of [0, 0.25, 0.5, 0.97, 1]) {
      it(`finds a thumb of ${thumbRadius} pixels at ${progress}`, () => {
        const screen = drawBar(progress, thumbRadius);
        const found = findThumbProgress(screen, rail, thumbRadius);
        expect(Math.abs(found - progress) * rail.width).toBeLessThan(1);
      });
    }
  }

  it('refuses a capture without a thumb', () => {
    const pixels = new Uint8Array(1080 * 80).fill(background);
    const screen = { width: 1080, height: 80, pixels };
    expect(() => findThumbProgress(screen, rail, 18)).toThrow('no thumb');
  });
});
