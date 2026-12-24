import { createPlainSource, frequencyOf } from '@musetric/spectrogram';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SungPitch } from '../../pitchAxis/axis.cross.js';
import { createSingerPitch, type SungFrames } from '../singerPitch.worker.js';

const sampleRate = 48000;
const hop = 240;
const takeShift = -12;
const takeOctave = -1;

const openVoice = (semitone: number) => {
  const heard: SungPitch[] = [];
  const asked: number[][] = [];
  const readFundamentalFrames: SungFrames['readFundamentalFrames'] = async (
    _key,
    firstFrame,
    frameCount,
  ) => {
    asked.push([firstFrame, firstFrame + frameCount - 1]);
    return Promise.resolve({
      values: new Float32Array(frameCount).fill(
        semitone > 0 ? frequencyOf(semitone) : 0,
      ),
    });
  };
  const singer = createSingerPitch(sampleRate, (sung) => {
    heard.push(sung);
  });
  const source = {
    ...createPlainSource(new Float32Array()),
    transposeAt: () => takeShift,
  };
  const follow = async (frame: number, liveFrame?: number) => {
    await singer.follow({
      processor: { readFundamentalFrames },
      source,
      frameIndex: frame * hop,
      liveEnd: liveFrame === undefined ? undefined : liveFrame * hop,
      recording: {
        liveOctave: () => (liveFrame === undefined ? undefined : takeOctave),
      },
    });
  };
  return { heard, asked, follow };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('The pitch of the singer at the cursor', () => {
  it('is read ten times a second, each frame once', async () => {
    const { asked, follow } = openVoice(60);
    for (let frame = 1000; frame < 1060; frame += 4) {
      await follow(frame);
      vi.advanceTimersByTime(20);
    }
    expect(asked).toEqual([
      [961, 1000],
      [1001, 1020],
      [1021, 1040],
    ]);
  });

  it('is taken a moment behind the end of the take that is written', async () => {
    const { asked, follow } = openVoice(60);
    await follow(1000, 980);
    expect(asked).toEqual([[929, 968]]);
  });

  it('is read anew after a seek', async () => {
    const { asked, follow } = openVoice(60);
    await follow(1000);
    vi.advanceTimersByTime(200);
    await follow(300);
    expect(asked[1]).toEqual([261, 300]);
  });

  it('is given where the notes of the song stand, without the shift of the take', async () => {
    const { heard, follow } = openVoice(48);
    await follow(1000);
    expect(heard).toHaveLength(1);
    expect(heard[0].startSeconds).toBeCloseTo(961 * 0.005);
    expect(heard[0].semitones[0]).toBeCloseTo(60, 3);
  });

  it('comes with the octave of the take that is written', async () => {
    const { heard, follow } = openVoice(48);
    await follow(1000);
    vi.advanceTimersByTime(200);
    await follow(1040, 1040);
    expect(heard.map((sung) => sung.takeOctave)).toEqual([
      undefined,
      takeOctave,
    ]);
  });

  it('says nothing while nobody sings', async () => {
    const { heard, asked, follow } = openVoice(0);
    await follow(1000);
    expect(asked).toHaveLength(1);
    expect(heard).toHaveLength(0);
  });
});
