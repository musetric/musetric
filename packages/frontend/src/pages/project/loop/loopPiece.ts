import { type EngineRange } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { type PieceEdge, type PieceModel } from '../piece/pieceModel.js';
import { moveLoop } from './loopActions.js';
import { getLoopEdgePreview, minLoopSeconds } from './loopRange.js';
import { loopView } from './loopView.js';

const moveEdge = (
  range: EngineRange,
  edge: PieceEdge,
  frame: number,
): EngineRange => {
  const { frameCount = 0 } = engine.store.get();
  const minFrames = minLoopSeconds * engine.opened.sampleRate;
  if (edge === 'to') {
    const toFrame = Math.max(range.fromFrame + minFrames, frame);
    return { ...range, toFrame: Math.round(Math.min(frameCount, toFrame)) };
  }
  const fromFrame = Math.min(range.toFrame - minFrames, frame);
  return { ...range, fromFrame: Math.round(Math.max(0, fromFrame)) };
};

export const loopPiece: PieceModel = {
  getPiece: () => {
    const range = loopView.getSeenRange();
    return range && { from: range.fromFrame, to: range.toFrame };
  },
  getView: () => {
    const { startFrame, frameCount } = loopView.getWindow();
    return { from: startFrame, to: startFrame + frameCount };
  },
  subscribe: (listener) => {
    const unsubscribes = [
      engine.store.subscribe((state) => state.range, listener),
      engine.store.subscribe((state) => state.viewWindow, listener),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  },
  moveEdge: (edge, position) => {
    const { range } = engine.store.get();
    if (!range) {
      return { limited: false };
    }
    loopView.stop();
    const moved = moveEdge(range, edge, position);
    engine.player.setRange(moved);
    const frame = edge === 'to' ? moved.toFrame : moved.fromFrame;
    return { limited: frame !== Math.round(position) };
  },
  dropEdge: (edge) => {
    const { range } = engine.store.get();
    if (range) {
      moveLoop(
        range,
        getLoopEdgePreview(range, edge, engine.opened.sampleRate),
      );
    }
  },
  growView: (edge, ratio) => {
    const { frameCount: songFrames = 0 } = engine.store.get();
    const { startFrame, frameCount } = loopView.getWindow();
    const grown = Math.round(
      Math.min(Math.max(songFrames, frameCount), frameCount * ratio),
    );
    loopView.setWindow({
      startFrame: edge === 'to' ? startFrame : startFrame + frameCount - grown,
      frameCount: grown,
    });
  },
};
