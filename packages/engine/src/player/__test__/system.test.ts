import { expect, it, onTestFinished } from 'vitest';
import { isPlaying } from '../../state.js';
import { rate } from './player.fixtures.js';
import { createSeam, flush } from './seam.fixtures.js';

type Ack = {
  playing: boolean;
  seconds: number;
  seeks?: number;
  pauses: number;
};

const open = async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  const played: unknown[] = [];
  const play = async () => {
    seam.onPostToWorklet('play', (payload) => {
      played.push(payload);
    });
    await seam.player.play();
    const [last] = played.slice(-1);
    if (!(last instanceof Object) || !('command' in last)) {
      throw new Error('The page sent no Play');
    }
    return last;
  };
  const { command } = await play();
  await seam.run(Math.round((0.2 * rate) / 128));
  const { revision } = seam.seeks.read();
  const tell = async (ack: Ack) => {
    await seam.deliverFromWorklet({
      type: 'setPlaying',
      payload: {
        command,
        playing: ack.playing,
        motion: ack.playing ? 'rolling' : 'stopped',
        frameIndex: ack.seconds * rate,
        revision: revision + (ack.seeks ?? 0),
        pauses: ack.pauses,
      },
    });
  };
  return { ...seam, play, tell };
};

it('follows what the system did while the page slept, and sends nothing back', async () => {
  const seam = await open();
  const sent = seam.toWorklet.length;
  await seam.tell({ playing: false, seconds: 1, pauses: 1 });
  expect(isPlaying(seam.store.get())).toBe(false);
  expect(seam.position.read()).toBe(rate);

  await seam.tell({ playing: true, seconds: 1, pauses: 1 });
  expect(isPlaying(seam.store.get())).toBe(true);

  await seam.tell({ playing: true, seconds: 5, seeks: 1, pauses: 1 });
  expect(seam.seeks.read()).toEqual({
    revision: 1,
    frameIndex: 5 * rate,
    origin: 'system',
  });
  expect(seam.position.read()).toBe(5 * rate);

  await seam.tell({ playing: false, seconds: 6, seeks: 1, pauses: 2 });
  expect(isPlaying(seam.store.get())).toBe(false);
  expect(seam.position.read()).toBe(6 * rate);
  expect(seam.toWorklet).toHaveLength(sent);

  expect(await seam.play()).toMatchObject({ pauses: 2 });
});

it('counts a range as a circle once the system played it', async () => {
  const seam = await open();
  seam.store.update((state) => {
    state.rangeRepeat = 'once';
    state.rangeStopFrame = rate;
  });
  await seam.tell({ playing: true, seconds: 0.5, pauses: 0 });
  expect(seam.store.get().rangeRepeat).toBe('once');
  await seam.tell({ playing: false, seconds: 1, pauses: 1 });
  await seam.tell({ playing: true, seconds: 1, pauses: 1 });
  expect(seam.store.get()).toMatchObject({
    rangeRepeat: 'cycle',
    rangeStopFrame: undefined,
  });
});

it('tells that the output closed until the song plays again', async () => {
  const seam = await open();
  await seam.deliverFromWorklet({ type: 'outputClosed', payload: undefined });
  await seam.tell({ playing: false, seconds: 1, pauses: 1 });
  expect(seam.store.get().outputClosed).toBe(true);
  await seam.tell({ playing: true, seconds: 1, pauses: 1 });
  expect(seam.store.get().outputClosed).toBe(false);
});

it('plays nothing by a Record pressed before the page heard of a pause', async () => {
  const seam = await open();
  await seam.tell({ playing: false, seconds: 1, pauses: 1 });
  const played: unknown[] = [];
  seam.onPostToWorklet('play', (payload) => {
    played.push(payload);
  });
  const recording = seam.player.record(1);
  await seam.tell({ playing: false, seconds: 1, pauses: 2 });
  seam.microphone.open();
  await recording;
  expect(played).toMatchObject([{ pauses: 1 }]);
});

it('plays nothing by a Play pressed before the page heard of a pause', async () => {
  const seam = await open();
  await seam.tell({ playing: false, seconds: 1, pauses: 1 });
  const played = seam.play();
  await seam.tell({ playing: false, seconds: 1, pauses: 2 });
  expect(await played).toMatchObject({ pauses: 1 });
});

const openStopped = async () => {
  const seam = await open();
  await seam.player.stop();
  const sung = seam.hostFrames();
  const refusals: unknown[] = [];
  seam.store.subscribe(
    (state) => state.takeRefusal,
    (refusal) => {
      refusals.push(refusal);
    },
  );
  return {
    ...seam,
    refusals,
    refuseNextPlay: async () =>
      seam.tell({ playing: false, seconds: 1, pauses: -1 }),
    arm: async (recording: Promise<unknown>) => {
      await flush();
      seam.microphone.open();
      await seam.run(Math.round((0.5 * rate) / 128));
      await recording;
    },
    sung: () => seam.hostFrames() - sung,
    rest: () => {
      const { session, take, motion, loopTryPhase } = seam.store.get();
      return { session, take, motion, loopTryPhase };
    },
  };
};

const atRest = {
  session: 'idle',
  take: 'none',
  motion: 'stopped',
  loopTryPhase: undefined,
};

it('ends a Record whose song the system paused before it started', async () => {
  const seam = await openStopped();
  await seam.refuseNextPlay();
  await seam.arm(seam.player.record(1));
  expect(seam.refusals).toEqual(['stopped']);
  expect(seam.toWorklet).toContain('startRecording');
  expect(seam.rest()).toEqual(atRest);
  expect(seam.host).toEqual(['recording.start', 'recording.finish']);
  expect(seam.sung()).toBe(0);
  expect(seam.microphone.closings()).toBe(1);
});

it('ends a try whose song the system paused before it started', async () => {
  const seam = await openStopped();
  seam.player.openLoop({ fromFrame: rate, toFrame: 3 * rate });
  seam.player.lockLoop();
  await seam.run(6);
  await seam.refuseNextPlay();
  await seam.arm(seam.player.recordTry(1));
  await seam.run(Math.round((5 * rate) / 128));
  expect(seam.refusals).toEqual(['stopped']);
  expect(seam.store.get().loopStage).toBe('sing');
  expect(seam.store.get().range).toBeDefined();
  expect(seam.rest()).toEqual(atRest);
  expect(seam.host).toEqual([
    'recording.start',
    'recording.finish',
    'try.drop',
  ]);
  expect(seam.microphone.closings()).toBe(1);
});

it.each(['stop', 'stopRecording'] as const)(
  'rests after %s follows a Record whose song the system paused',
  async (command) => {
    const seam = await openStopped();
    await seam.refuseNextPlay();
    const recording = seam.player.record(1);
    await flush();
    seam.microphone.open();
    await flush();
    const ending = seam.player[command]();
    await seam.run(Math.round((0.5 * rate) / 128));
    await Promise.all([recording, ending]);
    expect(seam.rest()).toEqual(atRest);
    expect(seam.host).toEqual(['recording.start', 'recording.finish']);
  },
);

it('ends a Record whose song the system paused in the batch of its start', async () => {
  const seam = await openStopped();
  await seam.refuseNextPlay();
  seam.onPostToWorklet('play', (payload) => {
    if (!(payload instanceof Object) || !('command' in payload)) {
      throw new Error('The Play carries no command');
    }
    const ack = {
      command: payload.command,
      frameIndex: rate,
      revision: seam.seeks.read().revision,
    };
    void seam.deliverFromWorklet({
      type: 'setPlaying',
      payload: { ...ack, playing: true, motion: 'rolling', pauses: 0 },
    });
    void seam.deliverFromWorklet({
      type: 'setPlaying',
      payload: { ...ack, playing: false, motion: 'stopped', pauses: 1 },
    });
  });
  const settled = seam.player.record(1).then(seam.rest);
  await seam.arm(settled);
  expect(await settled).toEqual(atRest);
  expect(seam.host).toEqual(['recording.start', 'recording.finish']);
});

it('records by the Record after one whose song the system paused', async () => {
  const seam = await openStopped();
  await seam.refuseNextPlay();
  await seam.arm(seam.player.record(1));
  await seam.arm(seam.player.record(1));
  expect(seam.refusals).toEqual(['stopped', undefined]);
  expect(seam.rest()).toEqual({
    ...atRest,
    session: 'taking',
    take: 'recording',
    motion: 'rolling',
  });
  expect(seam.sung()).toBeGreaterThan(0);
});

it('leaves the notice of a take that the engine cut to its own reason', async () => {
  const seam = await openStopped();
  await seam.refuseNextPlay();
  seam.onPostToWorklet('play', () => {
    seam.store.update((state) => {
      state.takeRefusal = 'output';
    });
  });
  await seam.arm(seam.player.record(1));
  expect(seam.rest()).toEqual(atRest);
  expect(seam.refusals).toEqual(['output']);
});

it('tells only of the sound that stopped when the output closes before the take ends', async () => {
  const seam = await openStopped();
  await seam.refuseNextPlay();
  seam.onPostToWorklet('play', () => {
    void seam.deliverFromWorklet({ type: 'outputClosed', payload: undefined });
  });
  await seam.arm(seam.player.record(1));
  expect(seam.rest()).toEqual(atRest);
  expect(seam.store.get().outputClosed).toBe(true);
  expect(seam.refusals).toEqual([]);
});

it('tells only of the sound that stopped when the output closes after the take ended', async () => {
  const seam = await openStopped();
  await seam.refuseNextPlay();
  await seam.arm(seam.player.record(1));
  await seam.deliverFromWorklet({ type: 'outputClosed', payload: undefined });
  expect(seam.store.get().outputClosed).toBe(true);
  expect(seam.refusals).toEqual(['stopped', undefined]);
});

it('plays on when the system plays while a take arms and its microphone fails', async () => {
  const seam = await open();
  await seam.tell({ playing: false, seconds: 1, pauses: 1 });
  const recording = seam.player.record(1);
  await flush();
  expect(seam.store.get().take).toBe('arming');
  await seam.tell({ playing: true, seconds: 1, pauses: 1 });
  expect(seam.store.get().motion).toBe('rolling');
  seam.microphone.fail(new Error('microphone-failed'));
  await expect(recording).rejects.toThrow('microphone-failed');
  expect(seam.store.get().takeRefusal).toBe('unstarted');
  expect(seam.store.get().session).toBe('playing');
  expect(isPlaying(seam.store.get())).toBe(true);
});
