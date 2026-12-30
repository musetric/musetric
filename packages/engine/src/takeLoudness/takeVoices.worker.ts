import {
  type LiveTakeChunk,
  type LiveTakeStart,
} from '../player/protocol.cross.js';
import { type TakeSource } from '../project/takeTracks.worker.js';
import { createLiveLoudness } from './liveLoudness.worker.js';
import { measureTakeLoudness } from './measure.worker.js';
import { createVoiceMeter, type VoiceMeter } from './voiceMeter.es.js';

const liveTellBlocks = 10;

type SungTake = {
  takeId: string;
  sources: TakeSource[];
  sound: string;
};

const listTakes = (sources: readonly TakeSource[]): SungTake[] => {
  const takeIds = new Set(sources.map((source) => source.takeId));
  return [...takeIds].map((takeId) => {
    const own = sources.filter((source) => source.takeId === takeId);
    const sound = own
      .map((source) => `${source.key} ${String(source.frameCount)}`)
      .join(' ');
    return { takeId, sources: own, sound };
  });
};

export type TakeFollowing = {
  sources: readonly TakeSource[];
  signal: AbortSignal;
  onHeard: () => void;
};

export type TakeVoices = {
  follow: (following: TakeFollowing) => void;
  hearLive: (chunk: LiveTakeChunk, take: LiveTakeStart) => void;
  voiceDbOf: (
    take: Pick<TakeSource, 'takeId' | 'gainDb'>,
  ) => number | undefined;
  arePending: () => boolean;
  clear: () => void;
};

type TakeVoice = {
  sound: string;
  ownDb: number | undefined;
};

type LiveVoice = {
  take: LiveTakeStart;
  startFrame: number;
  meter: VoiceMeter;
  heardBlocks: number;
  ownDb?: number;
};

export type CreateTakeVoicesOptions = {
  sampleRate: number;
  onLiveHeard: (ownDb: number) => void;
};

export const createTakeVoices = (
  options: CreateTakeVoicesOptions,
): TakeVoices => {
  const { sampleRate, onLiveHeard } = options;
  const voices = new Map<string, TakeVoice>();
  let live: LiveVoice | undefined = undefined;
  let unheard: SungTake[] = [];
  let reading = new AbortController();
  let followed: AbortSignal = reading.signal;
  let tellHeard: () => void = () => undefined;

  const liveLoudness = createLiveLoudness({
    sampleRate,
    tellBlocks: liveTellBlocks,
    onHeard: (heard) => {
      if (!live || !heard) {
        return;
      }
      const { take, meter, heardBlocks } = live;
      meter.hear(heard.lufs.slice(heardBlocks));
      live.heardBlocks = heard.lufs.length;
      const voiceDb = meter.read();
      if (voiceDb !== undefined) {
        live.ownDb = voiceDb - take.gainDb;
        onLiveHeard(live.ownDb);
      }
    },
  });

  const measure = async (
    take: SungTake,
    signal: AbortSignal,
  ): Promise<number | undefined> => {
    const { sources } = take;
    const meter = createVoiceMeter();
    for (const run of await measureTakeLoudness(sources, sampleRate, signal)) {
      meter.hear(run.lufs);
    }
    const voiceDb = meter.read();
    return voiceDb === undefined ? undefined : voiceDb - sources[0].gainDb;
  };

  const read = async (takes: readonly SungTake[], signal: AbortSignal) => {
    const own = reading.signal;
    for (const take of takes) {
      const ownDb = await measure(take, signal).catch((error: unknown) => {
        if (!signal.aborted) {
          console.error('Failed to measure the voice of a take', error);
        }
        return undefined;
      });
      if (own.aborted || signal.aborted) {
        return;
      }
      voices.set(take.takeId, { sound: take.sound, ownDb });
      unheard = unheard.filter((item) => item !== take);
    }
    tellHeard();
  };

  return {
    follow: (following) => {
      const { sources, signal, onHeard } = following;
      tellHeard = onHeard;
      const next = listTakes(sources).filter(
        (take) => voices.get(take.takeId)?.sound !== take.sound,
      );
      const describe = (list: readonly SungTake[]) =>
        list.map((take) => take.sound).join();
      if (!followed.aborted && describe(next) === describe(unheard)) {
        return;
      }
      reading.abort();
      reading = new AbortController();
      followed = AbortSignal.any([reading.signal, signal]);
      unheard = next;
      if (next.length > 0) {
        void read(next, followed);
      }
    },
    hearLive: (chunk, take) => {
      const { startFrame } = chunk;
      const sung = live?.take.takeId === take.takeId ? live : undefined;
      if (sung?.startFrame !== startFrame) {
        const meter = sung?.meter ?? createVoiceMeter();
        const ownDb = sung?.ownDb;
        live = { take, startFrame, meter, heardBlocks: 0, ownDb };
        liveLoudness.begin(take);
      }
      liveLoudness.hear(chunk);
    },
    voiceDbOf: (take) => {
      const sung = live?.take.takeId === take.takeId ? live : undefined;
      const ownDb = (voices.get(take.takeId) ?? sung)?.ownDb;
      return ownDb === undefined ? undefined : ownDb + take.gainDb;
    },
    arePending: () => unheard.some((take) => !voices.has(take.takeId)),
    clear: () => {
      reading.abort();
      liveLoudness.end();
      voices.clear();
      live = undefined;
      unheard = [];
    },
  };
};
