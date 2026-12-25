import { engine } from '../../../engine/engine.js';

export const followSeconds = (
  draw: (seconds: number) => void,
): (() => void) => {
  const drawNow = () => {
    draw(engine.position.readClock() / engine.opened.sampleRate);
  };
  drawNow();
  return engine.position.subscribe(drawNow);
};
