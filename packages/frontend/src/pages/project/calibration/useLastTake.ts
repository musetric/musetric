import {
  type EngineTrackKey,
  getFittingOutputLatency,
  getSungTakeMove,
  type TakePiece,
} from '@musetric/engine';
import { useEffect, useRef, useState } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { canStartPlayback } from '../buttons/playback.js';
import { useProjectStore } from '../store.js';

const settleMs = 150;
const leastMoveSeconds = 0.005;

const bothVoices: readonly EngineTrackKey[] = ['lead', 'recording'];

const untilStopped: Iterable<readonly EngineTrackKey[]> = {
  [Symbol.iterator]: () => ({
    next: () => ({ done: false, value: bothVoices }),
  }),
};

type Cursor = { projectId?: number; frame: number };

const readCursor = (): Cursor => ({
  projectId: useProjectStore.getState().visitedProjectId,
  frame: engine.position.read(),
});

export type LastTake = {
  piece: TakePiece;
  laterSeconds: number;
  fittingMs?: number;
  tempoRatio: number;
  listening: boolean;
  canListen: boolean;
  listen: () => void;
  stop: () => Promise<void>;
};

type ReadPiece = { takeId: string; piece?: TakePiece };

export const useLastTake = (shown: boolean): LastTake | undefined => {
  const sungTake = useEngineStore((state) =>
    state.range ? undefined : state.sungTake,
  );
  const move = useEngineStore(getSungTakeMove);
  const fitting = useEngineStore((state) =>
    getFittingOutputLatency(state, engine.opened.sampleRate),
  );
  const listening = useEngineStore((state) => state.solo !== undefined);
  const canListen = useEngineStore(canStartPlayback);
  const [read, setRead] = useState<ReadPiece>();
  const cursorRef = useRef<Cursor>(undefined);
  const playedRef = useRef(0);
  const laidRef = useRef(0);
  const takeId = shown ? sungTake?.takeId : undefined;

  const stop = async () => {
    const cursor = cursorRef.current;
    if (cursor === undefined) {
      return;
    }
    cursorRef.current = undefined;
    await engine.player.stop();
    engine.project.putTakeBack();
    if (useProjectStore.getState().visitedProjectId === cursor.projectId) {
      engine.player.seek(cursor.frame, 'player');
    }
  };

  const play = async (piece: TakePiece, id: string, movedFrames: number) => {
    const { startFrame: fromFrame, frameCount } = piece;
    playedRef.current += 1;
    const own = playedRef.current;
    laidRef.current = movedFrames;
    await engine.player.stop();
    if (cursorRef.current === undefined || playedRef.current !== own) {
      return;
    }
    engine.project.layTake(id, movedFrames);
    const range = { fromFrame, toFrame: fromFrame + frameCount };
    await engine.player.playSolo(range, untilStopped);
    if (playedRef.current === own) {
      await stop();
    }
  };

  useEffect(() => {
    if (takeId === undefined) {
      return undefined;
    }
    let left = false;
    void engine.project.readTakePiece(takeId).then((piece) => {
      if (!left) {
        setRead({ takeId, piece });
      }
    });
    return () => {
      left = true;
      void stop();
    };
  }, [takeId]);

  const piece = read?.takeId === takeId ? read?.piece : undefined;

  useEffect(() => {
    if (cursorRef.current === undefined || !piece || !takeId) {
      return undefined;
    }
    if (move === undefined) {
      void stop();
      return undefined;
    }
    const aside = Math.abs(move - laidRef.current);
    if (aside < leastMoveSeconds * engine.opened.sampleRate) {
      return undefined;
    }
    const timeout = window.setTimeout(() => {
      void play(piece, takeId, move);
    }, settleMs);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [move, piece, takeId]);

  if (!piece || !takeId || !sungTake || move === undefined) {
    return undefined;
  }
  return {
    piece,
    laterSeconds: move / engine.opened.sampleRate,
    fittingMs: fitting && (fitting / engine.opened.sampleRate) * 1000,
    tempoRatio: sungTake.tempoRatio,
    listening,
    canListen,
    listen: () => {
      cursorRef.current = readCursor();
      void play(piece, takeId, move);
    },
    stop,
  };
};
