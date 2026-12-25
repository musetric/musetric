import { describe, expect, it } from 'vitest';
import { type CalibrationRun, createCalibrationRuns } from '../runs.js';

const createStage = () => {
  const started: CalibrationRun[] = [];
  const runs = createCalibrationRuns(async (run) => {
    started.push(run);
    await run.stopped;
    return !run.isStopped();
  });
  return { started, runs };
};

const settle = async () =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

describe('the runs of the calibration', () => {
  it('end when they are stopped', async () => {
    const { runs, started } = createStage();
    const run = runs.calibrate();
    await settle();
    runs.stop();
    await expect(run).resolves.toBe(false);
    expect(started).toHaveLength(1);
  });

  it('give way: the next begins when the one before has ended', async () => {
    const { runs, started } = createStage();
    const first = runs.calibrate();
    await settle();
    const second = runs.calibrate();
    expect(started).toHaveLength(1);
    await expect(first).resolves.toBe(false);
    await settle();
    expect(started.map((run) => run.isStopped())).toEqual([true, false]);
    runs.stop();
    await expect(second).resolves.toBe(false);
  });
});
