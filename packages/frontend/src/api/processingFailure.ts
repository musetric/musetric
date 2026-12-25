import { create } from 'zustand';

export type ProcessingChange = 'pause' | 'resume' | 'retry' | 'order';

type ProcessingFailure = {
  change?: ProcessingChange;
};

export const useProcessingFailure = create<ProcessingFailure>()(() => ({}));

export const forgetProcessingFailure = () => {
  useProcessingFailure.setState({ change: undefined });
};

export const tellProcessingFailure = <Asked>(
  toChange: (asked: Asked) => ProcessingChange,
) => ({
  onMutate: forgetProcessingFailure,
  onError: (_error: Error, asked: Asked) => {
    useProcessingFailure.setState({ change: toChange(asked) });
  },
});
