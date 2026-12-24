import { type FC, useState } from 'react';
import { TakeNotice } from '../TakeNotice.js';
import { correctTake, type TakeCorrection } from './correctTake.js';
import { useCorrectionTexts } from './useCorrectionTexts.js';

export type TakeCorrectionNoticeProps = {
  correction: TakeCorrection;
  onClose: () => void;
};

export const TakeCorrectionNotice: FC<TakeCorrectionNoticeProps> = (props) => {
  const { correction, onClose } = props;
  const texts = useCorrectionTexts();
  const [waiting, setWaiting] = useState(false);

  return (
    <TakeNotice
      severity='info'
      {...texts.offer(correction.addedDb)}
      disabled={waiting}
      onAction={() => {
        setWaiting(true);
        void correctTake(correction).then((answered) => {
          setWaiting(false);
          if (answered) {
            onClose();
          }
        });
      }}
      onClose={onClose}
    />
  );
};
