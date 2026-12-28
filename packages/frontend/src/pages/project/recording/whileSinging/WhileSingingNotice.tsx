import { type api } from '@musetric/api';
import { useQuery } from '@tanstack/react-query';
import { type FC, useState } from 'react';
import { endpoints } from '../../../../api/index.js';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { useTakeSong } from '../../takeSong.js';
import { calibrateAnew } from '../../voiceCalibration/calibrateAnew.js';
import { openVoiceCalibration } from '../../voiceCalibration/openVoiceCalibration.js';
import {
  correctBoth,
  correctEndingTake,
  correctTake,
} from '../afterTake/correctTake.js';
import { loudnessWords } from '../afterTake/takeWord.js';
import { LoudnessNotice } from '../LoudnessNotice.js';
import { OverloadNotice } from './OverloadNotice.js';
import { hearSinging, type Singing } from './sungWord.js';

export type WhileSingingNoticeProps = {
  project: api.project.Item;
};

export const WhileSingingNotice: FC<WhileSingingNoticeProps> = (props) => {
  const { project } = props;
  const songGainDb = project.audioAnalysis?.sourceGainDb ?? 0;
  const lead = useQuery(endpoints.leadLoudness.get(project.id)).data;
  const song = useTakeSong(project.id);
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

  const { word } = singing;
  if (!word || quietWords.includes(word.kind)) {
    return undefined;
  }
  const stopAnd = (next: () => void) => {
    void engine.player.stop().then(next);
  };
  if (word.kind === 'broken') {
    const close = () => {
      setQuietWords([...quietWords, word.kind]);
    };
    const calibrate = () => {
      close();
      stopAnd(() => {
        openVoiceCalibration('take', song);
      });
    };
    return (
      <OverloadNotice
        onCalibrate={refused ? undefined : calibrate}
        onClose={close}
      />
    );
  }
  if (!singer) {
    return undefined;
  }
  const ending = { projectId: project.id, singer };
  const calibrate = () => {
    void correctEndingTake({ ...ending, correct: correctTake });
    stopAnd(() => {
      calibrateAnew(song);
    });
  };
  return (
    <LoudnessNotice
      word={word}
      onFix={() => {
        void correctEndingTake({ ...ending, correct: correctBoth });
      }}
      onCalibrate={refused ? undefined : calibrate}
      onClose={() => {
        setQuietWords([...quietWords, ...loudnessWords]);
      }}
    />
  );
};
