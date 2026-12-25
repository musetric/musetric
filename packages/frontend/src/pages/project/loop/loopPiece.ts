import { type EngineRange } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { getSongFrames } from '../../../engine/enginePosition.js';
import {
  type PieceEdge,
  type PieceModel,
  type PieceMoved,
} from '../piece/pieceModel.js';
import { useSettingsStore } from '../settings/store.js';
import { moveLoop } from './loopActions.js';
import { getLoopEdgePreview, minLoopSeconds } from './loopRange.js';
import { loopView } from './loopView.js';

const moveEdge = (
  range: EngineRange,
  edge: PieceEdge,
  frame: number,
): EngineRange => {
  const songFrames = getSongFrames(engine.store.get());
  const minFrames = minLoopSeconds * engine.opened.sampleRate;
  if (edge === 'to') {
    const toFrame = Math.max(range.fromFrame + minFrames, frame);
    return { ...range, toFrame: Math.round(Math.min(songFrames, toFrame)) };
  }
  const fromFrame = Math.min(range.toFrame - minFrames, frame);
  return { ...range, fromFrame: Math.round(Math.max(0, fromFrame)) };
};

export const moveLoopEdge = (edge: PieceEdge, position: number): PieceMoved => {
  const { range } = engine.store.get();
  if (!range) {
    return { position, limited: false };
  }
  const moved = moveEdge(range, edge, position);
  engine.player.setRange(moved);
  const frame = edge === 'to' ? moved.toFrame : moved.fromFrame;
  return { position: frame, limited: frame !== Math.round(position) };
};

export const playLoopEdge = (edge: PieceEdge) => {
  const { range } = engine.store.get();
  if (range) {
    moveLoop(range, getLoopEdgePreview(range, edge, engine.opened.sampleRate));
  }
};

export const loopPiece: PieceModel = {
  getPiece: () => {
    const { range } = engine.store.get();
    return range && { from: range.fromFrame, to: range.toFrame };
  },
  getView: () => {
    const { startFrame, frameCount } = loopView.getWindow();
    return { from: startFrame, to: startFrame + frameCount };
  },
  subscribe: (listener) => {
    const unsubscribes = [
      engine.position.subscribe(listener),
      engine.store.subscribe((state) => state.range, listener),
      engine.store.subscribe((state) => state.viewWindow, listener),
      useSettingsStore.subscribe((state) => state.visibleTime, listener),
      useSettingsStore.subscribe((state) => state.playheadRatio, listener),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  },
  holdEdge: loopView.hold,
  moveEdge: moveLoopEdge,
  pushView: (edge, share) => {
    loopView.pan(edge === 'to' ? share : -share);
  },
  dropEdge: playLoopEdge,
  leaveEdge: loopView.comeHome,
};
