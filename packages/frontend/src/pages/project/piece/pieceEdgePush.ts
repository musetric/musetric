import { type PieceEdge } from './pieceModel.js';

const zonePixels = 18;
const maxStrength = 2;
const baseGrowthPerSecond = 1.2;
const strengthGrowthPerSecond = 0.8;
const maxStepSeconds = 0.05;

type Push = {
  edge: PieceEdge;
  strength: number;
};

export type PieceEdgePush = {
  move: (clientX: number) => void;
  stop: () => void;
};

export const createPieceEdgePush = (
  area: HTMLElement,
  onPush: (edge: PieceEdge, share: number, strength: number) => void,
): PieceEdgePush => {
  let clientX = 0;
  let frame: number | undefined = undefined;
  let last = 0;

  const getPush = (): Push | undefined => {
    const rect = area.getBoundingClientRect();
    const x = clientX - rect.left;
    const depths = { from: zonePixels - x, to: x - rect.width + zonePixels };
    const edge = depths.to > 0 ? 'to' : 'from';
    const strength = Math.min(maxStrength, depths[edge] / zonePixels);
    return strength > 0 ? { edge, strength } : undefined;
  };

  const tick = (now: number) => {
    const push = getPush();
    if (!push) {
      frame = undefined;
      return;
    }
    const seconds = Math.min(maxStepSeconds, (now - last) / 1000);
    last = now;
    const growth =
      baseGrowthPerSecond + strengthGrowthPerSecond * push.strength;
    onPush(push.edge, growth ** seconds - 1, push.strength);
    frame = requestAnimationFrame(tick);
  };

  return {
    move: (nextClientX) => {
      clientX = nextClientX;
      if (frame === undefined && getPush()) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    },
    stop: () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
      frame = undefined;
    },
  };
};
