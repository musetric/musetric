import { assertDefined } from '@musetric/utils';
import { noop } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { endpoints } from './api/index.js';
import { queryClient } from './api/queryClient.js';
import { askBeforeUnload } from './app/askBeforeUnload.js';
import { readBootFailure } from './app/bootFailure.js';
import { blockContextMenu } from './app/contextMenu.js';
import { App } from './app/index.js';
import { keepSound } from './app/keepSound.js';
import { trackKeyboardInset } from './app/keyboardInset.js';
import { cancelPointersWhenLeft } from './app/leftPointers.js';
import { blockMouseNavigation } from './app/mouseNavigation.js';
import { blockPageZoom } from './app/pageZoom.js';
import { receivedSong } from './app/receivedSong.js';
import { holdScreenWhileWorking } from './app/screenWakeLock.js';
import { closeOverlaysOnBack } from './app/systemBack.js';
import { allowTextInteractionInFields } from './app/textInteraction.js';
import { engine } from './engine/engine.js';
import { keepLog } from './log/index.js';
import { initI18next } from './translations/index.js';

const runApp = async () => {
  keepLog();
  blockContextMenu();
  blockPageZoom();
  allowTextInteractionInFields();
  blockMouseNavigation();
  trackKeyboardInset();
  cancelPointersWhenLeft();
  closeOverlaysOnBack();
  receivedSong.listen();
  const rootElement = assertDefined(
    document.getElementById('root'),
    'Root element not found',
  );
  const splashScreen = assertDefined(
    document.getElementById('splashScreen'),
    'Splash screen not found',
  );
  await initI18next();
  const bootFailure = await engine
    .boot()
    .then(noop)
    .catch(async (error: unknown) => {
      console.error('Musetric did not start', error);
      return readBootFailure();
    });
  if (!bootFailure) {
    await queryClient.query(endpoints.project.list()).catch(noop);
    holdScreenWhileWorking(queryClient);
    askBeforeUnload();
    keepSound();
  }

  createRoot(rootElement).render(
    <StrictMode>
      <App bootFailure={bootFailure} />
    </StrictMode>,
  );
  splashScreen.remove();
};

await runApp();
