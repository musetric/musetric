import { type FC } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { NotesShifted } from './NotesShifted.js';
import { OctaveOffer } from './OctaveOffer.js';

export const OctaveNotice: FC = () => {
  const octaveHint = useEngineStore((state) => state.octaveHint);
  const pickerOpen = useProjectStore(
    (state) => state.transposeAnchorEl !== undefined,
  );

  if (!octaveHint?.notice || pickerOpen) {
    return undefined;
  }
  const { octave, notice } = octaveHint;
  return notice === 'shifted' ? (
    <NotesShifted octave={octave} />
  ) : (
    <OctaveOffer key={notice} octave={octave} singing={notice === 'sings'} />
  );
};
