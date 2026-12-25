import { type api } from '@musetric/api';
import { useQuery } from '@tanstack/react-query';
import { type FC, useState } from 'react';
import { endpoints } from '../../../../api/index.js';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { useTakeSong } from '../../takeSong.js';
import { openVoiceCalibration } from '../../voiceCalibration/openVoiceCalibration.js';
import { hearSinging, type Singing } from './sungWord.js';
import { SungWordNotice } from './SungWordNotice.js';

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

  if (singing.run !== run) {
    const { gainDb, asideDb, songReachesMicrophone } = voiceLevel;
    const singer =
      lead && !songReachesMicrophone
        ? { lead, wantedDb: songGainDb + asideDb }
        : undefined;
    setSinging(hearSinging(singing, run, { gainDb, singer }));
  }

  const { word } = singing;
  if (!word || quietWords.includes(word.kind)) {
    return undefined;
  }
  const close = () => {
    setQuietWords([...quietWords, word.kind]);
  };
  return (
    <SungWordNotice
      word={word}
      onCalibrate={
        voiceLevel.refused
          ? undefined
          : () => {
              close();
              void engine.player.stop().then(() => {
                openVoiceCalibration('take', song);
              });
            }
      }
      onClose={close}
    />
  );
};
