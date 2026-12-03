import { type Engine } from '@musetric/engine';

const loadMs = 30_000;
const projectPath = /^\/project\/(\d+)$/;

export const readProjectId = (): number | undefined => {
  const id = projectPath.exec(location.pathname)?.[1];
  return id === undefined ? undefined : Number(id);
};

const isLoaded = (engine: Engine): boolean => {
  const { statuses, frameCount } = engine.store.get();
  return (
    statuses.project === 'success' &&
    statuses.player === 'success' &&
    statuses.realtime === 'success' &&
    frameCount !== undefined
  );
};

const waitForLoaded = async (engine: Engine, loaded: boolean) => {
  if (isLoaded(engine) === loaded) {
    return;
  }
  const changed = Promise.withResolvers<void>();
  const unsubscribe = engine.store.subscribeState(() => {
    if (isLoaded(engine) === loaded) {
      changed.resolve();
    }
  });
  const timer = setTimeout(() => {
    const { project, player, realtime } = engine.store.get().statuses;
    changed.reject(
      new Error(
        `The project did not ${loaded ? 'load' : 'close'}: its status is ${project}, the player's ${player}, the host's ${realtime}`,
      ),
    );
  }, loadMs);
  await changed.promise.finally(() => {
    clearTimeout(timer);
    unsubscribe();
  });
};

export const waitForProject = async (engine: Engine) =>
  waitForLoaded(engine, true);

export const openProject = async (engine: Engine, projectId: number) => {
  if (readProjectId() !== projectId) {
    const closed = waitForLoaded(engine, false);
    history.pushState({}, '', `/project/${projectId}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await closed;
  }
  await waitForProject(engine);
};
