import {
  type InputModifier,
  type InputPlayer,
  type InputPoint,
  type InputPointer,
  type MeasureInput,
  playInput,
  type PointerKind,
} from '../measureInput.js';

const holdKey = (modifier: InputModifier | undefined) => ({
  shiftKey: modifier === 'shift',
  ctrlKey: modifier === 'ctrl',
});

const createPointer = (
  pointerType: PointerKind,
  modifier: InputModifier | undefined,
): InputPointer => {
  let target: Element | undefined = undefined;
  let moved = false;
  const fire = (type: string, points: InputPoint[], buttons: number) => {
    const [point] = points;
    target?.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 1,
        pointerType,
        isPrimary: true,
        clientX: point.x,
        clientY: point.y,
        button: type === 'pointermove' ? -1 : 0,
        buttons,
        ...holdKey(modifier),
      }),
    );
  };
  return {
    down: (points) => {
      if (points.length > 1) {
        throw new Error('The page plays one finger, not two');
      }
      const [point] = points;
      target = document.elementFromPoint(point.x, point.y) ?? undefined;
      if (!target) {
        throw new Error(`The page shows nothing at ${point.x}, ${point.y}`);
      }
      fire('pointerdown', points, 1);
    },
    move: (points) => {
      moved = true;
      fire('pointermove', points, 1);
    },
    up: (points) => {
      fire('pointerup', points, 0);
      if (!moved) {
        const [point] = points;
        target?.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: point.x,
            clientY: point.y,
          }),
        );
      }
    },
  };
};

const keyNames: Partial<Record<string, string>> = {
  Space: ' ',
  KeyL: 'l',
  Digit1: '1',
  Digit2: '2',
};

const fireKey = (type: string, code: string, repeat: boolean) => {
  document.body.dispatchEvent(
    new KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      code,
      key: keyNames[code] ?? code,
      repeat,
    }),
  );
};

export const dispatchInput = async (
  input: MeasureInput,
  pointerType: PointerKind,
) => {
  const player: InputPlayer = {
    pointer: (kind, modifier) => createPointer(kind ?? pointerType, modifier),
    wheel: (turn) => {
      const { at, modifier, deltaY } = turn;
      document.elementFromPoint(at.x, at.y)?.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: at.x,
          clientY: at.y,
          deltaY,
          ...holdKey(modifier),
        }),
      );
    },
    key: (key, repeat) => {
      fireKey('keydown', key, repeat);
    },
    keyUp: (key) => {
      fireKey('keyup', key, false);
    },
  };
  await playInput(input, player);
};
