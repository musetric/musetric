import { type EngineState } from '@musetric/engine';
import { type FC, useState } from 'react';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useTakeSong } from '../../takeSong.js';
import { calibrateAnew } from '../../voiceCalibration/calibrateAnew.js';
import { LoudnessNotice } from '../LoudnessNotice.js';
import {
  correctBoth,
  type CorrectLoudness,
  correctTake,
} from './correctTake.js';
import { type LoudnessWord } from './takeWord.js';

export type TakeLoudnessNoticeProps = {
  projectId: number;
  take: NonNullable<EngineState['heardTake']>;
  word: LoudnessWord;
  onClose: () => void;
};

export const TakeLoudnessNotice: FC<TakeLoudnessNoticeProps> = (props) => {
  const { projectId, take, word, onClose } = props;
  const song = useTakeSong(projectId);
  const refused = useEngineStore((state) => state.voiceLevel.refused);
  const [waiting, setWaiting] = useState(false);

  const press = async (correct: CorrectLoudness) => {
    setWaiting(true);
    const status = await correct({ projectId, take, addedDb: -word.offsetDb });
    setWaiting(false);
    const { heardTake } = engine.store.get();
    if (status !== 'failed' && heardTake?.takeId === take.takeId) {
      onClose();
    }
  };
  const calibrate = () => {
    void press(correctTake);
    calibrateAnew(song);
  };

  return (
    <LoudnessNotice
      word={word}
      waiting={waiting}
      onFix={() => {
        void press(correctBoth);
      }}
      onCalibrate={word.kind === 'far' && !refused ? calibrate : undefined}
      onClose={onClose}
    />
  );
};
