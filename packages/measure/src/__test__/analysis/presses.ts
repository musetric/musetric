import { type PressesRun } from '../pressesRun.js';

const lastMs = 1000;
const playedShare = 0.9;
const pieceGapMs = 2;
const spanSlackMs = 60;

type Span = { fromFrame: number; toFrame: number };

const joinSpans = (spans: readonly Span[], gap: number): Span[] => {
  const joined: Span[] = [];
  for (const { fromFrame, toFrame } of spans) {
    const last = joined.at(-1);
    if (last && Math.abs(last.toFrame - fromFrame) <= gap) {
      last.toFrame = toFrame;
    } else {
      joined.push({ fromFrame, toFrame });
    }
  }
  return joined;
};

const readKept = (run: PressesRun) =>
  run.pieces
    .toSorted((first, second) => first.songStartFrame - second.songStartFrame)
    .map(({ songStartFrame, frameCount, tempo }) => ({
      fromFrame: songStartFrame,
      toFrame: songStartFrame + frameCount * tempo,
    }));

const readSung = (run: PressesRun): Span[] => {
  const sung: Span[] = [];
  let from: number | undefined = undefined;
  for (const { press, frameIndex, toFrame } of run.pressed) {
    if (press === 'record' || press === 'release') {
      from = frameIndex;
      continue;
    }
    if (from !== undefined) {
      sung.push({ fromFrame: from, toFrame: frameIndex });
      from = toFrame;
    }
  }
  return sung;
};

const getPlayedShare = (run: PressesRun) => {
  const last = run.frames.at(-1);
  const from = last && run.frames.find(([at]) => at >= last[0] - lastMs);
  if (!last || !from || last[0] === from[0]) {
    throw new Error('The page drew no frame after the presses: show it');
  }
  return (((last[1] - from[1]) / run.sampleRate) * 1000) / (last[0] - from[0]);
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
      return `${ended.playing ? 'plays' : 'stands'}, ${ended.recording ? 'records' : 'records nothing'}`;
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
  if (ended.playing || ended.recording || ended.take !== 'none') {
    return `${ended.playing ? 'plays' : 'stands'}, the take is ${ended.take}`;
  }
  return getPlayedShare(run) === 0 ? undefined : 'the cursor moves';
};

export const refusesNothing: PressesCheck = ({ refused, ended }) => {
  const told = [...refused, ...(ended.refusal ? [ended.refusal] : [])];
  return told.length === 0 ? undefined : told.join(', ');
};

const formatSpan = (span: Span, sampleRate: number) =>
  `${(span.fromFrame / sampleRate).toFixed(2)} to ${(span.toFrame / sampleRate).toFixed(2)} s`;

export const keepsWhatWasSung: PressesCheck = (run) => {
  const { sampleRate } = run;
  const gap = (pieceGapMs / 1000) * sampleRate;
  const slack = (spanSlackMs / 1000) * sampleRate;
  const kept = joinSpans(readKept(run), gap);
  const sung = joinSpans(readSung(run), gap);
  const right =
    kept.length === sung.length &&
    kept.every(
      (span, index) =>
        Math.abs(span.fromFrame - sung[index].fromFrame) <= slack &&
        Math.abs(span.toFrame - sung[index].toFrame) <= slack,
    );
  const format = (spans: Span[]) =>
    spans.map((span) => formatSpan(span, sampleRate)).join(' and ');
  return right
    ? undefined
    : `the host keeps ${format(kept)}, sung was ${format(sung)}`;
};

export const staysInLoop: PressesCheck = ({ loop, frames }) => {
  if (!loop) {
    return 'no loop is set';
  }
  const outside = frames.filter(
    ([, frameIndex]) =>
      frameIndex < loop.fromFrame || frameIndex > loop.toFrame,
  ).length;
  return outside === 0 ? undefined : `${outside} frames outside the loop`;
};
