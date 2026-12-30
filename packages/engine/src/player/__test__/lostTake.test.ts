import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { rate } from './player.fixtures.js';
import { createSeam, flush } from './seam.fixtures.js';

const quantaOfSeconds = (seconds: number) => Math.round((seconds * rate) / 128);
const orders = ['play', 'stop', 'unmute', 'startRecording'];

const open = async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  const lose = () => {
    const from = seam.toWorklet.length;
    const answer = Promise.withResolvers<boolean>();
    const answered = seam.player.holdForAnswer(async () => {
      if (await answer.promise) {
        await seam.player.leaveRoute();
      }
    });
    return {
      readOrders: () =>
        seam.toWorklet.filter(
          (type, index) => index >= from && orders.includes(type),
        ),
      answer: async (stops: boolean) => {
        answer.resolve(stops);
        await seam.run(quantaOfSeconds(0.2));
        return answered;
      },
    };
  };
  return { ...seam, lose };
};

describe('a take at the loss of its output', () => {
  it.each([
    [true, ['stop', 'unmute', 'startRecording', 'play']],
    [false, ['unmute', 'startRecording']],
  ])(
    'begins after the answer when Record was pressed while it was awaited, the song stops: %s',
    async (stops, expected) => {
      const seam = await open();
      await seam.player.play();
      await seam.run(quantaOfSeconds(0.2));
      const loss = seam.lose();
      const recording = seam.player.record(1);
      seam.microphone.open();
      await seam.run(quantaOfSeconds(0.3));
      expect(loss.readOrders()).toEqual([]);
      expect(seam.store.get().take).toBe('none');
      await loss.answer(stops);
      await recording;
      expect(loss.readOrders()).toEqual(expected);
      expect(seam.store.get().take).toBe('recording');
    },
  );

  it('gives way to a Stop pressed after its Record while the answer is awaited', async () => {
    const seam = await open();
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    const loss = seam.lose();
    const recording = seam.player.record(1);
    await seam.player.stop();
    await recording;
    await loss.answer(true);
    expect(loss.readOrders()).toEqual(['stop', 'unmute']);
    expect(seam.store.get().take).toBe('none');
    expect(seam.store.get().session).toBe('idle');
  });

  it('is cancelled while it arms, and the Record pressed after the loss begins', async () => {
    const seam = await open();
    const lost = seam.player.record(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    const loss = seam.lose();
    const next = seam.player.record(1);
    const answered = loss.answer(true);
    await flush();
    seam.microphone.open();
    await lost;
    seam.microphone.open();
    await answered;
    await next;
    expect(loss.readOrders()).toEqual(['unmute', 'startRecording', 'play']);
    expect(seam.host).toEqual(['recording.start']);
    expect(seam.store.get().take).toBe('recording');
  });

  it('is kept, and the next Play waits until it is finished', async () => {
    const seam = await open();
    const recording = seam.player.record(1);
    await flush();
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await recording;
    const loss = seam.lose();
    const playing = seam.player.play();
    await loss.answer(true);
    await playing;
    expect(loss.readOrders()).toEqual(['stop', 'unmute', 'play']);
    expect(seam.host).toEqual(['recording.start', 'recording.finish']);
    expect(seam.store.get().take).toBe('none');
    expect(seam.store.get().session).toBe('playing');
  });

  it('is answered with a Stop before the sound returns when the first Stop fails', async () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const seam = await open();
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    seam.onPostToWorklet('stop', () => {
      throw new Error('the Stop failed');
    });
    const loss = seam.lose();
    await loss.answer(true);
    expect(loss.readOrders()).toEqual(['stop', 'stop', 'unmute']);
    expect(told).toHaveBeenCalled();
    await seam.player.play();
    expect(seam.store.get().session).toBe('playing');
  });
});
