import { expect, it } from 'vitest';
import { initialEngineState } from '../../ownState.js';
import { type EngineState } from '../../state.js';
import {
  getFittingOutputLatency,
  getSungTakeMove,
  isSungSteadily,
  readSungTake,
} from '../sungTake.js';

const rate = 48000;

const play = (patch: Partial<EngineState>): EngineState => ({
  ...initialEngineState,
  latencyDevicePairKey: 'earphones',
  outputCorrectionFrameCount: 0.1 * rate,
  ...patch,
});

it('moves the last take earlier by as much as the output is found later', () => {
  const sungTake = readSungTake(play({ tempoRatio: 0.8 }), 'take');

  const move = getSungTakeMove(
    play({ sungTake, outputCorrectionFrameCount: 0.25 * rate }),
  );

  expect(move).toBeCloseTo(-0.15 * rate * 0.8);
});

it('says nothing of a take that was sung with another output', () => {
  const sungTake = readSungTake(play({}), 'take');

  const move = getSungTakeMove(
    play({ sungTake, latencyDevicePairKey: 'speaker' }),
  );

  expect(move).toBeUndefined();
});

it('takes no number from a take whose output changed its delay', () => {
  const sungTake = readSungTake(play({}), 'take');

  const isSteadyAt = (seconds: number) =>
    isSungSteadily(
      play({ outputCorrectionFrameCount: seconds * rate }),
      sungTake,
      rate,
    );
  expect(isSteadyAt(0.11)).toBe(true);
  expect(isSteadyAt(0.15)).toBe(false);
});

it('names the delay with which the take would lie on the singer', () => {
  const state = play({
    sungTake: readSungTake(play({}), 'take'),
    outputCorrectionFrameCount: 0.2 * rate,
    takeShift: { takeId: 'take', lateSeconds: 0.15 },
  });

  expect(getFittingOutputLatency(state, rate)).toBeCloseTo(0.25 * rate);
  expect(
    getFittingOutputLatency(
      { ...state, takeShift: { takeId: 'another', lateSeconds: 0.15 } },
      rate,
    ),
  ).toBeUndefined();
});
