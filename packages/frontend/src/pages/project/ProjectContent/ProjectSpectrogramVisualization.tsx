import { Box, Typography } from '@mui/material';
import { type EngineState, isLoopFixed, isTryRunning } from '@musetric/engine';
import {
  type SpectrogramExpandedLane,
  stackedLaneGap,
} from '@musetric/spectrogram';
import { type FC, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { usePictureLost } from '../../../engine/usePictureLost.js';
import {
  chordBlockInset,
  ChordLane,
  chordLaneHeight,
} from '../chords/ChordLane.js';
import { ChordsToggleButton } from '../chords/ChordsToggleButton.js';
import { LoopCountOnPicture } from '../loop/LoopCount.js';
import { LoopEdges } from '../loop/LoopEdges.js';
import { loopPiece } from '../loop/loopPiece.js';
import {
  loopTriesHeight,
  LoopTriesOnPicture,
} from '../loop/LoopTriesOnPicture.js';
import { LoopTryGuard } from '../loop/LoopTryGuard.js';
import { loopView } from '../loop/loopView.js';
import { useLoopRunUp, useLoopWordsOutOfSight } from '../loop/useLoopCount.js';
import {
  chordsButtonAnchor,
  lanesLabelsAnchor,
  pictureAnchor,
  recordingLabelsAnchor,
} from '../noticePlace.js';
import { NoteArrows } from '../places/NoteArrows.js';
import { PlacesButton } from '../places/PlacesButton.js';
import { getShownEmptyRecording } from '../recording/emptyRecording.js';
import { RecordingPicker } from '../recording/RecordingPicker.js';
import { BackToVoiceButton } from '../spectrogram/BackToVoiceButton.js';
import { SpectrogramCanvas } from '../spectrogram/SpectrogramCanvas.js';
import { SpectrogramNoteScale } from '../spectrogram/SpectrogramNoteScale/index.js';
import { NoteNamesHandle } from '../spectrogram/SpectrogramNoteScale/NoteNamesHandle.js';
import { noteNamesWidth } from '../spectrogram/SpectrogramNoteScale/noteNamesWidth.js';
import { SpectrumLanes } from '../spectrogram/SpectrumLanes.js';
import { useSpectrogramGesture } from '../spectrogram/useSpectrogramGesture.js';
import { UsualRangeButton } from '../spectrogram/UsualRangeButton.js';
import { VoiceBeyondArrow } from '../spectrogram/VoiceBeyondArrow.js';
import { useProjectStore } from '../store.js';
import { keepSystemGesturesOut } from '../systemGestures.js';
import { pictureLabelHeight } from '../visualization/pictureLabel.js';
import { VisualizationCursor } from '../visualization/VisualizationCursor.js';
import { VisualizationTimeline } from '../visualization/VisualizationTimeline.js';
import { TrackLabel } from '../waveform/TrackLabel.js';

const chordLaneGap = 4;

const noteNamesInset = 16;

const arrowsLift = 28;
const labelsGap = 4;
const labelBottom = chordBlockInset + pictureLabelHeight;

const recordingBandTop = `calc(50% + ${stackedLaneGap / 2}px)`;

const areTriesShown = (state: EngineState): boolean =>
  state.range !== undefined && isLoopFixed(state);

type PictureLabels = {
  recordingTop: number | string;
  lanesTop: number;
  bottom: number;
};

const placeLabels = (
  spectrumLane: SpectrogramExpandedLane | undefined,
  triesShown: boolean,
): PictureLabels => {
  if (spectrumLane === 'none') {
    const lanesTop = labelBottom + labelsGap;
    return {
      recordingTop: `calc(${recordingBandTop} + ${chordBlockInset}px)`,
      lanesTop,
      bottom: lanesTop + pictureLabelHeight,
    };
  }
  const recordingTop =
    spectrumLane === 'lead' ? labelBottom + labelsGap : chordBlockInset;
  const recordingBottom = triesShown
    ? recordingTop + loopTriesHeight
    : labelBottom;
  const lanesTop = recordingBottom + labelsGap;
  return {
    recordingTop,
    lanesTop,
    bottom: spectrumLane ? lanesTop + pictureLabelHeight : recordingBottom,
  };
};

type RecordingLabelsProps = {
  top: number | string;
  bandShown: boolean;
};

const RecordingLabels: FC<RecordingLabelsProps> = (props) => {
  const { top, bandShown } = props;
  const triesShown = useEngineStore(areTriesShown);

  if (!triesShown && !bandShown) {
    return undefined;
  }

  return (
    <Box
      sx={{
        position: 'absolute',
        top,
        left: noteNamesInset + 8,
        right: triesShown ? 8 : undefined,
        display: 'flex',
        gap: 1.5,
        zIndex: 1,
        anchorName: triesShown ? undefined : recordingLabelsAnchor,
      }}
    >
      {triesShown ? (
        <LoopTriesOnPicture />
      ) : (
        <>
          <RecordingPicker />
          <PlacesButton />
        </>
      )}
    </Box>
  );
};

const buttonsBottom = 8;
const buttonsBottomOverHandles = 64;

export const ProjectSpectrogramVisualization: FC = () => {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const cursorAreaRef = useRef<HTMLDivElement>(null);
  const spectrogramAreaRef = useRef<HTMLDivElement>(null);
  const pictureLost = usePictureLost();
  const emptyRecordingName = useEngineStore(
    (state) => getShownEmptyRecording(state)?.name,
  );
  const loopHandlesShown = useEngineStore(
    (state) => state.range !== undefined && !isLoopFixed(state),
  );
  const buttonsPlace = loopHandlesShown
    ? buttonsBottomOverHandles
    : buttonsBottom;
  const chordsOpen = useProjectStore((state) => state.chordsOpen);
  const cursorRise = chordsOpen ? chordLaneHeight + chordLaneGap : 0;
  const spectrum = useEngineStore(
    (state) => state.spectrogramView === 'spectrum',
  );
  const expandedLane = useEngineStore((state) => state.expandedSpectrumLane);
  const recordingBandShown = !spectrum || expandedLane !== 'lead';
  const triesShown = useEngineStore(areTriesShown);
  const buttonsInTry = useEngineStore((state) =>
    isTryRunning(state) ? 'hidden' : undefined,
  );
  const labels = placeLabels(spectrum ? expandedLane : undefined, triesShown);
  useSpectrogramGesture(spectrogramAreaRef);
  const runUp = useLoopRunUp();
  const words = useLoopWordsOutOfSight();
  useEffect(() => loopView.follow(), []);
  useEffect(() => {
    const surface = spectrogramAreaRef.current;
    return surface ? keepSystemGesturesOut(surface) : undefined;
  }, []);

  return (
    <Box
      ref={ref}
      sx={{
        gridArea: 'picture',
        display: 'grid',
        gridTemplateRows: 'minmax(0, 1fr) auto',
        position: 'relative',
        minHeight: 0,
        minWidth: 0,
      }}
    >
      <Box
        ref={cursorAreaRef}
        sx={{
          display: 'grid',
          gridTemplateRows: chordsOpen
            ? 'auto minmax(0, 1fr)'
            : 'minmax(0, 1fr)',
          rowGap: `${chordLaneGap}px`,
          position: 'relative',
          minHeight: 0,
        }}
      >
        {chordsOpen && <ChordLane />}
        <Box
          ref={spectrogramAreaRef}
          sx={{
            height: '100%',
            position: 'relative',
            anchorName: pictureAnchor,
          }}
        >
          <SpectrogramCanvas />
          <SpectrogramNoteScale key={String(pictureLost)} />
          <NoteNamesHandle />
          <LoopEdges
            model={loopPiece}
            arrows={{
              left: noteNamesWidth,
              lift: arrowsLift,
              labelsBottom: labels.bottom,
            }}
            darkDrawn
          />
          <NoteArrows />
          <RecordingLabels
            top={labels.recordingTop}
            bandShown={recordingBandShown}
          />
          {spectrum && (
            <>
              <Box
                sx={{
                  position: 'absolute',
                  top: labels.lanesTop,
                  left: noteNamesInset + 8,
                  display: 'flex',
                  zIndex: 1,
                  visibility: buttonsInTry,
                  anchorName: lanesLabelsAnchor,
                }}
              >
                <SpectrumLanes />
              </Box>
              <Box
                sx={{
                  position: 'absolute',
                  top: expandedLane === 'none' ? recordingBandTop : 0,
                  right: 0,
                  bottom: 0,
                  left: noteNamesInset,
                  pointerEvents: 'none',
                }}
              >
                {recordingBandShown && emptyRecordingName !== undefined && (
                  <Typography
                    variant='body2'
                    sx={{
                      color: 'text.secondary',
                      position: 'absolute',
                      top: '50%',
                      left: 0,
                      right: 0,
                      textAlign: 'center',
                      transform: 'translateY(-50%)',
                    }}
                  >
                    {t('pages.project.recording.emptyBand', {
                      name: emptyRecordingName,
                    })}
                  </Typography>
                )}
              </Box>
              {expandedLane !== 'recording' && (
                <Box
                  sx={{
                    position: 'absolute',
                    top: 0,
                    right: 0,
                    bottom: expandedLane === 'none' ? recordingBandTop : 0,
                    left: noteNamesInset,
                    pointerEvents: 'none',
                  }}
                >
                  <TrackLabel
                    kind='stem'
                    stemType='lead'
                    variant='spectrogram'
                  />
                </Box>
              )}
            </>
          )}
          <VisualizationCursor top={-cursorRise} dragAreaRef={cursorAreaRef}>
            <VoiceBeyondArrow
              top={labels.bottom + chordBlockInset + cursorRise}
              bottom={buttonsPlace}
            />
          </VisualizationCursor>
          <Box
            sx={{
              position: 'absolute',
              left: noteNamesInset + 24,
              bottom: buttonsPlace,
              zIndex: 1,
              visibility: buttonsInTry,
              pointerEvents: 'none',
            }}
          >
            <BackToVoiceButton />
          </Box>
          <Box
            sx={{
              position: 'absolute',
              right: 8,
              bottom: buttonsPlace,
              zIndex: 1,
              visibility: buttonsInTry,
              pointerEvents: 'none',
            }}
          >
            <UsualRangeButton />
          </Box>
          <LoopCountOnPicture runUp={runUp} words={words} />
        </Box>
        <LoopTryGuard />
      </Box>
      <VisualizationTimeline key={String(pictureLost)} />
      <Box
        sx={{
          position: 'absolute',
          top: `${chordBlockInset}px`,
          right: `${chordBlockInset}px`,
          height: `${chordLaneHeight - 2 * chordBlockInset}px`,
          display: 'flex',
          zIndex: 1,
          anchorName: chordsButtonAnchor,
        }}
      >
        {(!triesShown || chordsOpen) && <ChordsToggleButton />}
      </Box>
    </Box>
  );
};
