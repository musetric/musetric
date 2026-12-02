import { z } from 'zod';
import {
  type InputPointer,
  type MeasureInput,
  playInput,
} from '../measureInput.js';
import { type CdpPage } from './cdp.js';
import { type DeviceKind } from './device.js';

export const measureInputSchema: z.ZodType<MeasureInput> = z.union([
  z.object({
    kind: z.literal('swipe'),
    fromX: z.number(),
    toX: z.number(),
    y: z.number(),
    durationMs: z.number(),
  }),
  z.object({ kind: z.literal('tap'), x: z.number(), y: z.number() }),
]);

const createTouch = (send: CdpPage['send']): InputPointer => ({
  down: async (point) =>
    send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [point],
    }),
  move: async (point) =>
    send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [point],
    }),
  up: async () =>
    send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
});

const createMouse = (send: CdpPage['send']): InputPointer => ({
  down: async (point) =>
    send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...point,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    }),
  move: async (point) =>
    send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      ...point,
      button: 'left',
      buttons: 1,
    }),
  up: async (point) =>
    send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...point,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    }),
});

const pagePointers: Partial<Record<DeviceKind, string>> = {
  mac: 'mouse',
  iphone: 'touch',
};

export const formatPageInput = (kind: DeviceKind) => {
  const pagePointer = pagePointers[kind];
  return pagePointer === undefined
    ? []
    : [
        `Input: page ${pagePointer} events (isTrusted=false), not WebKit's input pipeline; a gesture through the system was not checked.`,
      ];
};

export const createPageInput = (page: CdpPage, kind: DeviceKind) => {
  const pagePointer = pagePointers[kind];
  if (pagePointer !== undefined) {
    return async (input: MeasureInput) => {
      await page.evaluate(
        `musetricMeasure.dispatch(${JSON.stringify(input)}, '${pagePointer}')`,
      );
    };
  }
  const pointer =
    kind === 'android' ? createTouch(page.send) : createMouse(page.send);
  return async (input: MeasureInput) => playInput(input, pointer);
};
