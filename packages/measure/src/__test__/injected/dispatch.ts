import { type PagePointerType } from '../calls.js';
import {
  type InputPoint,
  type MeasureInput,
  playInput,
} from '../measureInput.js';

export const dispatchInput = async (
  input: MeasureInput,
  pointerType: PagePointerType,
) => {
  let target: Element | undefined = undefined;
  let moved = false;
  const fire = (type: string, point: InputPoint, buttons: number) => {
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
      }),
    );
  };
  await playInput(input, {
    down: (point) => {
      target = document.elementFromPoint(point.x, point.y) ?? undefined;
      if (!target) {
        throw new Error(`The page shows nothing at ${point.x}, ${point.y}`);
      }
      fire('pointerdown', point, 1);
    },
    move: (point) => {
      moved = true;
      fire('pointermove', point, 1);
    },
    up: (point) => {
      fire('pointerup', point, 0);
      if (!moved) {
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
  });
};
