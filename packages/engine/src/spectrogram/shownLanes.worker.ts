import { type SpectrogramConfig } from '@musetric/spectrogram';

type LanesPatch = Partial<Pick<SpectrogramConfig, 'lanes'>>;

export type ShownLanes = {
  remember: (config: LanesPatch) => void;
  read: (sungIsDrawn: boolean) => LanesPatch;
};

export const createShownLanes = (): ShownLanes => {
  let asked: SpectrogramConfig['lanes'] | undefined = undefined;
  let begun = false;

  return {
    remember: (config) => {
      asked = config.lanes ?? asked;
      begun &&= asked?.recording.shownTo === 'litStart';
    },
    read: (sungIsDrawn) => {
      if (asked?.recording.shownTo !== 'litStart') {
        return {};
      }
      begun ||= sungIsDrawn;
      const shownTo = begun ? 'playhead' : 'litStart';
      return {
        lanes: { ...asked, recording: { ...asked.recording, shownTo } },
      };
    },
  };
};
