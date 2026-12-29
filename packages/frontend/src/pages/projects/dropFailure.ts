import { create } from 'zustand';

type DropFailure = {
  tryAgain?: () => void;
};

export const useDropFailure = create<{ failure?: DropFailure }>()(() => ({}));

export const setDropFailure = (failure: DropFailure | undefined) => {
  useDropFailure.setState({ failure });
};
