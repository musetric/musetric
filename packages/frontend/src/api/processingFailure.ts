import { type MutationFunctionContext } from '@tanstack/react-query';
import { create } from 'zustand';
import { type ChangeFailure, toChangeFailure } from './changeFailure.js';

export type ProcessingChange = 'pause' | 'resume' | 'retry' | 'order';

type ProcessingFailure = {
  failure?: ChangeFailure & { change: ProcessingChange };
};

export const useProcessingFailure = create<ProcessingFailure>()(() => ({}));

export const forgetProcessingFailure = () => {
  useProcessingFailure.setState({ failure: undefined });
};

export const tellProcessingFailure = <Asked>(
  toChange: (asked: Asked) => ProcessingChange,
) => ({
  onMutate: forgetProcessingFailure,
  onError: (
    error: Error,
    asked: Asked,
    _known: unknown,
    context: MutationFunctionContext,
  ) => {
    useProcessingFailure.setState({
      failure: { ...toChangeFailure(error, context), change: toChange(asked) },
    });
  },
});
