import { type MeasureCall, type PagePointerType } from '../calls.js';
import {
  type InputPointer,
  type MeasureInput,
  playInput,
} from '../measureInput.js';
import { type DeviceKind } from './device.js';
import { type PageLink } from './link.js';

type SendInput = NonNullable<PageLink['sendInput']>;

const createTouch = (send: SendInput): InputPointer => ({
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

const createMouse = (send: SendInput): InputPointer => ({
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

const pagePointers: Partial<Record<DeviceKind, PagePointerType>> = {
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

export type InputPage = {
  link: PageLink;
  callText: (call: MeasureCall) => Promise<string>;
};

export const createPageInput = (page: InputPage, kind: DeviceKind) => {
  const pointerType = pagePointers[kind];
  if (pointerType !== undefined) {
    return async (input: MeasureInput) => {
      await page.callText({ name: 'dispatch', input, pointerType });
    };
  }
  const { sendInput } = page.link;
  if (!sendInput) {
    throw new Error(`The link to the ${kind} plays no input`);
  }
  const pointer =
    kind === 'android' ? createTouch(sendInput) : createMouse(sendInput);
  return async (input: MeasureInput) => playInput(input, pointer);
};
