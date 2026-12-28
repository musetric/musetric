import { type PlayheadValue } from '@musetric/transport';
import { describe, expect, it } from 'vitest';
import { createPlayhead } from '../playhead.cross.js';
import { playheadChannel } from '../protocol.cross.js';
import { rate, settle } from './player.fixtures.js';

const line: PlayheadValue & { command: number } = {
  command: 0,
  revision: 1,
  frameIndex: rate,
  outputFrame: rate,
  startOutputFrame: 0,
  outputOffset: -0.01,
  rate: 1,
  endFrame: Number.POSITIVE_INFINITY,
};

describe('a stand of the output that is over', () => {
  it('leaves the cursor to the clock of the next output, even when it moved nothing', async () => {
    const channel = new MessageChannel();
    const playhead = createPlayhead(rate, { now: () => 1_300 });
    playhead.connect(channel.port2);
    const { methods } = playheadChannel.outbound(channel.port1);
    methods.publish(line);
    await settle();

    playhead.followGap({ outputFrame: rate / 2, offsetBefore: -0.01 });
    playhead.followGap({
      outputFrame: rate / 2,
      offsetBefore: -0.01,
      offsetAfter: -0.01,
    });
    methods.publish({ ...line, revision: 2, outputOffset: -0.25 });
    await settle();

    expect(playhead.readFrameIndex()).toBe(rate + rate / 20);
    channel.port1.close();
    channel.port2.close();
  });
});
