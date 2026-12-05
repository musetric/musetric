import { extrapolatePlayhead, type PlayheadValue } from '@musetric/transport';
import { describe, expect, it } from 'vitest';
import { type EngineRange } from '../../protocol.cross.js';
import { playheadChannel } from '../protocol.cross.js';
import { blockSize, createHarness, rate, settle } from './player.fixtures.js';

const inputLatency = 384;
const roundTrip = 896;

const loop: EngineRange = {
  fromFrame: 1.25 * rate,
  toFrame: 3.25 * rate,
};
const loopLength = loop.toFrame - loop.fromFrame;

describe('the playhead of a loop', () => {
  it.each([1, 0.8, 1.25])(
    'extrapolates the playhead across the turn of a loop to where the core puts it at tempo %f',
    async (tempo) => {
      const playhead = new MessageChannel();
      const lines: PlayheadValue[] = [];
      playheadChannel.inbound(playhead.port2).bindHandlers({
        publish: (line) => {
          lines.push(line);
        },
      });
      const harness = await createHarness([], [playhead.port1]);
      harness.player.methods.setTempoRatio({ tempoRatio: tempo });
      harness.player.methods.setOutputClock({ outputOffset: 0 });
      harness.player.methods.setRange({
        command: 0,
        range: loop,
        repeat: 'cycle',
      });
      harness.player.methods.seek({
        command: 0,
        frameIndex: loop.fromFrame,
        revision: 1,
      });
      harness.player.methods.play({
        command: 0,
        revision: 1,
        pauses: 0,
        latencyFrameCount: roundTrip,
        inputLatencyFrameCount: inputLatency,
      });
      await settle();
      const blocks = Math.ceil((3 * loopLength) / tempo / blockSize);
      for (let block = 0; block < blocks; block += 1) {
        harness.process(new Float32Array(blockSize));
      }
      await settle();
      playhead.port2.close();
      const heard = lines.filter(
        (line) =>
          line.rate > 0 &&
          line.loop !== undefined &&
          line.outputFrame > line.startOutputFrame,
      );
      let turns = 0;
      for (let index = 1; index < heard.length; index += 1) {
        const from = heard[index - 1];
        const to = heard[index];
        if (to.frameIndex < from.frameIndex) {
          turns += 1;
        }
        const elapsed = to.outputFrame - from.outputFrame;
        const shown = extrapolatePlayhead(
          from,
          (to.outputFrame / rate) * 1000,
          rate,
        );
        const apart = Math.abs(shown - to.frameIndex) % loopLength;
        expect(shown).toBeGreaterThanOrEqual(loop.fromFrame);
        expect(shown).toBeLessThanOrEqual(loop.toFrame);
        expect(Math.min(apart, loopLength - apart)).toBeLessThanOrEqual(
          1 + Math.abs(from.rate - tempo) * elapsed,
        );
      }
      expect(turns).toBeGreaterThanOrEqual(2);
    },
  );
});
