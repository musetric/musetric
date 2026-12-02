const moveMs = 16;
const tapMs = 60;

const wait = async (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export type MeasureInput =
  | {
      kind: 'swipe';
      fromX: number;
      toX: number;
      y: number;
      durationMs: number;
    }
  | { kind: 'tap'; x: number; y: number };

export type InputPoint = { x: number; y: number };

export type InputPointer = {
  down: (point: InputPoint) => unknown;
  move: (point: InputPoint) => unknown;
  up: (point: InputPoint) => unknown;
};

export const playInput = async (input: MeasureInput, pointer: InputPointer) => {
  if (input.kind === 'tap') {
    const point = { x: input.x, y: input.y };
    await pointer.down(point);
    await wait(tapMs);
    await pointer.up(point);
    return;
  }
  const steps = Math.max(1, Math.round(input.durationMs / moveMs));
  await pointer.down({ x: input.fromX, y: input.y });
  let point = { x: input.fromX, y: input.y };
  for (let step = 1; step <= steps; step += 1) {
    await wait(input.durationMs / steps);
    point = {
      x: input.fromX + ((input.toX - input.fromX) * step) / steps,
      y: input.y,
    };
    await pointer.move(point);
  }
  await pointer.up(point);
};
