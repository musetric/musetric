import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { readEpochMs } from '../common/epochTime.cross.js';
import { type OutputDelay } from './outputDelay.js';
import { type Playhead, type SoundGap } from './playhead.cross.js';

export type OutputGap = {
  follow: () => void;
  confirm: (sequence: number, outputFrame: number) => void;
  cancel: () => void;
  settle: () => void;
};

export type CreateOutputGapOptions = {
  outputClock: EngineOutputClock;
  outputDelay: OutputDelay;
  playhead: Playhead;
  sampleRate: number;
  onSoundGap: (gap: SoundGap) => void;
  verifyResume?: (sequence: number) => void;
  readRevision: () => number;
};

export const createOutputGap = (options: CreateOutputGapOptions): OutputGap => {
  const { outputClock, outputDelay, playhead, sampleRate } = options;
  let standing: SoundGap | undefined = undefined;
  let atStand = false;
  let sequence = 0;
  let awaiting = false;
  let revision = 0;
  let confirmedFrame: number | undefined = undefined;
  const tell = (gap: SoundGap) => {
    playhead.followGap(gap);
    options.onSoundGap(gap);
  };
  const observeStand = (standsAt: number, offset: number) => {
    if (!atStand) {
      atStand = true;
      sequence += 1;
      awaiting = false;
      confirmedFrame = undefined;
    }
    if (!standing) {
      standing = { outputFrame: standsAt * sampleRate, offsetBefore: offset };
      tell(standing);
    }
  };
  const finishStand = (gap: SoundGap, offset: number) => {
    tell({ ...gap, offsetAfter: offset });
    standing = undefined;
    awaiting = false;
    confirmedFrame = undefined;
  };
  const followResume = (gap: SoundGap, offset: number) => {
    if (atStand) {
      atStand = false;
      awaiting = false;
      confirmedFrame = undefined;
    }
    if (!options.verifyResume) {
      finishStand(gap, offset);
      return;
    }
    const currentRevision = options.readRevision();
    if (awaiting && revision !== currentRevision) {
      awaiting = false;
      confirmedFrame = undefined;
    }
    if (!awaiting) {
      awaiting = true;
      revision = currentRevision;
      sequence += 1;
      options.verifyResume(sequence);
    }
    if (confirmedFrame === undefined) return;
    const heardFrame = (readEpochMs() / 1000 + offset) * sampleRate;
    const line = playhead.read();
    if (
      heardFrame < confirmedFrame ||
      line.revision !== currentRevision ||
      line.outputFrame < confirmedFrame ||
      line.rate <= 0
    )
      return;
    finishStand(gap, offset);
  };
  return {
    cancel: () => {
      sequence += 1;
      awaiting = false;
      confirmedFrame = undefined;
    },
    confirm: (answer, outputFrame) => {
      if (
        !standing ||
        atStand ||
        !awaiting ||
        answer !== sequence ||
        revision !== options.readRevision()
      )
        return;
      confirmedFrame = outputFrame;
    },
    settle: () => {
      const standsAt = outputClock.readStand();
      const offset = outputDelay.readOffset();
      if (standing && standsAt === undefined && offset !== undefined) {
        finishStand(standing, offset);
      }
    },
    follow: () => {
      const standsAt = outputClock.readStand();
      const offset = outputDelay.readOffset();
      if (offset === undefined) return;
      if (standsAt !== undefined) {
        observeStand(standsAt, offset);
      } else if (standing) {
        followResume(standing, offset);
      }
    },
  };
};
