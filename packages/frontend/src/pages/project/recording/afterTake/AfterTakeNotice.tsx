import { type api } from '@musetric/api';
import {
  type EngineState,
  hearLeadUnder,
  isOverloaded,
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
import {
  findTakeWord,
  type HeardWord,
  isNews,
  type SungTiming,
  type TakeWord,
} from './takeWord.js';
import { TakeWordNotice } from './TakeWordNotice.js';

type TakeBesideSinger = {
  take: NonNullable<EngineState['heardTake']>;
  lead: api.leadLoudness.get.Response | undefined;
  songGainDb: number;
  timing: SungTiming;
};

const findWord = (sung: TakeBesideSinger): TakeWord | undefined => {
  const { take, lead, songGainDb, timing } = sung;
  const { runs, microphone, songReached } = take;
  if (microphone && isOverloaded(runs, microphone.gainDb)) {
    return { kind: 'broken' };
  }
  if (!lead || songReached) {
    return undefined;
  }
  const wantedDb = songGainDb + (microphone?.asideDb ?? 0);
  const loudness = judgeTakeLoudness(hearLeadUnder(runs, lead, wantedDb));
  return findTakeWord(loudness, timing, microphone);
};

export type AfterTakeNoticeProps = {
  project: api.project.Item;
};

export const AfterTakeNotice: FC<AfterTakeNoticeProps> = (props) => {
  const { project } = props;
  const songGainDb = project.audioAnalysis?.sourceGainDb ?? 0;
  const leadQuery = useQuery(endpoints.leadLoudness.get(project.id));
  const lead = leadQuery.data;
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
  const quietWords = useProjectStore((state) => state.quietTakeWords);
  const setQuietWords = useProjectStore((state) => state.setQuietTakeWords);
  const [heardWords, setHeardWords] = useState<HeardWord[]>([]);

  if (
    take &&
    leadQuery.isFetched &&
    heardWords.at(-1)?.takeId !== take.takeId
  ) {
    const { takeId, lateSeconds } = take;
    const timing = { lateSeconds, latencySource, latencyConfirmed };
    const word = findWord({ take, lead, songGainDb, timing });
    const { gainDb } = voiceLevel;
    setHeardWords([...heardWords, { takeId, gainDb, word }]);
  }

  const heard = heardWords.at(-1);
  if (
    !heard?.word ||
    heard.takeId !== take?.takeId ||
    quietWords.includes(heard.word.kind) ||
    !isNews(heard, heardWords.slice(0, -1))
  ) {
    return undefined;
  }

  const { word } = heard;
  const close = () => {
    setQuietWords([...quietWords, word.kind]);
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
