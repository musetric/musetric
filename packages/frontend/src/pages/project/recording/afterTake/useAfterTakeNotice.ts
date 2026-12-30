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
import { useEffect, useState } from 'react';
import { endpoints } from '../../../../api/index.js';
import { type Notice } from '../../../../app/notices/notice.js';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { type TakeSong } from '../../takeSong.js';
import { calibrateAnew } from '../../voiceCalibration/calibrateAnew.js';
import { logLoudness } from '../logLoudness.js';
import { useLoudnessNotice } from '../useLoudnessNotice.js';
import {
  correctBoth,
  type CorrectLoudness,
  correctTake,
} from './correctTake.js';
import {
  findTakeWord,
  type HeardWord,
  isLoudnessWord,
  isNews,
  type SungTiming,
  type TakeWord,
} from './takeWord.js';
import { useTakeWordNotice } from './useTakeWordNotice.js';

type HeardTake = NonNullable<EngineState['heardTake']>;

type TakeBesideSinger = {
  take: HeardTake;
  lead: api.leadLoudness.get.Response | undefined;
  project: api.project.Item;
  timing: SungTiming;
};

const findWord = (sung: TakeBesideSinger): TakeWord | undefined => {
  const { take, lead, project, timing } = sung;
  const { runs, microphone, songReached } = take;
  if (microphone && isOverloaded(runs, microphone.gainDb)) {
    return { kind: 'broken' };
  }
  if (!lead || songReached) {
    return undefined;
  }
  const songGainDb = project.audioAnalysis?.sourceGainDb ?? 0;
  const wantedDb = songGainDb + (microphone?.asideDb ?? 0);
  const loudness = judgeTakeLoudness(hearLeadUnder(runs, lead, wantedDb));
  return findTakeWord(loudness, timing, microphone);
};

type SaidTake = {
  take: HeardTake;
  word: TakeWord;
};

const useSaidTake = (project: api.project.Item): SaidTake | undefined => {
  const leadQuery = useQuery(endpoints.leadLoudness.get(project.id));
  const calibrating = useProjectStore(
    (state) => state.voiceCalibrationPrompt !== undefined,
  );
  const take = useEngineStore((state) =>
    calibrating ||
    state.songAside ||
    isRecording(state) ||
    state.octaveHint?.notice
      ? undefined
      : state.heardTake,
  );
  const looping = useEngineStore(
    (state) => isPlaying(state) && state.range !== undefined,
  );
  const gainDb = useEngineStore((state) => state.voiceLevel.gainDb);
  const latencySource = useEngineStore((state) => state.latencySource);
  const latencyConfirmed = useEngineStore((state) => state.latencyConfirmed);
  const quietWords = useProjectStore((state) => state.quietTakeWords);
  const forgottenCount = useProjectStore((state) => state.forgottenCount);
  const [said, setSaid] = useState<{ since: number; words: HeardWord[] }>({
    since: forgottenCount,
    words: [],
  });
  const words = said.since === forgottenCount ? said.words : [];

  if (
    take &&
    !looping &&
    leadQuery.isFetched &&
    words.at(-1)?.takeId !== take.takeId
  ) {
    const { takeId, lateSeconds } = take;
    const timing = { lateSeconds, latencySource, latencyConfirmed };
    const word = findWord({ take, lead: leadQuery.data, project, timing });
    setSaid({
      since: forgottenCount,
      words: [...words, { takeId, gainDb, word }],
    });
  }

  const heard = words.at(-1);
  if (
    !heard?.word ||
    heard.takeId !== take?.takeId ||
    quietWords.includes(heard.word.kind) ||
    !isNews(heard, words.slice(0, -1))
  ) {
    return undefined;
  }
  return { take, word: heard.word };
};

export const useAfterTakeNotice = (
  project: api.project.Item,
  song: TakeSong,
): Notice | undefined => {
  const said = useSaidTake(project);
  const refused = useEngineStore((state) => state.voiceLevel.refused);
  const describeLoudness = useLoudnessNotice();
  const describeWord = useTakeWordNotice(song);
  const [correctedId, setCorrectedId] = useState<string>();
  const saidWord = said?.word;
  useEffect(() => {
    if (saidWord && isLoudnessWord(saidWord)) {
      logLoudness('after a take', saidWord);
    }
  }, [saidWord]);
  if (!said) {
    return undefined;
  }

  const { take, word } = said;
  const { takeId } = take;
  const quieten = () => {
    const { quietTakeWords, setQuietTakeWords } = useProjectStore.getState();
    setQuietTakeWords([...quietTakeWords, word.kind]);
  };
  const onClose = () => {
    if (isLoudnessWord(word)) {
      logLoudness('after a take', word, 'close');
    }
    quieten();
  };
  const notice = { id: `take-${takeId}-${word.kind}`, onClose };
  if (!isLoudnessWord(word)) {
    return { ...describeWord(word, takeId), ...notice };
  }

  const correctBy = async (correct: CorrectLoudness) => {
    setCorrectedId(takeId);
    const addedDb = -word.offsetDb;
    const status = await correct({ projectId: project.id, take, addedDb });
    setCorrectedId(undefined);
    const { heardTake } = engine.store.get();
    if (status !== 'failed' && heardTake?.takeId === takeId) {
      quieten();
    }
  };
  const calibrate = () => {
    logLoudness('after a take', word, 'calibrate');
    void correctBy(correctTake);
    calibrateAnew(song);
  };
  const actions = {
    waiting: correctedId === takeId,
    onFix: () => {
      logLoudness('after a take', word, 'fix');
      void correctBy(correctBoth);
    },
    onCalibrate: word.kind === 'far' && !refused ? calibrate : undefined,
  };
  return { ...describeLoudness(word, actions), ...notice };
};
