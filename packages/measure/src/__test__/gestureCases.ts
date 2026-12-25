import {
  glides,
  glidesAsUnpressed,
  goesOn,
  holds,
  jumpsBy,
  keepsLine,
  movesByPicture,
  movesBySong,
  movesPitch,
  movesTo,
  neverHolds,
  plays,
  returnsPitch,
  seeksBeforeWord,
  seeksNowhere,
  setsLoopOverWords,
  setsNoLoop,
  soundsWhereGlideStops,
  standsWhereGlideStops,
  staysSilent,
  stops,
  switchesAtOnce,
} from './analysis/gestureChecks.js';
import {
  keepsLeastLoop,
  movesLoopStart,
  opensLoopAtStart,
  staysInLoop,
} from './analysis/loopChecks.js';
import {
  clickMs,
  createLineBackCase,
  createLineCase,
  drag,
  flick,
  type GestureCase,
  grabMs,
  leftPoint,
  lockPx,
  on,
  picturePoint,
  still,
  zero,
} from './gestureMoves.js';
import { type GesturePress } from './gestureRun.js';
import { mouseZoomCases, pinchCases } from './gestureZoomCases.js';
import { type PointerKind } from './measureInput.js';

const glidePressMs = 150;
const comeBackMs = 7000;

const createGlidePressCases = (
  pointer: PointerKind,
  by: GesturePress['by'],
): GestureCase[] => {
  const press = { by, afterMs: glidePressMs };
  const how = by === 'space' ? 'Space pressed' : 'tapped';
  return [
    {
      name: `Stop ${how} while the spectrogram glides`,
      gesture: { ...on('picture', flick(pointer)), press },
      checks: [
        switchesAtOnce(false),
        staysSilent,
        glidesAsUnpressed,
        standsWhereGlideStops,
      ],
    },
    {
      name: `Play ${how} while the spectrogram glides`,
      gesture: { ...on('picture', flick(pointer)), stopped: true, press },
      checks: [
        switchesAtOnce(true),
        glidesAsUnpressed,
        soundsWhereGlideStops,
        goesOn,
      ],
    },
  ];
};

const createPictureCases = (pointer: PointerKind): GestureCase[] => [
  {
    name: 'A still press on the spectrogram',
    gesture: on('picture', drag(pointer, picturePoint, { stillMs: 800 })),
    checks: still,
  },
  {
    name: 'The spectrogram dragged ahead',
    gesture: on('picture', drag(pointer, picturePoint, { to: leftPoint })),
    checks: [holds, movesByPicture(0.25, lockPx), goesOn, keepsLine],
  },
  {
    name: 'The spectrogram dragged back',
    gesture: on('picture', drag(pointer, leftPoint, { to: picturePoint })),
    checks: [holds, movesByPicture(-0.25, lockPx), goesOn],
  },
  {
    name: 'The spectrogram flicked ahead',
    gesture: on('picture', flick(pointer)),
    checks: [glides, goesOn],
    unpressedGlide: true,
  },
  ...createGlidePressCases(pointer, 'button'),
  {
    name: 'The spectrogram dragged across the pitches',
    gesture: on(
      'picture',
      drag(pointer, picturePoint, { to: { x: 0.7, y: 0.55 } }),
    ),
    checks: [...still, movesPitch],
  },
  {
    name: 'The spectrogram dragged back across the pitches',
    gesture: on(
      'picture',
      drag(pointer, { x: 0.7, y: 0.55 }, { to: picturePoint }),
    ),
    checks: [...still, movesPitch],
  },
  {
    name: 'The spectrogram dragged across the pitches and left alone',
    gesture: {
      ...on(
        'picture',
        drag(pointer, picturePoint, { to: { x: 0.7, y: 0.55 } }),
      ),
      aloneMs: comeBackMs,
    },
    checks: [...still, returnsPitch],
  },
  {
    name: 'A press on a button over the spectrogram, let go beside it',
    gesture: on(
      'control',
      drag(pointer, { x: 0.5, y: 0.5 }, { to: { x: 0.5, y: 3 }, stillMs: 200 }),
    ),
    checks: [neverHolds, seeksNowhere, plays],
  },
];

const createBarCases = (
  pointer: PointerKind,
  place: 'bar' | 'tracks',
): GestureCase[] => {
  const name = place === 'bar' ? 'the progress bar' : 'the tracks';
  if (pointer === 'mouse') {
    return [
      {
        name: `A click on ${name}`,
        gesture: on(
          place,
          drag(pointer, { x: 0.25, y: 0.5 }, { stillMs: clickMs, stayMs: 0 }),
        ),
        checks: [movesTo(0.25), goesOn],
      },
      {
        name: `A drag on ${name}`,
        gesture: on(
          place,
          drag(pointer, { x: 0.3, y: 0.5 }, { to: { x: 0.6, y: 0.5 } }),
        ),
        checks: [holds, movesTo(0.6), goesOn],
      },
    ];
  }
  return [
    {
      name: `A tap on ${name}`,
      gesture: on(
        place,
        drag(pointer, { x: 0.7, y: 0.5 }, { stillMs: 200, stayMs: 0 }),
      ),
      checks: [...still, seeksNowhere],
    },
    {
      name: `A drag on ${name}`,
      gesture: on(
        place,
        drag(pointer, { x: 0.4, y: 0.5 }, { to: { x: 0.6, y: 0.5 } }),
      ),
      checks: [holds, movesBySong(0.2, lockPx), goesOn],
    },
  ];
};

const scrollMs = 200;

const createWordCases = (pointer: PointerKind): GestureCase[] => [
  {
    name: 'A tap on a word',
    gesture: on(
      'word',
      drag(pointer, { x: 0.5, y: 0.5 }, { stillMs: clickMs, stayMs: 0 }),
    ),
    checks: [neverHolds, seeksBeforeWord, plays],
  },
  {
    name: 'A tap on a word while the lyrics scroll to the next line',
    gesture: on(
      'wordAtLineEnd',
      drag(pointer, { x: 0.5, y: 0.5 }, { stillMs: scrollMs, stayMs: 0 }),
    ),
    checks: [neverHolds, seeksBeforeWord, plays],
  },
  {
    name: 'A tap on a word outside the loop',
    gesture: on(
      'wordOutsideLoop',
      drag(pointer, { x: 0.5, y: 0.5 }, { stillMs: clickMs, stayMs: 0 }),
      true,
    ),
    checks: [neverHolds, setsLoopOverWords],
  },
  {
    name: 'A drag over the words of a line',
    gesture: on(
      'wordsOfLine',
      drag(pointer, zero, {
        to: { x: 1, y: 1 },
        stillMs: pointer === 'touch' ? grabMs : 0,
      }),
    ),
    checks: [setsLoopOverWords],
  },
];

const createEdgeUnderLineCase = (
  pointer: PointerKind,
  name: string,
  stillMs: number,
): GestureCase => ({
  name,
  gesture: on(
    'loopStart',
    drag(pointer, { x: 0, y: 0.5 }, { to: { x: 0.1, y: 0.5 }, stillMs }),
    true,
  ),
  checks: [neverHolds, movesLoopStart],
});

const createLoopCases = (pointer: PointerKind): GestureCase[] => [
  ...[leftPoint, { x: 0.95, y: 0.35 }].map((to) => ({
    name: `The spectrogram dragged ${to === leftPoint ? 'ahead' : 'back'} in a loop`,
    gesture: on('picture', drag(pointer, picturePoint, { to }), true),
    checks: [holds, staysInLoop, plays],
  })),
  {
    name: 'The tracks dragged in a loop',
    gesture: on(
      'tracks',
      drag(pointer, { x: 0.4, y: 0.5 }, { to: { x: 0.55, y: 0.5 } }),
      true,
    ),
    checks: [holds, staysInLoop, plays],
  },
  {
    name: "The loop's end dragged onto its start on the bar",
    gesture: on(
      'loopEnd',
      drag(pointer, { x: 0, y: 0.5 }, { to: { x: -1, y: 0.5 } }),
      true,
    ),
    checks: [keepsLeastLoop],
  },
  createEdgeUnderLineCase(
    pointer,
    "The loop's start dragged from under the cursor line",
    0,
  ),
];

const key = (
  name: 'Space' | 'ArrowLeft' | 'ArrowRight' | 'KeyL',
  repeats = 0,
) => on('picture', { kind: 'key', key: name, repeats });

const keyCases: GestureCase[] = [
  {
    name: 'Space held down',
    gesture: key('Space', 3),
    checks: [neverHolds, stops],
  },
  {
    name: 'The right arrow',
    gesture: key('ArrowRight'),
    checks: [neverHolds, jumpsBy(5), plays],
  },
  {
    name: 'The left arrow',
    gesture: key('ArrowLeft'),
    checks: [neverHolds, jumpsBy(-5), plays],
  },
  {
    name: 'The key of the loop',
    gesture: key('KeyL'),
    checks: [neverHolds, opensLoopAtStart, plays],
  },
];

const fingerCases: GestureCase[] = [
  {
    name: 'A finger that drags from the foot of the progress bar',
    gesture: on(
      'bar',
      drag('touch', { x: 0.4, y: 0.9 }, { to: { x: 0.6, y: 0.9 } }),
    ),
    checks: [holds, movesBySong(0.2, lockPx), goesOn],
  },
  {
    name: 'A finger that drags from beside a button over the spectrogram',
    gesture: on(
      'control',
      drag('touch', { x: 1.07, y: 0.5 }, { to: { x: 1.07, y: 4 } }),
    ),
    checks: [...still, movesPitch],
  },
  createEdgeUnderLineCase(
    'touch',
    "A finger that rests on the loop's start under the cursor line, then drags it",
    grabMs,
  ),
  {
    name: 'A finger that moves at once on the cursor line',
    gesture: on(
      'line',
      drag('touch', { x: 0, y: 0.3 }, { to: { x: 0.2, y: 0.3 } }),
    ),
    checks: [holds, movesByPicture(-0.2, lockPx), goesOn, keepsLine],
  },
  {
    name: 'A finger that moves at once over words',
    gesture: on('wordsOfLine', drag('touch', zero, { to: { x: 1, y: 1 } })),
    checks: [setsNoLoop, neverHolds, plays],
  },
];

const createPointerCases = (pointer: PointerKind): GestureCase[] =>
  [
    createLineCase(pointer, 'The cursor line dragged', []),
    createLineBackCase(pointer),
    ...createPictureCases(pointer),
    ...createBarCases(pointer, 'bar'),
    ...createBarCases(pointer, 'tracks'),
    ...createWordCases(pointer),
    ...createLoopCases(pointer),
  ].map((gestureCase) => ({
    ...gestureCase,
    name: `${gestureCase.name}, by ${pointer === 'mouse' ? 'the mouse' : 'a finger'}`,
  }));

export type GestureDevice = { pointers: PointerKind[]; pinches: boolean };

export const createGestureCases = (device: GestureDevice): GestureCase[] => [
  ...device.pointers.flatMap(createPointerCases),
  ...(device.pointers.includes('mouse') ? mouseZoomCases : []),
  ...(device.pointers.includes('touch') ? fingerCases : []),
  ...(device.pinches ? pinchCases : []),
  ...keyCases,
  ...createGlidePressCases(device.pointers[0], 'space'),
];
