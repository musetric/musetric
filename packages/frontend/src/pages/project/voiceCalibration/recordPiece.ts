import { type api } from '@musetric/api';
import { leastFarSeconds, type SongPiece } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { getLoopTryPlan } from '../loop/loopTryPlan.js';

export type RecordedSong = {
  projectId: number;
  subtitle: readonly api.subtitle.Segment[];
};

export const recordPiece = async (
  song: RecordedSong,
  piece: SongPiece,
  withoutSong: boolean,
): Promise<void> => {
  const { projectId, subtitle } = song;
  const { sampleRate } = engine.opened;
  const plan = getLoopTryPlan({ ...engine.store.get(), subtitle, sampleRate });
  if (!plan) {
    return;
  }
  const farSeconds = piece.fromSeconds + leastFarSeconds;
  const farFrame = Math.round(farSeconds * sampleRate);
  try {
    await engine.player.recordTry(projectId, {
      ...plan,
      sungFrame: Math.min(plan.sungFrame, farFrame),
      withoutSong,
    });
  } catch (error) {
    console.error('The piece was not recorded', error);
  }
};
