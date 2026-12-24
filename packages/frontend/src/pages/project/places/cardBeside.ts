import { appTheme } from '../../../app/theme/index.js';
import { oneLineScreen } from '../mix/rowLayout.js';
import { useProjectStore } from '../store.js';

const toQuery = (media: string) => media.replace('@media ', '');

export const besideScreen = `${oneLineScreen}, ${toQuery(appTheme.breakpoints.up('md'))}`;

const isDetailsClosed = (
  state: ReturnType<typeof useProjectStore.getState>,
): boolean => state.detailsView === undefined;

const matchBesideScreen = () => window.matchMedia(toQuery(besideScreen));

export const isCardBeside = (): boolean =>
  isDetailsClosed(useProjectStore.getState()) && matchBesideScreen().matches;

export const subscribeCardBeside = (listener: () => void): (() => void) => {
  const screen = matchBesideScreen();
  screen.addEventListener('change', listener);
  const unsubscribeDetails = useProjectStore.subscribe(
    isDetailsClosed,
    listener,
  );
  return () => {
    screen.removeEventListener('change', listener);
    unsubscribeDetails();
  };
};
