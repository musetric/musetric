import { type TFunction } from 'i18next';
import { type HandleScale } from './handleScale.js';
import {
  mostDelayMs,
  type TimingDelay,
  type TimingFlow,
} from './useTimingFlow.js';

export const untold = '\u2013';

const delayScale: HandleScale = {
  min: 0,
  max: mostDelayMs,
  ticks: { small: 10, medium: 50, large: 100 },
  labels: [0, 200, 400, 600],
};

export type LaidWaves = {
  delaySeconds: number;
  gapSeconds: number;
  sure: boolean;
};

const getLaidWaves = (delay: TimingDelay): LaidWaves => {
  const { heard, valueMs } = delay;
  return heard
    ? {
        delaySeconds: heard.delaySeconds,
        gapSeconds: heard.gapSeconds,
        sure: heard.sure,
      }
    : { delaySeconds: valueMs / 1000, gapSeconds: 0, sure: false };
};

export type TimingHandleView = {
  scale: HandleScale;
  value: number;
  text: string;
  met: boolean;
  laid: LaidWaves;
  label?: string;
};

export const getTimingHandle = (
  t: TFunction,
  flow: TimingFlow,
  flies: boolean,
): TimingHandleView => {
  const { scene, broken, delay, arriving } = flow;
  const { valueMs, heard } = delay;
  const awaited = scene === 'run' || (arriving && !flies);
  const value = awaited ? 0 : Math.min(mostDelayMs, valueMs);
  const laid = getLaidWaves(delay);
  if (scene === 'ask' || !heard) {
    const text = scene === 'run' || broken ? untold : String(valueMs);
    return { scale: delayScale, value, text, met: false, laid };
  }
  if (scene === 'run') {
    return { scale: delayScale, value, text: untold, met: false, laid };
  }
  const label = t('pages.project.calibration.waves.apart', {
    late: t('pages.project.calibration.milliseconds', {
      value: heard.delayMs,
    }),
  });
  if (arriving) {
    return { scale: delayScale, value, text: untold, met: false, laid, label };
  }
  const mark = heard.sure
    ? { value: heard.delayMs, label: t('pages.project.calibration.measured') }
    : undefined;
  return {
    scale: { ...delayScale, mark },
    value,
    text: String(valueMs),
    met: heard.met,
    laid,
    label,
  };
};
