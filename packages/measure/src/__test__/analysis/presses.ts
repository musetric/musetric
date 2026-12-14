import { type PressesRun } from '../pressesRun.js';

const lastMs = 1000;
const playedShare = 0.9;
const pieceGapMs = 2;
const spanSlackMs = 60;
// A take keeps the voice sung over the sound already sent at a press.
const longestGlideMs = 300;
// A take outlives its page by 10 s, counted from the page's last word.
const leastWithoutPageMs = 9000;

type Span = { fromFrame: number; toFrame: number };

const joinSpans = (spans: readonly Span[], gap: number): Span[] => {
  const joined: Span[] = [];
  for (const span of spans) {
    const last = joined.at(-1);
    if (last && Math.abs(last.toFrame - span.fromFrame) <= gap) {
      last.toFrame = span.toFrame;
    } else {
      joined.push({ ...span });
    }
  }
  return joined;
};

const readKept = (run: PressesRun): Span[] =>
  run.pieces
    .toSorted((first, second) => first.songStartFrame - second.songStartFrame)
    .map((piece) => ({
      fromFrame: piece.songStartFrame,
      toFrame: piece.songStartFrame + piece.frameCount * piece.tempo,
    }));

const readSung = (run: PressesRun): Span[] => {
  const sung: Span[] = [];
  let from: number | undefined = undefined;
  const steps = run.pressed.filter((step) => step.press !== 'busy');
  for (const [index, step] of steps.entries()) {
    if (step.press === 'record' || step.press === 'release') {
      from = step.frameIndex;
      continue;
    }
    if (from !== undefined) {
      const next = steps.at(index + 1);
      const stood = step.press === 'hold' && next ? next : step;
      sung.push({ fromFrame: from, toFrame: stood.frameIndex });
      from = step.toFrame;
    }
  }
  return sung;
};

const getPlayedShare = (run: PressesRun) => {
  const last = run.frames.at(-1);
  const from = last && run.frames.find((frame) => frame.at >= last.at - lastMs);
  if (!last || !from || last.at === from.at) {
    throw new Error('The page drew no frame after the presses: show it');
  }
  const movedMs = ((last.frameIndex - from.frameIndex) / run.sampleRate) * 1000;
  return movedMs / (last.at - from.at);
};

const describeEnd = (run: PressesRun) => {
  const { playing, recording } = run.ended;
  return `${playing ? 'plays' : 'stands'}, ${recording ? 'records' : 'records nothing'}`;
};

export type PressesCheck = (run: PressesRun) => string | undefined;

export const endsPlaying =
  (recording: boolean): PressesCheck =>
  (run) => {
    const { ended } = run;
    if (ended.player !== 'success') {
      return `the player is ${ended.player}`;
    }
    if (!ended.playing || ended.recording !== recording) {
      return describeEnd(run);
    }
    const share = getPlayedShare(run);
    return run.loop || share >= playedShare
      ? undefined
      : `the cursor went ${Math.round(share * 100)} % of the last second`;
  };

export const endsStanding: PressesCheck = (run) => {
  const { ended } = run;
  if (ended.player !== 'success') {
    return `the player is ${ended.player}`;
  }
  if (ended.playing || ended.recording) {
    return describeEnd(run);
  }
  return getPlayedShare(run) === 0 ? undefined : 'the cursor moves';
};

export const refusesNothing: PressesCheck = (run) => {
  const { refusal } = run.ended;
  const told = [...run.refused, ...(refusal ? [refusal] : [])];
  return told.length === 0 ? undefined : told.join(', ');
};

const formatSpans = (spans: readonly Span[], sampleRate: number) =>
  spans
    .map((span) =>
      [span.fromFrame, span.toFrame]
        .map((frameIndex) => (frameIndex / sampleRate).toFixed(2))
        .join(' to '),
    )
    .join(' s and ');

export const keepsWhatWasSung: PressesCheck = (run) => {
  const { sampleRate } = run;
  const gap = (pieceGapMs / 1000) * sampleRate;
  const slack = (spanSlackMs / 1000) * sampleRate;
  const glide = (longestGlideMs / 1000) * sampleRate;
  const kept = joinSpans(readKept(run), gap);
  const sung = joinSpans(readSung(run), gap);
  const right =
    kept.length === sung.length &&
    kept.every(
      (span, index) =>
        Math.abs(span.fromFrame - sung[index].fromFrame) <= slack &&
        span.toFrame >= sung[index].toFrame - slack &&
        span.toFrame <= sung[index].toFrame + glide,
    );
  return right
    ? undefined
    : `the host keeps ${formatSpans(kept, sampleRate)} s, sung was ${formatSpans(sung, sampleRate)} s`;
};

export const endsWithoutPage: PressesCheck = (run) => {
  const { sampleRate, ended } = run;
  const kept = joinSpans(readKept(run), (pieceGapMs / 1000) * sampleRate);
  const busy = run.pressed.find((step) => step.press === 'busy');
  const [span] = kept;
  if (!busy || !span || kept.length !== 1) {
    return `the host keeps ${kept.length} pieces instead of one`;
  }
  const least = busy.frameIndex + (leastWithoutPageMs / 1000) * sampleRate;
  if (span.toFrame < least) {
    return `the host keeps ${formatSpans(kept, sampleRate)} s`;
  }
  return ended.refusal === undefined || ended.refusal === 'ended'
    ? undefined
    : ended.refusal;
};

export const staysInLoop: PressesCheck = (run) => {
  const { loop, frames } = run;
  if (!loop) {
    return 'no loop is set';
  }
  const outside = frames.filter(
    (frame) =>
      frame.frameIndex < loop.fromFrame || frame.frameIndex > loop.toFrame,
  ).length;
  return outside === 0 ? undefined : `${outside} frames outside the loop`;
};
