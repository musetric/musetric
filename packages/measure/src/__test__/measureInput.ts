import { z } from 'zod';

const moveMs = 16;
const tapMs = 60;

const wait = async (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });

const pointSchema = z.strictObject({ x: z.number(), y: z.number() });

export const pointerKindSchema = z.enum(['mouse', 'touch']);

export const inputModifierSchema = z.enum(['shift', 'ctrl']);

export const inputKeySchema = z.enum([
  'Space',
  'ArrowLeft',
  'ArrowRight',
  'KeyL',
  'Digit1',
  'Digit2',
]);

const dragSchema = z.strictObject({
  kind: z.literal('drag'),
  pointer: pointerKindSchema.optional(),
  modifier: inputModifierSchema.optional(),
  fingers: z
    .array(z.strictObject({ from: pointSchema, to: pointSchema }))
    .min(1)
    .max(2),
  stillMs: z.number(),
  durationMs: z.number(),
  stayMs: z.number(),
});

const wheelSchema = z.strictObject({
  kind: z.literal('wheel'),
  at: pointSchema,
  modifier: inputModifierSchema.optional(),
  deltaY: z.number(),
  turns: z.int(),
});

const keySchema = z.strictObject({
  kind: z.literal('key'),
  key: inputKeySchema,
  repeats: z.int(),
});

export const measureInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('swipe'),
    fromX: z.number(),
    toX: z.number(),
    y: z.number(),
    durationMs: z.number(),
  }),
  z.strictObject({ kind: z.literal('tap'), x: z.number(), y: z.number() }),
  dragSchema,
  wheelSchema,
  keySchema,
]);

export type MeasureInput = z.infer<typeof measureInputSchema>;

type DragInput = z.infer<typeof dragSchema>;

const toDrag = (
  input: Extract<MeasureInput, { kind: 'swipe' | 'tap' | 'drag' }>,
): DragInput => {
  if (input.kind === 'drag') {
    return input;
  }
  const drag = { kind: 'drag' as const, stayMs: 0 };
  if (input.kind === 'tap') {
    const point = { x: input.x, y: input.y };
    const fingers = [{ from: point, to: point }];
    return { ...drag, fingers, stillMs: tapMs, durationMs: 0 };
  }
  const { fromX, toX, y, durationMs } = input;
  const fingers = [{ from: { x: fromX, y }, to: { x: toX, y } }];
  return { ...drag, fingers, stillMs: 0, durationMs };
};

export type InputPoint = z.infer<typeof pointSchema>;

export type InputPointer = {
  down: (points: InputPoint[]) => unknown;
  move: (points: InputPoint[]) => unknown;
  up: (points: InputPoint[]) => unknown;
};

const playDrag = async (drag: DragInput, pointer: InputPointer) => {
  const { fingers, durationMs, stayMs } = drag;
  const pointsAt = (ratio: number) =>
    fingers.map((finger) => ({
      x: finger.from.x + (finger.to.x - finger.from.x) * ratio,
      y: finger.from.y + (finger.to.y - finger.from.y) * ratio,
    }));
  await pointer.down(pointsAt(0));
  await wait(drag.stillMs);
  const steps = Math.round(durationMs / moveMs);
  const moves = Array.from({ length: steps }, async (_, index) => {
    const ratio = (index + 1) / steps;
    await wait(durationMs * ratio);
    await pointer.move(pointsAt(ratio));
  });
  const release = async () => {
    await wait(durationMs + stayMs);
    await pointer.up(pointsAt(1));
  };
  await Promise.all([...moves, release()]);
};

const wheelTurnMs = 120;
const keyRepeatMs = 40;

export type PointerKind = z.infer<typeof pointerKindSchema>;

export type InputModifier = z.infer<typeof inputModifierSchema>;

export type InputKey = z.infer<typeof inputKeySchema>;

export type WheelTurn = Omit<z.infer<typeof wheelSchema>, 'kind' | 'turns'>;

export type InputPlayer = {
  pointer: (
    kind: PointerKind | undefined,
    modifier: InputModifier | undefined,
  ) => InputPointer;
  wheel: (turn: WheelTurn) => unknown;
  key: (key: InputKey, repeat: boolean) => unknown;
  keyUp: (key: InputKey) => unknown;
};

export const playInput = async (input: MeasureInput, player: InputPlayer) => {
  if (input.kind === 'wheel') {
    const { at, modifier, deltaY, turns } = input;
    for (let turn = 0; turn < turns; turn += 1) {
      await player.wheel({ at, modifier, deltaY });
      await wait(wheelTurnMs);
    }
    return;
  }
  if (input.kind === 'key') {
    const { key, repeats } = input;
    await player.key(key, false);
    for (let count = 0; count < repeats; count += 1) {
      await wait(keyRepeatMs);
      await player.key(key, true);
    }
    await player.keyUp(key);
    return;
  }
  const drag = toDrag(input);
  await playDrag(drag, player.pointer(drag.pointer, drag.modifier));
};
