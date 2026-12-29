import MusicNoteIcon from '@mui/icons-material/MusicNote';
import { type VoiceOctave } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { useOctaveHeard } from './useOctaveHeard.js';

const useOfferWords = () => {
  const { t } = useTranslation();
  const describe = useOctaveHeard();
  const titles: Record<VoiceOctave, string> = {
    [-1]: t('pages.project.octaveHint.lower'),
    0: t('pages.project.octaveHint.same'),
    1: t('pages.project.octaveHint.higher'),
  };
  return (octave: VoiceOctave, singing: boolean) =>
    octave === 0
      ? {
          title: titles[octave],
          line: t('pages.project.octaveHint.sameLine'),
          text: t('pages.project.octaveHint.sameNow'),
          name: t('pages.project.octaveHint.shiftBack'),
          short: t('pages.project.octaveHint.shiftBackShort'),
        }
      : {
          title: titles[octave],
          text: t('pages.project.octaveHint.offer', {
            heard: describe(octave, singing),
          }),
          name: t('pages.project.octaveHint.shift'),
          short: t('pages.project.octaveHint.shiftShort'),
        };
};

export const useOctaveNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const describe = useOfferWords();
  const hint = useEngineStore((state) => state.octaveHint);
  const covered = useProjectStore(
    (state) =>
      state.transposeAnchorEl !== undefined ||
      state.voiceCalibrationPrompt !== undefined,
  );

  if (!hint?.notice || covered) {
    return undefined;
  }
  const { octave, notice } = hint;
  const id = `octave-${notice}-${octave}`;
  if (notice === 'shifted') {
    const shifted: Record<VoiceOctave, string> = {
      [-1]: t('pages.project.octaveHint.shiftedLower'),
      0: t('pages.project.octaveHint.same'),
      1: t('pages.project.octaveHint.shiftedHigher'),
    };
    const undo = t('pages.project.octaveHint.undo');
    return {
      id,
      kind: 'done',
      Icon: MusicNoteIcon,
      title: shifted[octave],
      main: {
        name: undo,
        short: undo,
        press: () => {
          engine.voiceOctave.undoShift();
        },
      },
    };
  }
  const { name, short, ...words } = describe(octave, notice === 'sings');
  return {
    ...words,
    id,
    kind: 'advice',
    Icon: MusicNoteIcon,
    main: {
      name,
      short,
      keepsNotice: true,
      press: () => {
        void engine.voiceOctave.shiftNotes();
      },
    },
    onClose: () => {
      engine.voiceOctave.closeNotice();
    },
  };
};
