import { Box } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationPrompt } from '../store.js';
import { CalibrationFigure } from './CalibrationFigure.js';
import { describeFigure } from './calibrationPlace.js';
import { HandleFrame } from './HandleFrame.js';
import { HandleNumber } from './HandleNumber.js';
import { HandleSentence } from './HandleSentence.js';
import { TimingPicture } from './picture/TimingPicture.js';
import { numberGlideMs } from './picture/timingPlayer.js';
import { ScaleHandle } from './ScaleHandle.js';
import { getTimingHandle } from './timingHandle.js';
import { TimingSound } from './TimingSound.js';
import { describeTiming } from './timingWords.js';
import { useCalibrationSetup } from './useCalibrationSetup.js';
import { useNumberFlight } from './useNumberFlight.js';
import { useOutputVolume } from './useOutputVolume.js';
import { useReplacedDevice } from './useReplacedDevice.js';
import { useTimingFlow } from './useTimingFlow.js';

export type CalibrationContentProps = {
  prompt: CalibrationPrompt;
  onClose: () => void;
};

export const CalibrationContent: FC<CalibrationContentProps> = (props) => {
  const { prompt, onClose } = props;
  const { t } = useTranslation();
  const flow = useTimingFlow(prompt, onClose);
  const { scene, delay, arriving, playing, sound, wayOn } = flow;
  const setup = useCalibrationSetup();
  const { place, spot } = setup;
  const replaced = useReplacedDevice(scene, setup.outputLabel);
  const volume = useOutputVolume();
  const heard = useEngineStore((state) =>
    state.calibrationHeard.some((frames) => frames !== undefined),
  );
  const [held, setHeld] = useState(false);
  const { aroundRef, numberRef, flyingRef, flies, fly } = useNumberFlight(
    flow.arrive,
  );
  const handle = getTimingHandle(t, flow, flies);
  const unit = t('pages.project.calibration.unit');
  const onTurn = scene === 'laid' ? flow.turn : undefined;

  return (
    <Box ref={aroundRef} sx={{ position: 'relative' }}>
      <HandleFrame
        fits
        handle={
          <ScaleHandle
            label={t('pages.project.calibration.delay')}
            scale={handle.scale}
            value={handle.value}
            shown={{ text: handle.text, unit, hidden: flies }}
            numberRef={numberRef}
            good={handle.met}
            glideMs={arriving ? numberGlideMs : 0}
            onTurn={onTurn}
            onHold={setHeld}
          />
        }
        picture={
          <TimingPicture
            scene={scene}
            {...handle.laid}
            met={handle.met}
            held={held}
            label={handle.label}
            pull={
              onTurn && { scale: handle.scale, value: delay.valueMs, onTurn }
            }
            onHold={setHeld}
            onFlight={fly}
            waits={scene === 'ask' || (scene === 'run' && !heard)}
            figure={
              <CalibrationFigure
                spot={spot}
                place={place}
                label={describeFigure(t, place, spot)}
              />
            }
          />
        }
        songLine={
          <>
            <HandleSentence
              words={describeTiming(t, {
                flow,
                setup,
                heard,
                outputVolume: volume.outputVolume?.volume,
                replaced,
              })}
            />
            <TimingSound playing={playing} onPlay={flow.play} volume={volume} />
          </>
        }
        sound={sound}
        wayOn={wayOn}
      />
      <HandleNumber
        ref={flyingRef}
        text={String(delay.valueMs)}
        unit={unit}
        color='textPrimary'
        sx={{
          position: 'absolute',
          left: 0,
          top: 0,
          pointerEvents: 'none',
          visibility: flies ? undefined : 'hidden',
        }}
      />
    </Box>
  );
};
