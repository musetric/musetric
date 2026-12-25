import { type api } from '@musetric/api';
import {
  type EngineState,
  hearLeadUnder,
  isPlaying,
  isRecording,
  judgeTakeLoudness,
} from '@musetric/engine';
import { useQuery } from '@tanstack/react-query';
import { type FC, useState } from 'react';
import { endpoints } from '../../../../api/index.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { TakeCorrectionNotice } from './TakeCorrectionNotice.js';
import { findTakeWord, type HeardWord, isNews } from './takeWord.js';
import { TakeWordNotice } from './TakeWordNotice.js';

const judgeBesideNumber = (
  take: NonNullable<EngineState['heardTake']>,
  lead: api.leadLoudness.get.Response,
  songGainDb: number,
) => {
  const { runs, microphone } = take;
  const wantedDb = songGainDb + (microphone?.asideDb ?? 0);
  return judgeTakeLoudness(hearLeadUnder(runs, lead, wantedDb));
};

export type AfterTakeNoticeProps = {
  project: api.project.Item;
};

export const AfterTakeNotice: FC<AfterTakeNoticeProps> = (props) => {
  const { project } = props;
  const songGainDb = project.audioAnalysis?.sourceGainDb ?? 0;
  const lead = useQuery(endpoints.leadLoudness.get(project.id)).data;
  const calibrating = useProjectStore(
    (state) => state.voiceCalibrationPrompt !== undefined,
  );
  const take = useEngineStore((state) =>
    calibrating ||
    isPlaying(state) ||
    isRecording(state) ||
    state.octaveHint?.notice
      ? undefined
      : state.heardTake,
  );
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const latencySource = useEngineStore((state) => state.latencySource);
  const latencyConfirmed = useEngineStore((state) => state.latencyConfirmed);
  const [heardWords, setHeardWords] = useState<HeardWord[]>([]);
  const [closedTakeId, setClosedTakeId] = useState<string>();

  if (take && lead && heardWords.at(-1)?.takeId !== take.takeId) {
    const { takeId, lateSeconds, microphone } = take;
    const loudness = judgeBesideNumber(take, lead, songGainDb);
    const word = findTakeWord(
      loudness,
      { lateSeconds, latencySource, latencyConfirmed },
      microphone,
    );
    const { gainDb } = voiceLevel;
    setHeardWords([...heardWords, { takeId, gainDb, word }]);
  }

  const heard = heardWords.at(-1);
  if (
    !heard?.word ||
    heard.takeId !== take?.takeId ||
    heard.takeId === closedTakeId ||
    !isNews(heard, heardWords.slice(0, -1))
  ) {
    return undefined;
  }

  const { word } = heard;
  const close = () => {
    setClosedTakeId(heard.takeId);
  };
  if (word.kind === 'steady') {
    return take.microphone === voiceLevel ? (
      <TakeCorrectionNotice
        correction={{ projectId: project.id, take, addedDb: -word.offsetDb }}
        onClose={close}
      />
    ) : undefined;
  }

  return (
    <TakeWordNotice
      projectId={project.id}
      takeId={heard.takeId}
      word={word}
      onClose={close}
    />
  );
};
