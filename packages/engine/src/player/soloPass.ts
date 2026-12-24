import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';

export type SoloPass = {
  begin: () => ControlledPromise<boolean>;
  complete: () => void;
  interrupt: () => void;
};

export const createSoloPass = (): SoloPass => {
  let current: ControlledPromise<boolean> | undefined = undefined;

  return {
    begin: () => {
      current?.resolve(false);
      current = createControlledPromise<boolean>();
      return current;
    },
    complete: () => {
      current?.resolve(true);
    },
    interrupt: () => {
      current?.resolve(false);
    },
  };
};
