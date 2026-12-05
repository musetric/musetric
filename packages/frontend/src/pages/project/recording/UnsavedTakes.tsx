import { type FC } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { UnsavedTakeNotice } from './UnsavedTakeNotice.js';

export const UnsavedTakes: FC = () => {
  const recordings = useEngineStore((state) => state.recordings);

  return recordings.flatMap((recording) =>
    [...new Set(recording.unsaved)].map((cause) => (
      <UnsavedTakeNotice
        key={`${recording.id}-${cause}-${recording.unsaved.length}`}
        name={recording.name}
        cause={cause}
      />
    )),
  );
};
