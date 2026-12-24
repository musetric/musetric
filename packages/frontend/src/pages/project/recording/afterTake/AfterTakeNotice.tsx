import { type api } from '@musetric/api';
import {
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
import { findTakeWord, type HeardWord, isNews } from './takeWord.js';
import { TakeWordNotice } from './TakeWordNotice.js';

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
    calibrating || isPlaying(state) || isRecording(state)
      ? undefined
      : state.heardTake,
  );
  const gainDb = useEngineStore((state) => state.voiceLevel.gainDb);
  const [heardWords, setHeardWords] = useState<HeardWord[]>([]);
  const [closedTakeId, setClosedTakeId] = useState<string>();

  if (take && lead && heardWords.at(-1)?.takeId !== take.takeId) {
    const loudness = judgeTakeLoudness(
      hearLeadUnder(take.runs, lead, songGainDb),
    );
    setHeardWords([
      ...heardWords,
      { takeId: take.takeId, gainDb, word: findTakeWord(loudness) },
    ]);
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

  return (
    <TakeWordNotice
      projectId={project.id}
      word={heard.word}
      onClose={() => {
        setClosedTakeId(heard.takeId);
      }}
    />
  );
};
