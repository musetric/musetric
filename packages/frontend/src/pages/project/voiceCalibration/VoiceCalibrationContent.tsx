import MicIcon from '@mui/icons-material/Mic';
import { type api } from '@musetric/api';
import { isTryWriting } from '@musetric/engine';
import { type FC, useMemo } from 'react';
import { useStore } from 'zustand';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { CalibrationFrame } from '../calibration/CalibrationFrame.js';
import { getPieceLines, getSongLines } from './pieceLines.js';
import { useMicrophoneName } from './useMicrophoneName.js';
import { useVoiceActions } from './useVoiceActions.js';
import { useVoiceMessage } from './useVoiceMessage.js';
import {
  type VoiceCalibration,
  type VoiceCalibrationState,
} from './voiceCalibration.js';
import { VoiceMiddle } from './VoiceMiddle.js';
import { getVoiceScene } from './voiceScene.js';

type VoicePieceProps = {
  finishLabel: string;
  calibration: VoiceCalibration;
  state: VoiceCalibrationState & Required<Pick<VoiceCalibrationState, 'piece'>>;
  subtitle: api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  fromSettings: boolean;
  onFinish: () => void;
};

const VoicePiece: FC<VoicePieceProps> = (props) => {
  const { finishLabel, calibration, state, subtitle, lead } = props;
  const { songGainDb, fromSettings, onFinish } = props;
  const writing = useEngineClock((clock, song) => isTryWriting(song, clock));
  const scene = getVoiceScene(state, writing);
  const piece = state.picked ?? state.piece;
  const lines = useMemo(() => getSongLines(subtitle), [subtitle]);
  const sungLines = useMemo(() => getPieceLines(lines, piece), [lines, piece]);
  const microphone = useMicrophoneName();
  const message = useVoiceMessage({
    scene,
    piece,
    lineCount: sungLines.length,
    heard: state.heard,
    microphone: microphone.split(' (')[0],
    fromSettings,
  });
  const { secondary, primary } = useVoiceActions(calibration, scene, {
    label: finishLabel,
    onClick: () => {
      calibration.keep();
      onFinish();
    },
  });

  return (
    <CalibrationFrame
      device={{ icon: <MicIcon fontSize='small' />, name: microphone }}
      middle={
        <VoiceMiddle
          calibration={calibration}
          state={state}
          scene={scene}
          piece={piece}
          lines={lines}
          sungLines={sungLines}
          lead={lead}
          songGainDb={songGainDb}
        />
      }
      message={message}
      secondary={secondary}
      primary={primary}
    />
  );
};

export type VoiceCalibrationContentProps = Omit<VoicePieceProps, 'state'>;

export const VoiceCalibrationContent: FC<VoiceCalibrationContentProps> = (
  props,
) => {
  const { calibration } = props;
  const state = useStore(calibration.store);
  const { piece } = state;
  return piece && <VoicePiece {...props} state={{ ...state, piece }} />;
};
