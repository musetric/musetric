import {
  keepsLine,
  movesPitch,
  narrowsPitch,
  neverHolds,
  plays,
  seeksNowhere,
  zoomsPitch,
  zoomsTime,
} from './analysis/gestureChecks.js';
import {
  createLineBackCase,
  createLineCase,
  drag,
  type GestureCase,
  leftPoint,
  on,
  picturePoint,
  still,
} from './gestureMoves.js';
import { type Gesture } from './gestureRun.js';
import { type InputModifier, type PointerKind } from './measureInput.js';

const wheelZoom = Math.exp(0.6);

const createZoomCases = (
  zoom: { name: string; gesture: Gesture }[],
  ratio: number,
  linePointer: PointerKind,
): GestureCase[] => {
  const [closer, farther] = zoom;
  const held = closer.gesture.action.kind === 'wheel' ? [neverHolds] : still;
  const checks = [...held, plays, keepsLine];
  return [
    { ...closer, checks },
    createLineCase(
      linePointer,
      `The cursor line dragged after it: ${closer.name}`,
      [zoomsTime(ratio)],
    ),
    { ...farther, checks },
    {
      ...createLineBackCase(linePointer),
      name: `The cursor line dragged back after it: ${farther.name}`,
    },
  ];
};

const wheel = (modifier: InputModifier, deltaY: number) =>
  on('picture', { kind: 'wheel', modifier, deltaY, turns: 3 });

const namesPoint = { x: 0.01, y: 0.55 };

export const mouseZoomCases: GestureCase[] = [
  ...createZoomCases(
    [
      { name: 'Shift and the wheel, closer', gesture: wheel('shift', -100) },
      { name: 'Shift and the wheel, farther', gesture: wheel('shift', 100) },
    ],
    wheelZoom,
    'mouse',
  ),
  {
    name: 'Ctrl and the wheel, closer',
    gesture: wheel('ctrl', -100),
    checks: [neverHolds, seeksNowhere, plays, zoomsPitch(wheelZoom)],
  },
  {
    name: 'Ctrl and the wheel, farther',
    gesture: wheel('ctrl', 100),
    checks: [neverHolds, seeksNowhere, plays, movesPitch],
  },
  {
    name: 'The names of the notes dragged up, closer',
    gesture: on(
      'picture',
      drag('mouse', namesPoint, { to: { x: 0.01, y: 0.25 } }),
    ),
    checks: [...still, narrowsPitch],
  },
  {
    name: 'The names of the notes dragged down, farther',
    gesture: on(
      'picture',
      drag('mouse', { x: 0.01, y: 0.25 }, { to: namesPoint }),
    ),
    checks: [...still, movesPitch],
  },
  {
    name: 'A drag with Shift along time',
    gesture: on(
      'picture',
      drag('mouse', leftPoint, { to: picturePoint, modifier: 'shift' }),
    ),
    checks: still,
  },
  {
    name: 'A drag back with Shift along time',
    gesture: on(
      'picture',
      drag('mouse', picturePoint, { to: leftPoint, modifier: 'shift' }),
    ),
    checks: still,
  },
];

const pinch = (along: 'time' | 'pitch', from: number, to: number) =>
  on('picture', { kind: 'pinch', along, from, to });

export const pinchCases: GestureCase[] = [
  ...createZoomCases(
    [
      {
        name: 'A pinch along time, closer',
        gesture: pinch('time', 0.3, 0.6),
      },
      {
        name: 'A pinch along time, farther',
        gesture: pinch('time', 0.6, 0.3),
      },
    ],
    2,
    'touch',
  ),
  {
    name: 'A pinch along the pitches, closer',
    gesture: pinch('pitch', 0.3, 0.6),
    checks: [...still, zoomsPitch(2)],
  },
  {
    name: 'A pinch along the pitches, farther',
    gesture: pinch('pitch', 0.6, 0.3),
    checks: [...still, movesPitch],
  },
];
