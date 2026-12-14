import { type MeasureCall } from '../calls.js';
import {
  type InputKey,
  type InputModifier,
  type InputPlayer,
  type InputPoint,
  type InputPointer,
  type MeasureInput,
  playInput,
  type PointerKind,
} from '../measureInput.js';
import { type DeviceKind } from './device.js';
import { type PageLink } from './link.js';

const modifierBits: Record<InputModifier, number> = { ctrl: 2, shift: 8 };

const toBits = (modifier: InputModifier | undefined) =>
  modifier === undefined ? 0 : modifierBits[modifier];

type SendInput = NonNullable<PageLink['sendInput']>;

const createTouch = (send: SendInput): InputPointer => {
  const touch = async (type: string, points: InputPoint[]) =>
    send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((point, id) => ({ ...point, id })),
    });
  return {
    down: async (points) => touch('touchStart', points),
    move: async (points) => touch('touchMove', points),
    up: async () => touch('touchEnd', []),
  };
};

const createMouse = (send: SendInput, modifiers: number): InputPointer => {
  const mouse = async (points: InputPoint[], state: object) =>
    send('Input.dispatchMouseEvent', {
      ...points[0],
      button: 'left',
      modifiers,
      ...state,
    });
  return {
    down: async (points) =>
      mouse(points, { type: 'mousePressed', buttons: 1, clickCount: 1 }),
    move: async (points) => mouse(points, { type: 'mouseMoved', buttons: 1 }),
    up: async (points) =>
      mouse(points, { type: 'mouseReleased', buttons: 0, clickCount: 1 }),
  };
};

const keyCodes: Record<InputKey, { key: string; code: number }> = {
  Space: { key: ' ', code: 32 },
  ArrowLeft: { key: 'ArrowLeft', code: 37 },
  ArrowRight: { key: 'ArrowRight', code: 39 },
  KeyL: { key: 'l', code: 76 },
  Digit1: { key: '1', code: 49 },
  Digit2: { key: '2', code: 50 },
};

const createPlayer = (
  send: SendInput,
  devicePointer: PointerKind,
): InputPlayer => {
  const pressKey = async (type: string, key: InputKey, autoRepeat: boolean) =>
    send('Input.dispatchKeyEvent', {
      type,
      code: key,
      key: keyCodes[key].key,
      windowsVirtualKeyCode: keyCodes[key].code,
      autoRepeat,
    });
  return {
    pointer: (kind, modifier) =>
      (kind ?? devicePointer) === 'touch'
        ? createTouch(send)
        : createMouse(send, toBits(modifier)),
    wheel: async (turn) =>
      send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        ...turn.at,
        deltaX: 0,
        deltaY: turn.deltaY,
        modifiers: toBits(turn.modifier),
      }),
    key: async (key, repeat) => pressKey('rawKeyDown', key, repeat),
    keyUp: async (key) => pressKey('keyUp', key, false),
  };
};

const pagePointers: Partial<Record<DeviceKind, PointerKind>> = {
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
  const player = createPlayer(
    sendInput,
    kind === 'android' ? 'touch' : 'mouse',
  );
  return async (input: MeasureInput) => playInput(input, player);
};
