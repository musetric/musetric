import { type MutationFunctionContext } from '@tanstack/react-query';
import axios from 'axios';

export type ChangeFailure = {
  refused: boolean;
  askAgain: () => void;
};

export const toChangeFailure = (
  error: unknown,
  context: MutationFunctionContext,
): ChangeFailure => ({
  refused: axios.isAxiosError(error) && error.response !== undefined,
  askAgain: () => {
    const { client, mutationKey } = context;
    const failed = client
      .getMutationCache()
      .findAll({ mutationKey, exact: true, status: 'error' })
      .at(-1);
    failed?.execute(failed.state.variables).catch((again: unknown) => {
      console.error('The change failed again', again);
    });
  },
});
