import { type PlayheadValue } from './playhead.js';
import { type RangeFrames } from './rangeFrames.js';
import { createRenderHistory } from './renderHistory.js';

const renderHistoryCapacity = 1024;

export type HeardPosition = {
  getFrameIndex: () => number;
  getRenderFrameIndex: () => number;
  getPendingOutputFrameCount: () => number;
  setOutputLatency: (outputLatencyFrameCount: number) => void;
  begin: (frameIndex: number) => void;
  hold: (outputFrame: number, outputFrameCount: number) => void;
  advance: (
    outputFrame: number,
    outputFrameCount: number,
    processedFrameCount: number,
  ) => number;
  refresh: () => void;
  read: (
    value: PlayheadValue,
    revision: number,
    outputOffset: number | undefined,
    frameCount: number,
  ) => void;
};

export const createHeardPosition = (
  getRange: () => RangeFrames | undefined,
): HeardPosition => {
  const history = createRenderHistory(renderHistoryCapacity);
  let frameIndex = 0;
  let renderFrameIndex = 0;
  let runStartFrameIndex = 0;
  let runStartOutputFrame: number | undefined = undefined;
  let nextOutputFrame = 0;
  const heard = { outputFrame: 0, rate: 1 };
  let outputLatencyFrameCount = 0;
  let holding = false;

  const refresh = () => {
    heard.outputFrame = nextOutputFrame - outputLatencyFrameCount;
    const entry = history.find(heard.outputFrame);
    if (entry < 0 || runStartOutputFrame === undefined) {
      frameIndex = runStartFrameIndex;
      heard.outputFrame = runStartOutputFrame ?? heard.outputFrame;
      const first = history.first();
      if (first >= 0) {
        heard.rate = history.rates[first];
      }
      return;
    }
    const songFrame = Math.round(
      history.frameIndices[entry] +
        (heard.outputFrame - history.outputFrames[entry]) *
          history.rates[entry],
    );
    const range = getRange();
    frameIndex = range ? range.songFrame(songFrame) : songFrame;
    heard.rate = history.rates[entry];
  };

  const startQuantum = (outputFrame: number, outputFrameCount: number) => {
    nextOutputFrame = outputFrame + outputFrameCount;
    runStartOutputFrame ??= outputFrame;
  };

  return {
    getFrameIndex: () => frameIndex,
    getRenderFrameIndex: () => renderFrameIndex,
    getPendingOutputFrameCount: () =>
      Math.max(
        0,
        outputLatencyFrameCount -
          (runStartOutputFrame === undefined
            ? 0
            : nextOutputFrame - runStartOutputFrame),
      ),
    setOutputLatency: (nextOutputLatencyFrameCount) => {
      outputLatencyFrameCount = nextOutputLatencyFrameCount;
    },
    begin: (nextFrameIndex) => {
      frameIndex = nextFrameIndex;
      renderFrameIndex = nextFrameIndex;
      runStartFrameIndex = nextFrameIndex;
      runStartOutputFrame = undefined;
      holding = false;
      history.clear();
    },
    hold: (outputFrame, outputFrameCount) => {
      holding = true;
      startQuantum(outputFrame, outputFrameCount);
      history.push(outputFrame, renderFrameIndex, 0);
      refresh();
    },
    advance: (outputFrame, outputFrameCount, processedFrameCount) => {
      holding = false;
      startQuantum(outputFrame, outputFrameCount);
      history.push(
        outputFrame,
        renderFrameIndex,
        processedFrameCount / outputFrameCount,
      );
      const nextFrameIndex = renderFrameIndex + processedFrameCount;
      const range = getRange();
      renderFrameIndex = range
        ? range.songFrame(nextFrameIndex)
        : nextFrameIndex;
      refresh();
      return nextFrameIndex;
    },
    refresh,
    read: (value, revision, outputOffset, frameCount) => {
      const range = getRange();
      value.frameIndex = frameIndex;
      value.revision = revision;
      value.outputFrame = heard.outputFrame;
      value.startOutputFrame = runStartOutputFrame ?? heard.outputFrame;
      value.rate = heard.rate;
      value.outputOffset = outputOffset;
      const endFrame = range?.repeat === 'once' ? range.endFrame : frameCount;
      value.endFrame =
        holding && renderFrameIndex >= frameIndex
          ? Math.min(endFrame, renderFrameIndex)
          : endFrame;
      value.loop = range?.repeat === 'cycle' ? range.range : undefined;
    },
  };
};
