import { floorSeconds, isPlaying, singingSeconds } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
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
const rowButtonTexts = ['Calibrate', 'Calibrate again'];
const keepText = 'Keep';
const cancelText = 'Cancel';
const doneText = 'Done';
const leaveText = 'Not now';
const pollMs = 50;
const transitionMs = 500;
const settleMs = 300;
const closeMs = 5000;
const listenMs = 5000;
const answerSlackMs = 5000;
const answerMs =
  listenMs + (floorSeconds + singingSeconds) * 1000 + answerSlackMs;
const pieceAnswerMs = 60_000;

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const readText = (element: Element) => element.textContent.trim();

const findByText = (root: ParentNode, selector: string, text: string) =>
  [...root.querySelectorAll(selector)].find(
    (element) => readText(element) === text,
  );

const findSettings = () =>
  findByText(document, '.MuiDrawer-paper h6', settingsText)?.closest(
    '.MuiDrawer-paper',
  ) ?? undefined;

type VoiceStepWindow = {
  titleSelector: string;
  textSelector: string;
  buttonSelector: string;
  startText: string;
  quietText: string;
  singingPattern: RegExp;
  measuringText?: string;
  answerMs: number;
  closeTexts: (keep: boolean) => string[];
};

const roomStep: VoiceStepWindow = {
  titleSelector: '.MuiDialogTitle-root',
  textSelector: '.MuiDialogContent-root .MuiTypography-root',
  buttonSelector: '.MuiDialogActions-root button',
  startText: 'Start',
  quietText:
    'Stay silent while the background is measured. The song keeps playing.',
  singingPattern: /^Sing: \d+ s left$/m,
  measuringText: 'Measuring your voice…',
  answerMs,
  closeTexts: (keep) => (keep ? [keepText, cancelText] : [cancelText]),
};

const pieceStep: VoiceStepWindow = {
  titleSelector: 'h2:not(.MuiDialogTitle-root)',
  textSelector: '[role="status"] .MuiTypography-root',
  buttonSelector: 'button.MuiButton-sizeLarge',
  startText: 'Sing',
  quietText: 'Get ready',
  singingPattern: /^(Sing now|Keep singing, \d+ s more)$/m,
  answerMs: pieceAnswerMs,
  closeTexts: () => [doneText, leaveText],
};

const paperSelector = '.MuiDialog-paper, .MuiDrawer-paper';

const findDialog = (step: VoiceStepWindow) =>
  [...document.querySelectorAll(paperSelector)].find((paper) =>
    findByText(paper, step.titleSelector, titleText),
  );

type ShownStep = {
  dialog: Element;
  step: VoiceStepWindow;
};

const findStepButton = (shown: ShownStep, text: string) => {
  const button = findByText(shown.dialog, shown.step.buttonSelector, text);
  if (!button) {
    throw new Error(`The dialog of the voice level shows no ${text}`);
  }
  return button;
};

const readStepTexts = (shown: ShownStep) =>
  [...shown.dialog.querySelectorAll(shown.step.textSelector)].map(readText);

type VoiceStep = VoiceRun['steps'][number];

const classify = (
  step: VoiceStepWindow,
  texts: string[],
): VoiceStep['kind'] => {
  if (texts.includes(step.quietText)) {
    return 'quiet';
  }
  if (step.measuringText && texts.includes(step.measuringText)) {
    return 'measuring';
  }
  return step.singingPattern.test(texts.join('\n')) ? 'singing' : 'answer';
};

const findRowButton = (settings: Element) => {
  const button = [...settings.querySelectorAll('button')].find((candidate) =>
    rowButtonTexts.includes(readText(candidate)),
  );
  if (!button) {
    throw new Error(
      'The audio settings show no voice level: they show it once the microphone is allowed',
    );
  }
  return button;
};

const readRow = (settings: Element): VoiceRun['before'] => {
  const button = findRowButton(settings);
  const texts = [
    ...(button.parentElement?.querySelectorAll('.MuiTypography-root') ?? []),
  ]
    .map(readText)
    .filter((text) => text !== titleText);
  return { texts, button: readText(button), enabled: !button.disabled };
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

const startAndWatch = async (steps: VoiceSteps, shown: ShownStep) => {
  const { hooks, input, run } = steps;
  const { dialog, step } = shown;
  const start = findStepButton(shown, step.startText);
  let last = readStepTexts(shown).join('\n');
  await setOutput(hooks, 'silent');
  const { clickedAt, tapped } = await tapClicked(input, start);
  await tapped;
  if (clickedAt === undefined) {
    throw new Error(`A tap on ${step.startText} did not click it`);
  }
  while (dialog.isConnected && epochNow() - clickedAt < step.answerMs) {
    const texts = readStepTexts(shown);
    const joined = texts.join('\n');
    if (joined !== last) {
      last = joined;
      const kind = classify(step, texts);
      run.steps.push({ atMs: epochNow() - clickedAt, kind, texts });
      if (kind === 'answer') {
        return;
      }
    }
    await wait(pollMs);
  }
  throw new Error(
    dialog.isConnected
      ? `The dialog gave no answer ${step.answerMs / 1000} s after ${step.startText}`
      : 'The dialog closed before its answer',
  );
};

const closeStep = async (steps: VoiceSteps, shown: ShownStep) => {
  const { input, run } = steps;
  const { dialog, step } = shown;
  if (!dialog.isConnected) {
    return;
  }
  run.offered = [...dialog.querySelectorAll(step.buttonSelector)].map(readText);
  const chosen = step
    .closeTexts(run.keep)
    .find((text) => findByText(dialog, step.buttonSelector, text));
  if (chosen === undefined) {
    throw new Error(
      `The dialog offers nothing to close it: ${run.offered.join(', ')}`,
    );
  }
  run.closedWith = chosen;
  await input(tapAt(findStepButton(shown, chosen)));
  if (!(await waitUntil(() => !dialog.isConnected, closeMs))) {
    throw new Error(`A tap on ${chosen} left the dialog open`);
  }
};

const singInDialog = async (steps: VoiceSteps, settings: Element) => {
  await steps.input(tapAt(findRowButton(settings)));
  const dialog = await waitForElement(
    () => findDialog(roomStep) ?? findDialog(pieceStep),
    `dialog ${titleText}`,
  );
  const step = findDialog(roomStep) === dialog ? roomStep : pieceStep;
  const shown = { dialog, step };
  await wait(transitionMs);
  try {
    await startAndWatch(steps, shown);
  } finally {
    await closeStep(steps, shown);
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
  call: MeasureCalls['voiceLevel'],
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
      keep: call.keep,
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
