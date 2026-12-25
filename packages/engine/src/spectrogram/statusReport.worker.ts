import { type SpectrogramStatus } from './protocol.cross.js';

export const createStatusReport = (
  send: (message: { status: SpectrogramStatus }) => void,
): ((status: SpectrogramStatus) => void) => {
  let last: SpectrogramStatus | undefined = undefined;

  return (status) => {
    if (status === last) {
      return;
    }
    last = status;
    send({ status });
  };
};
