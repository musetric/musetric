export type PromiseResolve<T> = (value: T | PromiseLike<T>) => void;
export type ControlledPromise<T> = {
  promise: Promise<T>;
  resolve: PromiseResolve<T>;
  reject: (reason: Error) => void;
};

export const createControlledPromise = <T>(): ControlledPromise<T> => {
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  let resolve: PromiseResolve<T> = undefined!;
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  let reject: (reason: Error) => void = undefined!;

  const promise = new Promise<T>((targetResolve, targetReject) => {
    resolve = targetResolve;
    reject = targetReject;
  });

  return { promise, resolve, reject };
};
