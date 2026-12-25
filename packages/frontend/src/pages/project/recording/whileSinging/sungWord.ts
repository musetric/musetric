import { type api } from '@musetric/api';
import {
  type HeardRun,
  hearLeadUnder,
  isOverloaded,
  judgeTakeLoudness,
  latestOf,
} from '@musetric/engine';

const farDb = 10;
const mendedDb = 8;
const latestMendedDb = 6;
const latestBlocks = 100;
const leastTimes = 2;
const audibleChangeDb = 2;

export type Singer = {
  lead: api.leadLoudness.get.Response;
  wantedDb: number;
};

const findOffsetDb = (run: HeardRun, singer: Singer): number | undefined => {
  const { lead, wantedDb } = singer;
  const { kind, offset } = judgeTakeLoudness(
    hearLeadUnder([run], lead, wantedDb),
  );
  return kind === 'none' ? undefined : offset?.offsetDb;
};

const findFarDb = (
  run: HeardRun,
  singer: Singer,
  said: boolean,
): number | undefined => {
  const offsetDb = findOffsetDb(run, singer);
  if (
    offsetDb === undefined ||
    Math.abs(offsetDb) < (said ? mendedDb : farDb)
  ) {
    return undefined;
  }
  const latestDb = findOffsetDb(latestOf(run, latestBlocks), singer);
  const mended =
    latestDb !== undefined && latestDb * Math.sign(offsetDb) < latestMendedDb;
  return mended ? undefined : offsetDb;
};

export type SungWord = { kind: 'broken' } | { kind: 'far'; offsetDb: number };

export type Singing = {
  run?: HeardRun;
  farTimes: number;
  word?: SungWord;
};

export type SungInto = {
  gainDb: number;
  singer?: Singer;
};

export const hearSinging = (
  before: Singing,
  run: HeardRun | undefined,
  into: SungInto,
): Singing => {
  if (!run) {
    return { farTimes: 0 };
  }
  const { word, farTimes } = before;
  const { gainDb, singer } = into;
  const broken = word?.kind === 'broken' ? word : undefined;
  const latest = latestOf(run, latestBlocks);
  if (isOverloaded([latest], gainDb, broken && 1)) {
    return { run, farTimes: 0, word: broken ?? { kind: 'broken' } };
  }
  const said = word?.kind === 'far' ? word : undefined;
  const offsetDb = singer && findFarDb(run, singer, said !== undefined);
  if (offsetDb === undefined) {
    return { run, farTimes: 0 };
  }
  if (!said && farTimes + 1 < leastTimes) {
    return { run, farTimes: farTimes + 1 };
  }
  const same = said && Math.abs(offsetDb - said.offsetDb) < audibleChangeDb;
  return {
    run,
    farTimes: farTimes + 1,
    word: same ? said : { kind: 'far', offsetDb },
  };
};
