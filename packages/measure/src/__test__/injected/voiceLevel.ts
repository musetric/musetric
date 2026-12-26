import { isPlaying } from '@musetric/engine';
import { type VoiceRun } from '../voiceRun.js';
import {
  findCloseButton,
  findMenuButton,
  tapAt,
  tapClicked,
  waitForElement,
} from './controls.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { setOutput } from './output.js';
import { waitForProject } from './project.js';
import { watchProtocol } from './protocol.js';
import { epochNow, wait, waitUntil } from './samples.js';

const settingsText = 'Audio settings';
const titleText = 'Microphone volume';
const startText = 'Sing';
const doneText = 'Done';
const crossText = 'the cross';
const pollMs = 50;
const transitionMs = 500;
const settleMs = 300;
const closeMs = 5000;
const answerMs = 60_000;

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const readText = (element: Element) => element.textContent.trim();

const findByText = (root: ParentNode, selector: string, text: string) =>
  [...root.querySelectorAll(selector)].find(
    (element) => readText(element) === text,
  );

const findSettings = () =>
  findByText(document, '.MuiDrawer-paper h2', settingsText)?.closest(
    '.MuiDrawer-paper',
  ) ?? undefined;

const textSelector = '[role="status"] .MuiTypography-root';
const buttonSelector = 'button.MuiButton-sizeLarge';

const findDialog = () =>
  [...document.querySelectorAll('.MuiDialog-paper')].find(
    (paper) =>
      findByText(paper, 'h2', titleText) && paper.querySelector(buttonSelector),
  );

const readStepTexts = (dialog: Element) =>
  [...dialog.querySelectorAll(textSelector)].map(readText);

type VoiceStep = VoiceRun['steps'][number];

const kindOfText = new Map<string, VoiceStep['kind']>([
  ['Get ready', 'quiet'],
  ['Stay silent for a moment', 'quiet'],
  ['Keep singing', 'singing'],
  ['Listening', 'measuring'],
]);

const classify = (texts: string[]): VoiceStep['kind'] =>
  texts.flatMap((text) => kindOfText.get(text) ?? []).at(0) ?? 'answer';

const findRow = (settings: Element) => {
  const row = [...settings.querySelectorAll('button')].find((candidate) =>
    findByText(candidate, '.MuiTypography-root', titleText),
  );
  if (!row) {
    throw new Error(
      'The audio settings show no voice level: they show it once the microphone is allowed',
    );
  }
  return row;
};

const readRow = (settings: Element): VoiceRun['before'] => {
  const row = findRow(settings);
  const texts = [
    ...(row.parentElement?.querySelectorAll('.MuiTypography-root') ?? []),
  ]
    .map(readText)
    .filter((text) => text !== titleText);
  return { texts, enabled: !row.disabled };
};

const openSettings = async (input: InputBridge['send']) => {
  const shown = findSettings();
  if (shown) {
    return shown;
  }
  await input(tapAt(findMenuButton()));
  const item = await waitForElement(
    () => findByText(document, '[role="menuitem"]', settingsText),
    `menu item ${settingsText}`,
  );
  await wait(transitionMs);
  await input(tapAt(item));
  const settings = await waitForElement(findSettings, settingsText);
  await wait(transitionMs);
  return settings;
};

const closeSettings = async (input: InputBridge['send'], settings: Element) => {
  if (!settings.isConnected) {
    return;
  }
  await input(tapAt(findCloseButton(settings)));
  if (!(await waitUntil(() => !settings.isConnected, closeMs))) {
    throw new Error('A tap on the close button left the audio settings open');
  }
};

type VoiceSteps = {
  hooks: PageHooks;
  input: InputBridge['send'];
  run: Omit<VoiceRun, 'protocol'>;
};

const startAndWatch = async (steps: VoiceSteps, dialog: Element) => {
  const { hooks, input, run } = steps;
  const start = findByText(dialog, buttonSelector, startText);
  if (!start) {
    throw new Error(`The dialog of the voice level shows no ${startText}`);
  }
  let last = readStepTexts(dialog).join('\n');
  await setOutput(hooks, 'silent');
  const { clickedAt, tapped } = await tapClicked(input, start);
  await tapped;
  if (clickedAt === undefined) {
    throw new Error(`A tap on ${startText} did not click it`);
  }
  while (dialog.isConnected && epochNow() - clickedAt < answerMs) {
    const texts = readStepTexts(dialog);
    const joined = texts.join('\n');
    if (joined !== last) {
      last = joined;
      const kind = classify(texts);
      run.steps.push({ atMs: epochNow() - clickedAt, kind, texts });
      if (kind === 'answer') {
        return;
      }
    }
    await wait(pollMs);
  }
  throw new Error(
    dialog.isConnected
      ? `The dialog gave no answer ${answerMs / 1000} s after ${startText}`
      : 'The dialog closed before its answer',
  );
};

const closeStep = async (steps: VoiceSteps, dialog: Element) => {
  const { input, run } = steps;
  if (!dialog.isConnected) {
    return;
  }
  run.offered = [
    ...dialog.querySelectorAll(`${buttonSelector}:not(:disabled)`),
  ].map(readText);
  const done = findByText(dialog, `${buttonSelector}:not(:disabled)`, doneText);
  run.closedWith = done ? doneText : crossText;
  await input(tapAt(done ?? findCloseButton(dialog)));
  if (!(await waitUntil(() => !dialog.isConnected, closeMs))) {
    throw new Error(`A tap on ${run.closedWith} left the dialog open`);
  }
};

const singInDialog = async (steps: VoiceSteps, settings: Element) => {
  await steps.input(tapAt(findRow(settings)));
  const dialog = await waitForElement(findDialog, `dialog ${titleText}`);
  await wait(transitionMs);
  try {
    await startAndWatch(steps, dialog);
  } finally {
    await closeStep(steps, dialog);
  }
};

const setVoiceLevel = async (steps: VoiceSteps, settings: Element) => {
  const { run } = steps;
  try {
    await singInDialog(steps, settings);
    await wait(settleMs);
    run.after = readRow(findSettings() ?? settings);
  } catch (error) {
    run.failed = describe(error);
  }
};

export const measureVoiceLevel = async (
  hooks: PageHooks,
  input: InputBridge['send'],
): Promise<VoiceRun> => {
  const { engine } = hooks;
  await waitForProject(engine);
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  const settings = await openSettings(input);
  try {
    const run: Omit<VoiceRun, 'protocol'> = {
      before: readRow(settings),
      steps: [],
      offered: [],
    };
    const finishProtocol = watchProtocol(hooks);
    if (run.before.enabled) {
      await setVoiceLevel({ hooks, input, run }, settings);
    }
    return { ...run, protocol: await finishProtocol() };
  } finally {
    await closeSettings(input, findSettings() ?? settings);
    if (isPlaying(engine.store.get())) {
      await engine.player.stop();
    }
  }
};
