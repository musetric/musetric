import MicIcon from '@mui/icons-material/Mic';
import { type api } from '@musetric/api';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../../app/notices/notice.js';
import { noticeTints } from '../../../../app/theme/noticeLook.js';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { type TakeSong } from '../../takeSong.js';
import { calibrateAnew } from '../../voiceCalibration/calibrateAnew.js';
import { openVoiceCalibration } from '../../voiceCalibration/openVoiceCalibration.js';
import {
  correctBoth,
  correctEndingTake,
  correctTake,
} from '../afterTake/correctTake.js';
import { loudnessWords } from '../afterTake/takeWord.js';
import { logLoudness } from '../logLoudness.js';
import { useLoudnessNotice } from '../useLoudnessNotice.js';
import { hearSinging, type Singing } from './sungWord.js';

export const useSingingNotice = (
  project: api.project.Item,
  song: TakeSong,
): Notice | undefined => {
  const { t } = useTranslation();
  const describeLoudness = useLoudnessNotice();
  const songGainDb = project.audioAnalysis?.sourceGainDb ?? 0;
  const { lead } = song;
  const run = useEngineStore((state) => state.sungLoudness);
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const quietWords = useProjectStore((state) => state.quietTakeWords);
  const setQuietWords = useProjectStore((state) => state.setQuietTakeWords);
  const [singing, setSinging] = useState<Singing>({ farTimes: 0 });

  const { gainDb, asideDb, songReachesMicrophone, refused } = voiceLevel;
  const singer =
    lead && !songReachesMicrophone
      ? { lead, wantedDb: songGainDb + asideDb }
      : undefined;
  if (singing.run !== run) {
    setSinging(hearSinging(singing, run, { gainDb, singer }));
  }

  const word =
    singing.word && !quietWords.includes(singing.word.kind)
      ? singing.word
      : undefined;
  useEffect(() => {
    if (word?.kind === 'far') {
      logLoudness('while singing', word);
    }
  }, [word]);
  if (!word) {
    return undefined;
  }
  const id = `singing-${word.kind}`;
  const stopAnd = (next: () => void) => {
    void engine.player.stop().then(next);
  };
  if (word.kind === 'broken') {
    return {
      id,
      kind: 'advice',
      tint: noticeTints.red,
      Icon: MicIcon,
      title: t('pages.project.take.singing.broken.title'),
      text: t('pages.project.take.singing.broken.text'),
      main: refused
        ? undefined
        : {
            name: t('pages.project.take.singing.calibrate'),
            press: () => {
              stopAnd(() => {
                openVoiceCalibration('take', song);
              });
            },
          },
      onClose: () => {
        setQuietWords([...quietWords, word.kind]);
      },
    };
  }
  if (!singer) {
    return undefined;
  }
  const ending = { projectId: project.id, singer };
  const calibrate = () => {
    logLoudness('while singing', word, 'calibrate');
    void correctEndingTake({ ...ending, correct: correctTake });
    stopAnd(() => {
      calibrateAnew(song);
    });
  };
  const actions = {
    onFix: () => {
      logLoudness('while singing', word, 'fix');
      void correctEndingTake({ ...ending, correct: correctBoth });
    },
    onCalibrate: refused ? undefined : calibrate,
  };
  return {
    ...describeLoudness(word, actions),
    id,
    onClose: () => {
      logLoudness('while singing', word, 'close');
      setQuietWords([...quietWords, ...loudnessWords]);
    },
  };
};
