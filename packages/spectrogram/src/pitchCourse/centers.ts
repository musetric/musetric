import { getSpanMiddle, getSpanSize, type PitchSpan } from './course.js';
import { type PitchNeed, planStepSeconds } from './needs.js';

const cellSemitones = 0.5;
const spareSemitones = 6;
const edgeSemitones = 1.5;
const cutCost = 20 * planStepSeconds;
const offMiddleCost = 0.004;
const pathCost = 0.25;
const moveCosts = { resized: 0.5, sung: 14, rest: 4 };
const outOfReach = 1e6;
const tieCost = 1e-3;

type CutOptions = {
  need: PitchSpan;
  size: number;
  lowest: number;
};

const addCutCosts = (costs: Float64Array, options: CutOptions) => {
  const { size, lowest } = options;
  const { low, high } = options.need;
  const edge = Math.min(
    edgeSemitones,
    Math.max(0, (size - getSpanSize(options.need)) / 2),
  );
  const highestWhole = low + size / 2 - edge;
  const lowestWhole = high - size / 2 + edge;
  const middle = getSpanMiddle(options.need);
  for (let cell = 0; cell < costs.length; cell += 1) {
    const center = lowest + cell * cellSemitones;
    const cut =
      Math.max(0, center - highestWhole) + Math.max(0, lowestWhole - center);
    costs[cell] += cutCost * (cut + offMiddleCost * Math.abs(center - middle));
  }
};

const findCheapest = (costs: Float64Array): number => {
  let cheapest = 0;
  for (let cell = 1; cell < costs.length; cell += 1) {
    if (costs[cell] < costs[cheapest]) cheapest = cell;
  }
  return cheapest;
};

const spreadMoves = (costs: Float64Array, sources: Int16Array) => {
  for (let cell = 0; cell < costs.length; cell += 1) {
    sources[cell] = cell;
  }
  for (let cell = 1; cell < costs.length; cell += 1) {
    if (costs[cell - 1] + pathCost < costs[cell]) {
      costs[cell] = costs[cell - 1] + pathCost;
      sources[cell] = sources[cell - 1];
    }
  }
  for (let cell = costs.length - 2; cell >= 0; cell -= 1) {
    if (costs[cell + 1] + pathCost < costs[cell]) {
      costs[cell] = costs[cell + 1] + pathCost;
      sources[cell] = sources[cell + 1];
    }
  }
};

export type CentersOptions = {
  whole: PitchSpan;
  needs: readonly PitchNeed[];
  sizes: readonly number[];
  isSung: (step: number) => boolean;
  start?: number;
};

export const chooseCenters = (options: CentersOptions): number[] => {
  const { whole, needs, sizes, isSung, start } = options;
  const lowest =
    Math.floor(Math.min(whole.low, start ?? whole.low)) - spareSemitones;
  const highest = Math.max(whole.high, start ?? whole.high) + spareSemitones;
  const cells = Math.ceil((highest - lowest) / cellSemitones) + 1;
  const toCenter = (cell: number) => lowest + cell * cellSemitones;
  const toCell = (center: number) =>
    Math.min(
      cells - 1,
      Math.max(0, Math.round((center - lowest) / cellSemitones)),
    );

  const middle = getSpanMiddle(whole);
  const costs = Float64Array.from(
    { length: cells },
    (_, cell) => tieCost * Math.abs(toCenter(cell) - middle),
  );
  const moved = new Float64Array(cells);
  const cameFrom = new Int16Array(cells * needs.length);
  if (start !== undefined) {
    costs.fill(outOfReach);
    costs[toCell(start)] = 0;
  }

  const getMoveCost = (step: number): number => {
    if (step === 0) return Infinity;
    if (sizes[step] !== sizes[step - 1]) return moveCosts.resized;
    return isSung(step) ? moveCosts.sung : moveCosts.rest;
  };

  needs.forEach((need, step) => {
    const sources = cameFrom.subarray(step * cells, (step + 1) * cells);
    moved.set(costs);
    spreadMoves(moved, sources);
    const moveCost = getMoveCost(step);
    for (let cell = 0; cell < cells; cell += 1) {
      if (costs[cell] <= moved[cell] + moveCost) {
        sources[cell] = cell;
      } else {
        costs[cell] = moved[cell] + moveCost;
      }
    }
    if (need) {
      addCutCosts(costs, { need, size: sizes[step], lowest });
    }
  });

  const centers = new Array<number>(needs.length);
  let cell = findCheapest(costs);
  for (let step = needs.length - 1; step >= 0; step -= 1) {
    centers[step] = toCenter(cell);
    cell = cameFrom[step * cells + cell];
  }
  return centers;
};
