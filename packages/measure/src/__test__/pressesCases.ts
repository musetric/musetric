import {
  endsPlaying,
  endsStanding,
  endsWithoutPage,
  keepsWhatWasSung,
  type PressesCheck,
  refusesNothing,
  staysInLoop,
} from './analysis/presses.js';
import { type Press, type Presses } from './pressesRun.js';

const outputRestSeconds = 34;
const gapsMs = [0, 15, 60, 150, 400];
const restGapMs = 40;

type Button = 'play' | 'stop' | 'record';

const fastCases: { name: string; buttons: Button[]; check: PressesCheck }[] = [
  { name: 'Play, Stop', buttons: ['play', 'stop'], check: endsStanding },
  {
    name: 'Play, Stop, Play',
    buttons: ['play', 'stop', 'play'],
    check: endsPlaying(false),
  },
  { name: 'Record, Stop', buttons: ['record', 'stop'], check: endsStanding },
  {
    name: 'Play, Record',
    buttons: ['play', 'record'],
    check: endsPlaying(true),
  },
  {
    name: 'Record, Stop, Record',
    buttons: ['record', 'stop', 'record'],
    check: endsPlaying(true),
  },
];

const pressButtons = (buttons: readonly Button[], gapMs: number): Press[] =>
  buttons.map((press, index) => ({ press, afterMs: index === 0 ? 0 : gapMs }));

export type PressesCase = {
  name: string;
  presses: Presses;
  checks: PressesCheck[];
};

const createFastCases = (startSeconds: number): PressesCase[] =>
  fastCases.flatMap((fast) => [
    ...gapsMs.map((gapMs) => ({
      name: `${fast.name}, ${gapMs} ms apart`,
      presses: {
        startSeconds,
        restSeconds: 0,
        presses: pressButtons(fast.buttons, gapMs),
      },
      checks: [fast.check],
    })),
    {
      name: `${fast.name}, ${restGapMs} ms apart, after ${outputRestSeconds} s of rest`,
      presses: {
        startSeconds,
        restSeconds: outputRestSeconds,
        presses: pressButtons(fast.buttons, restGapMs),
      },
      checks: [fast.check],
    },
  ]);

const createTakeCases = (startSeconds: number): PressesCase[] => [
  {
    name: 'A take held still, held and moved, sought',
    presses: {
      startSeconds,
      restSeconds: 0,
      presses: [
        { press: 'record', afterMs: 0 },
        { press: 'hold', afterMs: 5000 },
        { press: 'release', afterMs: 1200 },
        { press: 'hold', afterMs: 2500 },
        { press: 'seek', afterMs: 100, toSeconds: startSeconds + 15 },
        { press: 'release', afterMs: 1200 },
        { press: 'seek', afterMs: 2500, toSeconds: startSeconds + 30 },
        { press: 'stopRecording', afterMs: 2500 },
      ],
    },
    checks: [refusesNothing, keepsWhatWasSung],
  },
  ...[4, 7, 13].map((seconds) => ({
    name: `A page busy for ${seconds} s in a take`,
    presses: {
      startSeconds,
      restSeconds: 0,
      presses: [
        { press: 'record' as const, afterMs: 0 },
        { press: 'busy' as const, afterMs: 5000, seconds },
        { press: 'stopRecording' as const, afterMs: 3000 },
      ],
    },
    checks:
      seconds > 10 ? [endsWithoutPage] : [refusesNothing, keepsWhatWasSung],
  })),
];

const loopSeconds = 4;
const loopSeeks = [1.5, 3.97, 0, 3.9, -20, 160, 2, 3.5, 0.2, 3.99, -0.01, 4.01];

const createLoopCase = (startSeconds: number): PressesCase => ({
  name: 'Seeks inside a loop, at its edges and past them',
  presses: {
    startSeconds,
    restSeconds: 0,
    loopSeconds,
    presses: [
      { press: 'play', afterMs: 0 },
      ...loopSeeks.map((seconds, index) => ({
        press: 'seek' as const,
        afterMs: index === 0 ? 1500 : 700,
        toSeconds: Math.max(0, startSeconds + seconds),
      })),
    ],
  },
  checks: [endsPlaying(false), staysInLoop],
});

export const createPressesCases = (startSeconds: number): PressesCase[] => [
  ...createFastCases(startSeconds),
  ...createTakeCases(startSeconds),
  createLoopCase(startSeconds),
];
