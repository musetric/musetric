import { type FC } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { NotesShifted } from './NotesShifted.js';
import { OctaveOffer } from './OctaveOffer.js';

export const OctaveNotice: FC = () => {
  const octaveHint = useEngineStore((state) => state.octaveHint);
  const covered = useProjectStore(
    (state) =>
      state.transposeAnchorEl !== undefined ||
      state.voiceCalibrationPrompt !== undefined,
  );

  if (!octaveHint?.notice || covered) {
    return undefined;
  }
  const { octave, notice } = octaveHint;
  return notice === 'shifted' ? (
    <NotesShifted octave={octave} />
  ) : (
    <OctaveOffer
      key={`${notice}${octave}`}
      octave={octave}
      singing={notice === 'sings'}
    />
  );
};
