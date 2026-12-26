import FormatListBulletedRoundedIcon from '@mui/icons-material/FormatListBulletedRounded';
import HeadphonesRoundedIcon from '@mui/icons-material/HeadphonesRounded';
import ReplayRoundedIcon from '@mui/icons-material/ReplayRounded';
import { Button } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CalibrationSlider } from '../calibration/CalibrationSlider.js';
import { CountPlate } from '../count/CountPlate.js';
import { useLoopRunUp } from '../loop/useLoopCount.js';
import { LinePicker } from './LinePicker.js';
import { type SongLine } from './pieceLines.js';
import { PieceListening } from './PieceListening.js';
import { PiecePicture, type PiecePictureProps } from './PiecePicture.js';
import { PieceVerse } from './PieceVerse.js';
import { useVoiceNumber, useVoiceSlider } from './useVoiceNumber.js';
import {
  type VoiceCalibration,
  type VoiceCalibrationState,
} from './voiceCalibration.js';
import { VoicePlaces } from './VoicePlaces.js';
import { type VoiceScene } from './voiceScene.js';
import { VoiceStanding } from './VoiceStanding.js';

const Count: FC = () => {
  const runUp = useLoopRunUp();
  return runUp && <CountPlate runUp={runUp} bare />;
};

export type VoiceMiddleProps = Pick<
  PiecePictureProps,
  'lead' | 'songGainDb'
> & {
  calibration: VoiceCalibration;
  state: VoiceCalibrationState;
  scene: VoiceScene;
  piece: PiecePictureProps['piece'];
  lines: readonly SongLine[];
  sungLines: readonly SongLine[];
};

export const VoiceMiddle: FC<VoiceMiddleProps> = (props) => {
  const { calibration, state, scene, piece, lines, sungLines } = props;
  const { lead, songGainDb } = props;
  const { t } = useTranslation();
  const number = useVoiceNumber();
  const slider = useVoiceSlider();
  const sing = () => {
    void calibration.sing();
  };
  const verse = <PieceVerse lines={sungLines} singing={scene === 'sing'} />;
  const asking = (
    <>
      {verse}
      <Button
        startIcon={<FormatListBulletedRoundedIcon />}
        onClick={() => {
          calibration.pick();
        }}
      >
        {t('pages.project.voiceCalibration.lines.open')}
      </Button>
    </>
  );
  const listening = (
    <PieceListening listening={state.listening} onListen={calibration.listen} />
  );
  const done = (
    <>
      {listening}
      <Button startIcon={<ReplayRoundedIcon />} onClick={sing}>
        {t('pages.project.voiceCalibration.again')}
      </Button>
    </>
  );
  const under: Record<VoiceScene, ReactNode> = {
    ask: asking,
    silent: asking,
    short: asking,
    broken: asking,
    lines: (
      <LinePicker lines={lines} picked={sungLines} onPick={calibration.pick} />
    ),
    count: (
      <>
        {verse}
        <Count />
      </>
    ),
    sing: verse,
    set: done,
    limit: done,
    hand: (
      <>
        <CalibrationSlider {...slider} />
        <Button startIcon={<HeadphonesRoundedIcon />} onClick={sing}>
          {t('pages.project.voiceCalibration.hand.check')}
        </Button>
      </>
    ),
    heard: (
      <>
        <CalibrationSlider {...slider} />
        {listening}
      </>
    ),
  };

  return (
    <VoicePlaces
      picture={
        scene === 'hand' ? (
          <VoiceStanding standing={number.standing} number={number.text} />
        ) : (
          <PiecePicture
            scene={scene}
            piece={piece}
            lead={lead}
            songGainDb={songGainDb}
            sung={state.sung}
            heard={state.heard}
            loweredDb={state.loweredDb}
          />
        )
      }
    >
      {under[scene]}
    </VoicePlaces>
  );
};
