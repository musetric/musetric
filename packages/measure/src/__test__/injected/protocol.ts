import { type EngineKind, type EngineTapChannel } from '@musetric/engine';
import { type PageHooks } from './hooks.js';

export type ProtocolTraffic = {
  engine: EngineKind;
  commands: number;
  events: number;
  playheadLines: number;
  loopTurns: number;
  underruns: number;
  allocations?: number;
  output?: string;
};

export const watchProtocol = (hooks: PageHooks) => {
  const counts: Record<EngineTapChannel, number> = {
    command: 0,
    event: 0,
    playhead: 0,
  };
  let loopTurns = 0;
  const unsubscribe = hooks.listenProtocol((entry) => {
    counts[entry.channel] += 1;
    if (entry.channel === 'event' && entry.type === 'loopTurned') {
      loopTurns += 1;
    }
  });
  return async (): Promise<ProtocolTraffic> => {
    unsubscribe();
    const { underruns, allocations, output } = await hooks.measure({});
    return {
      engine: hooks.engine.opened.engine,
      commands: counts.command,
      events: counts.event,
      playheadLines: counts.playhead,
      loopTurns,
      underruns,
      allocations,
      output,
    };
  };
};
