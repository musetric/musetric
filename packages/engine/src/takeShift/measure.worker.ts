import {
  finishTakeShift,
  hearTakeSinger,
  hearTakeVoice,
  openTakeShift,
} from '@musetric/dsp/capture';
import {
  getSungStretch,
  type HearPage,
  hearSingerPages,
  hearTakePages,
  type SungWithSinger,
} from '../project/sungPages.worker.js';

export const measureTakeShift = async (
  sung: SungWithSinger,
  signal: AbortSignal,
): Promise<number | undefined> => {
  if (sung.sources.length === 0) {
    return undefined;
  }
  const within = getSungStretch(sung.sources);
  const handle = openTakeShift(
    within.startFrame,
    within.endFrame - within.startFrame,
    sung.sources[0].tempo,
    sung.sampleRate,
  );
  const hearVoice: HearPage = (songFrame, _, samples) => {
    hearTakeVoice(handle, songFrame, samples);
  };
  const hearSinger: HearPage = (songFrame, _, samples) => {
    hearTakeSinger(handle, songFrame, samples);
  };
  try {
    await hearTakePages(sung, within, hearVoice, signal);
    await hearSingerPages(sung, within, hearSinger, signal);
  } catch (error) {
    finishTakeShift(handle);
    throw error;
  }
  return finishTakeShift(handle);
};
