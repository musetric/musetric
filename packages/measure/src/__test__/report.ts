import { stemTypes } from '@musetric/audio/es';
import { type CursorResult } from './analysis/cursor.js';
import { type DelayResult, type NewestAudio } from './analysis/delay.js';
import { type FramePartsResult, type ScreenResult } from './analysis/frame.js';
import { type SeekResult } from './analysis/seek.js';
import {
  bandCenters,
  type HoleResult,
  type SoundResult,
} from './analysis/sound.js';
import { type TimingResult } from './analysis/timing.js';
import { getMedian, getPercentile, type Spread } from './dsp/stats.js';
import { type PageLatency, type ProtocolTraffic } from './runs.js';

const minus = '−';

export const formatSigned = (value: number, digits: number) => {
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) {
    return text;
  }
  return value < 0 ? `${minus}${text}` : `+${text}`;
};

const formatNumber = (value: number, digits: number) =>
  value < 0
    ? `${minus}${Math.abs(value).toFixed(digits)}`
    : value.toFixed(digits);

const formatSignedSpread = (spread: Spread) =>
  spread.count === 0
    ? 'none'
    : `${formatSigned(spread.median, 1)} ms (${formatSigned(spread.p10, 1)}…${formatSigned(spread.p90, 1)})`;

const formatSpread = (spread: Spread) =>
  spread.count === 0
    ? 'none'
    : `${formatNumber(spread.median, 0)} ms (${formatNumber(spread.p10, 0)}…${formatNumber(spread.p90, 0)})`;

const formatRedrawn = (spread: Spread) =>
  spread.count === 0
    ? 'none'
    : `${formatSigned(spread.median, 1)} dB (${formatSigned(spread.p10, 1)}…${formatSigned(spread.p90, 1)}, at most ${formatSigned(spread.min, 1)}…${formatSigned(spread.max, 1)}) over ${spread.count} columns`;

const toMs = (frameCount: number, sampleRate: number) =>
  Math.round((frameCount / sampleRate) * 1000);

const formatOutputs = (runs: ProtocolTraffic[]) => {
  const allocations = runs.flatMap((run) => run.allocations ?? []);
  return [
    `underruns ${runs.map((run) => run.underruns).join(', ')}`,
    ...(allocations.length > 0
      ? [`allocations ${allocations.join(', ')}`]
      : []),
    ...new Set(runs.flatMap((run) => run.output ?? [])),
  ].join('; ');
};

export const formatProtocol = (runs: ProtocolTraffic[]) => {
  const engines = [...new Set(runs.map((run) => run.engine))].join(' and ');
  const sum = (count: (run: ProtocolTraffic) => number) =>
    runs.reduce((total, run) => total + count(run), 0);
  return `Engine: ${engines}; its protocol carried ${sum((run) => run.commands)} commands, ${sum((run) => run.events)} events and ${sum((run) => run.playheadLines)} playhead lines.
Output, counted since it opened, after each run: ${formatOutputs(runs)}.`;
};

export const formatLatency = (latency: PageLatency) => {
  const { sampleRate } = latency;
  const parts = [
    `engine ${latency.engine}`,
    latency.calibrates
      ? `latency ${latency.latencySource}`
      : 'no calibration, no microphone',
    `output reported ${toMs(latency.reportedOutputFrameCount, sampleRate)} ms, measured ${toMs(latency.outputFrameCount, sampleRate)} ms`,
    `recording ${toMs(latency.recordingFrameCount, sampleRate)} ms`,
  ];
  if (latency.timedRoundTripFrameCount !== undefined) {
    parts.push(
      `round trip ${toMs(latency.timedRoundTripFrameCount, sampleRate)} ms`,
    );
  }
  parts.push(
    `output ${latency.outputLabel ?? latency.outputKind}, input ${latency.inputLabel ?? 'default'}`,
  );
  return parts.join('; ');
};

const formatStopToSilence = (silence: TimingResult['stopToSilence']) => {
  if (silence === undefined) {
    return 'not measured';
  }
  if ('ms' in silence) {
    return `${formatNumber(silence.ms, 0)} ms, the floor ${formatNumber(silence.floorBelowDb, 1)} dB below playing`;
  }
  return `not measured: ${silence.unmeasured}`;
};

const formatTakeEnd = (takeEnd: TimingResult['takeEnd']) => {
  if (!takeEnd) {
    return 'no take';
  }
  if ('unmeasured' in takeEnd) {
    return `not measured: ${takeEnd.unmeasured}`;
  }
  return `${formatSigned(takeEnd.againstCursorMs, 1)} ms; after Stop the cursor ${formatSigned(takeEnd.cursorAfterStopMs, 1)} ms, the take ${formatSigned(takeEnd.takeAfterStopMs, 1)} ms`;
};

const formatRenderToSound = (result: TimingResult) =>
  result.playhead.count === 0
    ? 'none'
    : `${formatNumber(result.renderToSoundMs, 1)} ms`;

const formatSavedPlacement = (result: TimingResult, take: string) => {
  if (result.fresh && !result.over) {
    const range = result.fresh.count
      ? `, min…max ${formatSigned(result.fresh.min, 1)}…${formatSigned(result.fresh.max, 1)} ms`
      : '';
    return `${formatSignedSpread(result.fresh)}, ${result.fresh.count} matched (saved pre-clean)${range}`;
  }
  if (!result.take) return 'not measured: no take';
  if (result.over) return 'not measured: overlaps an earlier take';
  if (result.takeSource === 'saved') return take;
  if (result.takeSource === 'possiblyCleaned') {
    return 'not measured: the visible take may have been cleaned';
  }
  return 'not measured: the take source is unknown';
};

const freshUnavailableNote = (result: TimingResult): string => {
  if (result.freshUnavailable === 'budget')
    return '; fresh snapshot not measured: exceeds the analysis budget';
  if (result.freshUnavailable === 'ambiguous')
    return '; fresh snapshot not measured: take placement is ambiguous';
  return '';
};

export const formatTimingTable = (results: readonly TimingResult[]) =>
  [
    "| Tempo | Heard clicks | Playhead against the heard click | Render to sound | Visible take against beats (diagnostic) | Saved take placement | Take's end against the cursor at Stop | Stop to silence |",
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...results.map((result) => {
      const take = result.take
        ? `${formatSignedSpread(result.take)}, ${result.take.count} matched`
        : 'no take: this engine records nothing';
      const placement =
        formatSavedPlacement(result, take) + freshUnavailableNote(result);
      const heard =
        result.unheard === undefined
          ? `${result.heardClickCount}`
          : `${result.heardClickCount}, unheard: ${result.unheard}`;
      return `| ${result.tempo} | ${heard} | ${formatSignedSpread(result.playhead)}, ${result.playhead.count} matched | ${formatRenderToSound(result)} | ${take} | ${placement} | ${result.over ? 'over an earlier take: ' : ''}${formatTakeEnd(result.takeEnd)} | ${formatStopToSilence(result.stopToSilence)} |`;
    }),
    ...(results.some((result) => result.freshDetector)
      ? [
          '',
          'Fresh take click indices were detected in the page. Reanalysis rematches those indices; it cannot rerun the detector without the original samples.',
          ...results.flatMap((result) =>
            result.freshDetector
              ? [
                  `- Tempo ${result.tempo}: detector ${JSON.stringify(result.freshDetector)}`,
                ]
              : [],
          ),
        ]
      : []),
  ].join('\n');

const formatNewestAudio = (result: NewestAudio) => {
  const { audio, arrivals } = result;
  return `${formatSpread(audio)} | ${arrivals.p50.toFixed(1)} / ${arrivals.p99.toFixed(1)} / ${arrivals.max.toFixed(1)} ms`;
};

export const formatNewestAudioTable = (result: NewestAudio) =>
  [
    '| Newest audio behind the playhead | Microphone chunks to the page, p50 / p99 / max |',
    '| ---: | ---: |',
    `| ${formatNewestAudio(result)} |`,
  ].join('\n');

export const formatDelayTable = (result: DelayResult) => {
  const roundTrip =
    result.roundTripMs === undefined
      ? 'none'
      : `${Math.round(result.roundTripMs)} ms`;
  return [
    '| Voice line behind the playhead | Spectrogram behind the playhead | Newest audio behind the playhead | Microphone chunks to the page, p50 / p99 / max | Round trip of the timed microphone | Output delay, reported / measured |',
    '| ---: | ---: | ---: | ---: | ---: | ---: |',
    `| ${formatSpread(result.line)} | ${formatSpread(result.spectrum)} | ${formatNewestAudio(result)} | ${roundTrip} | ${Math.round(result.reportedOutputMs)} / ${Math.round(result.outputMs)} ms |`,
    '',
    `Frames with a line: ${result.line.count} of ${result.renderCount}; render ${formatSpread(result.renderMs)}; latency ${result.latencySource}.`,
    '',
    `Columns of the spectrogram at 1 kHz once the take settled, against their first complete drawing: ${formatRedrawn(result.redrawnDecibels)}.`,
  ].join('\n');
};

const formatValues = (
  values: readonly number[],
  digits: number,
  unit: string,
) => {
  if (values.length === 0) {
    return 'none';
  }
  const sorted = values.toSorted((left, right) => left - right);
  const middle = sorted[Math.floor(sorted.length / 2)];
  return `${formatSigned(middle, digits)}${unit} (${formatSigned(sorted[0], digits)}…${formatSigned(sorted[sorted.length - 1], digits)}), ${values.length} times`;
};

export const formatCursorTable = (
  result: CursorResult,
  toldTurns: number | undefined,
) => {
  const { run, stop, seek, playSeek, drag, loop, store, buffering } = result;
  const { play, spectrogram, apart } = result;
  const ms = (value: number) => `${Math.round(value)} ms`;
  return [
    '| Check | Result |',
    '| --- | --- |',
    `| Steps back while playing | ${run.stepsBack}, the largest ${ms(run.largestStepBackMs)} |`,
    `| The cursor standing while playing | ${run.stalls}, the longest ${ms(run.longestStallMs)} |`,
    `| The largest step after Stop, in screen frames | ${formatValues(stop.jumps, 1, '')} |`,
    `| The distance the cursor goes after Stop | ${formatValues(stop.distancesMs, 0, ' ms')} |`,
    `| Motion reversed after Stop, the largest | ${ms(stop.largestReversalMs)} |`,
    `| A seek to the shown target | ${formatValues(seek.settleMs, 0, ' ms')}; ${seek.unsettled} never shown |`,
    `| The cursor standing after a seek within Play's round trip | ${playSeek.standing} of ${playSeek.count}, the longest ${ms(playSeek.longestStandMs)} |`,
    `| Steps back in a drag | ${drag.stepsBack} in ${drag.count} drags |`,
    `| Behind the finger at the release | ${formatValues(drag.behindMs, 0, ' ms')} |`,
    `| Ahead of the sound after Play, the largest | ${formatValues(play.leadMs, 0, ' ms')} |`,
    `| The spectrogram: frames drawn, steps back while playing | ${spectrogram.count}, ${spectrogram.stepsBack}, the largest ${ms(spectrogram.largestStepBackMs)} |`,
    `| The spectrogram apart from the ruler while playing | median ${apart.medianMs.toFixed(1)} ms, the largest ${apart.largestMs.toFixed(1)} ms, of ${apart.count} frames |`,
    `| The spectrogram behind the finger at the release | ${formatValues(spectrogram.behindMs, 0, ' ms')} |`,
    `| The spectrogram ahead of the sound after Play, the largest | ${formatValues(spectrogram.leadMs, 0, ' ms')} |`,
    `| Loop: turns shown, turns the engine told, steps back, the furthest past its end | ${loop.turns}, ${toldTurns ?? 'none'}, ${loop.stepsBack}, ${ms(loop.overshootMs)} |`,
    `| Changes of the store a second while playing | ${formatValues(store.changesPerSecond, 1, '')} |`,
    `| The cursor waiting for missing pages | ${formatValues(buffering.heldMs, 0, ' ms')} |`,
    '',
    `Screen frame ${result.screenFrameMs.toFixed(1)} ms.`,
  ].join('\n');
};

const formatAmounts = (values: readonly number[], unit: string) =>
  values.length === 0
    ? 'none'
    : `${formatNumber(getMedian(values), 0)}${unit}, p90 ${formatNumber(getPercentile(values, 90), 0)}${unit}, max ${formatNumber(Math.max(...values), 0)}${unit}`;

export const formatSeekTable = (result: SeekResult) =>
  [
    '| Check | Result |',
    '| --- | --- |',
    `| Seeks, without a hold, still silent at the next seek | ${result.count}, ${result.unheld}, ${result.silent} |`,
    `| From the seek to the first sound | ${formatAmounts(result.toSoundMs, ' ms')} |`,
    `| The hold after a seek | ${formatAmounts(result.heldMs, ' ms')} |`,
    `| Range requests finished while a seek waited | ${formatAmounts(result.waitedRequests, '')} |`,
    `| Range requests aborted after a seek | ${formatAmounts(result.abortedRequests, '')} |`,
    `| Range requests of the lead after a seek | ${formatAmounts(result.leadRequests, '')} |`,
    `| Range requests a second: lead, backing, instrumental | ${stemTypes.map((stem) => result.requestsPerSecond[stem].toFixed(1)).join(', ')} |`,
  ].join('\n');

const formatBand = (center: number) =>
  center >= 1000 ? `${center / 1000} kHz` : `${center} Hz`;

const formatComparison = (
  app: number,
  browser: number,
  more: string,
  less: string,
) => {
  const difference = app - browser;
  return `${Math.abs(difference).toFixed(1)} dB ${difference >= 0 ? more : less}`;
};

export const formatSoundReport = (sound: SoundResult) => {
  const { app, browser } = sound;
  return [
    `| Band | ${bandCenters.map(formatBand).join(' | ')} |`,
    `| --- | ${bandCenters.map(() => '---:').join(' | ')} |`,
    `| Level | ${sound.bandDifference.map((value) => formatSigned(value, 1)).join(' | ')} dB |`,
    '',
    `- Bursts against the vowel: ${formatComparison(app.sibilantOverVowel, browser.sibilantOverVowel, 'louder', 'quieter')} than in the browser path.`,
    `- Peak: ${formatNumber(app.peak, 1)} dBFS against ${formatNumber(browser.peak, 1)}; samples at the limiter: ${app.limiterCount} against ${browser.limiterCount}.`,
    `- Noise in the pauses: ${formatNumber(app.pauseNoise, 1)} dBFS against ${formatNumber(browser.pauseNoise, 1)}, ${formatComparison(app.pauseNoise, browser.pauseNoise, 'more', 'less')} than in the browser path.`,
    `- Alignment with the played file: correlation ${app.correlation.toFixed(2)} in the app, ${browser.correlation.toFixed(2)} in the browser path.`,
  ].join('\n');
};

export const formatHoles = (holes: HoleResult, seconds: number) =>
  `Take with the song, ${seconds} s: ${holes.holeCount} gaps of exact zeros of 1 ms or longer, longest ${holes.longestMs.toFixed(2)} ms, level ${formatNumber(holes.rms, 1)} dBFS.`;

const formatTimes = (spread: Spread) =>
  spread.count === 0
    ? '-'
    : `${spread.median.toFixed(1)} / ${spread.p90.toFixed(1)} / ${spread.max.toFixed(1)}`;

export type FrameScreens = {
  view: string;
  cycle: number;
  result: ScreenResult | undefined;
};

const formatScreens = (screens: FrameScreens) => {
  const { view, cycle, result } = screens;
  const run = `- ${view} ${cycle + 1}`;
  if (!result) {
    return `${run}: no screen captures.`;
  }
  const offsets = result.offsets.map((offset) => formatSigned(offset, 2));
  const control = `control ${result.control.seconds.toFixed(2)} s read ${result.control.picture.toFixed(2)} s by the picture, ${(result.secondsPerPixel * 1000).toFixed(2)} ms a pixel`;
  return `${run}: ${result.off} of ${result.offsets.length} compared frames more than 0.05 s off the ruler, of ${result.matches.length} captured; the picture against the ruler ${offsets.join(', ')} s; ${control}.`;
};

export const formatFrameReport = (
  parts: readonly FramePartsResult[],
  screens: readonly FrameScreens[],
) =>
  [
    `| Part, ms: median / p90 / max | ${parts.map((part) => [part.view, part.phase].join(', ')).join(' | ')} |`,
    `| --- | ${parts.map(() => '---:').join(' | ')} |`,
    `| Frames, a second | ${parts.map((part) => [part.count, part.perSecond.toFixed(0)].join(', ')).join(' | ')} |`,
    `| The moment to the submit | ${parts.map((part) => formatTimes(part.toSubmit)).join(' | ')} |`,
    `| The moment to the GPU's end | ${parts.map((part) => formatTimes(part.toGpuEnd)).join(' | ')} |`,
    `| GPU passes | ${parts.map((part) => formatTimes(part.gpu)).join(' | ')} |`,
    ...(parts.at(0)?.parts ?? []).map(
      (part, index) =>
        `| ${part.label} | ${parts.map((result) => formatTimes(result.parts[index].spread)).join(' | ')} |`,
    ),
    '',
    'Screen captures of the swipe against the stopped picture at their ruler time:',
    ...screens.map(formatScreens),
  ].join('\n');
