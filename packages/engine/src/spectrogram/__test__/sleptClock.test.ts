import { describe, expect, it } from 'vitest';
import { createPageTime } from '../../common/pageTime.worker.js';
import { rate } from '../../player/__test__/player.fixtures.js';
import { createThreads } from '../../player/__test__/threads.fixtures.js';
import { createPlayhead } from '../../player/playhead.cross.js';
import { playheadChannel } from '../../player/protocol.cross.js';

const sleptMs = 820;
const frameMs = 16;
const drawnFrames = 8;

describe('the playhead in the worker of the picture', () => {
  it('moves with every frame when the device slept between the starts of the two clocks', async () => {
    let pageMs = 1_800_000_000_000;
    const asked: number[] = [];
    const pageTime = createPageTime(
      () => pageMs + sleptMs,
      (askedAt) => {
        asked.push(askedAt);
      },
    );
    const known = pageTime.whenKnown();
    for (const askedAt of asked) {
      pageTime.tell({ askedAt, pageMs });
    }
    await known;

    const threads = createThreads();
    const { port1, port2 } = threads.link('page', 'worker');
    const playhead = createPlayhead(rate, { now: pageTime.now });
    playhead.connect(port2);
    playheadChannel.outbound(port1).methods.publish({
      command: 1,
      revision: 1,
      frameIndex: 0,
      outputFrame: rate,
      startOutputFrame: 0,
      outputOffset: 1 - pageMs / 1000,
      rate: 1,
      endFrame: Number.POSITIVE_INFINITY,
    });
    threads.pass(1);
    await threads.deliver('worker');

    const drawnMs = Array.from({ length: drawnFrames }, () => {
      const drawn = (playhead.readFrameIndex() / rate) * 1000;
      pageMs += frameMs;
      return Math.round(drawn);
    });

    expect(drawnMs).toEqual(
      Array.from({ length: drawnFrames }, (_, index) => index * frameMs),
    );
  });
});
