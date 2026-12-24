import {
  getPitchHop,
  semitoneOf,
  type SpectrogramSource,
  type TrackKey,
} from '@musetric/spectrogram';
import { type SungPitch } from '../pitchAxis/axis.cross.js';
import { type RecordingSource } from './recordingSource.worker.js';

const readEveryMs = 100;
const mostFrames = 40;
const unsureFrames = 12;

export type SungFrames = {
  readFundamentalFrames: (
    trackKey: TrackKey,
    firstFrame: number,
    frameCount: number,
  ) => Promise<{ values: Float32Array } | undefined>;
};

export type SingerPitchMoment = {
  processor: SungFrames;
  source: SpectrogramSource;
  frameIndex: number;
  liveEnd: number | undefined;
  recording: Pick<RecordingSource, 'liveOctave'>;
};

export type SingerPitch = {
  follow: (moment: SingerPitchMoment) => Promise<void>;
};

export const createSingerPitch = (
  sampleRate: number,
  hear: (sung: SungPitch) => void,
): SingerPitch => {
  const hop = getPitchHop(sampleRate);
  let reading = false;
  let readAt = -Infinity;
  let heardTo = 0;

  const findLast = (moment: SingerPitchMoment): number => {
    const { frameIndex, liveEnd } = moment;
    return liveEnd === undefined
      ? Math.floor(frameIndex / hop)
      : Math.floor(Math.min(frameIndex, liveEnd) / hop) - unsureFrames;
  };

  const read = async (moment: SingerPitchMoment) => {
    const last = findLast(moment);
    const oldest = Math.max(0, last - mostFrames + 1);
    const goesOn = heardTo >= oldest && heardTo <= last;
    const firstFrame = goesOn ? heardTo + 1 : oldest;
    if (firstFrame > last) {
      return;
    }
    const pitch = await moment.processor.readFundamentalFrames(
      'recording',
      firstFrame,
      last - firstFrame + 1,
    );
    heardTo = last;
    if (!pitch) {
      return;
    }
    const semitones = Array.from(pitch.values, (frequency, index) =>
      frequency > 0
        ? semitoneOf(frequency) -
          moment.source.transposeAt((firstFrame + index) * hop)
        : 0,
    );
    if (semitones.some((semitone) => semitone > 0)) {
      hear({
        startSeconds: (firstFrame * hop) / sampleRate,
        stepSeconds: hop / sampleRate,
        semitones,
        takeOctave: moment.recording.liveOctave(),
      });
    }
  };

  return {
    follow: async (moment) => {
      const now = performance.now();
      if (reading || now - readAt < readEveryMs) {
        return;
      }
      reading = true;
      readAt = now;
      try {
        await read(moment);
      } finally {
        reading = false;
      }
    },
  };
};
