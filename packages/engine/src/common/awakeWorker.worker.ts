const collections = new FinalizationRegistry<undefined>(() => {
  collections.register({}, undefined);
});

export const keepWorkerAwake = (): void => {
  collections.register({}, undefined);
};
