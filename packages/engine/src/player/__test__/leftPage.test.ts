import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { type EngineKind } from '../../protocol.cross.js';
import { isPlaying } from '../../state.js';
import { stopWhenLeft } from '../leftPage.js';
import { rate, tryPlan } from './player.fixtures.js';
import { losePost } from './posts.fixtures.js';
import { createSeam, flush } from './seam.fixtures.js';

const open = async (engine: EngineKind = 'browser') => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  const page = new EventTarget();
  vi.stubGlobal('window', page);
  stopWhenLeft({
    opened: { engine },
    store: seam.store,
    project: {
      leavePage: () => {
        seam.host.push('left');
      },
    },
    player: seam.player,
    outputClock: {
      leave: () => {
        seam.host.push('rest');
        seam.turnOutput('suspended');
      },
      comeBack: () => {
        seam.host.push('wake');
      },
    },
  });
  const runSeconds = async (seconds: number) =>
    seam.run(Math.round((seconds * rate) / 128));
  return {
    ...seam,
    runSeconds,
    leave: async () => {
      page.dispatchEvent(new Event('pagehide'));
      await flush();
    },
    leaveAtPlay: () => {
      seam.onPostToWorklet('play', () => {
        queueMicrotask(() => {
          page.dispatchEvent(new Event('pagehide'));
        });
      });
    },
    comeBack: async () => {
      page.dispatchEvent(new Event('pageshow'));
      await flush();
    },
  };
};

describe('a page that is left', () => {
  it('says so first, then ends its take', async () => {
    const seam = await open();
    const recording = seam.player.record(1);
    await flush();
    seam.microphone.open();
    await seam.runSeconds(0.5);
    await recording;
    await seam.leave();

    expect(seam.host).toEqual([
      'recording.start',
      'left',
      'rest',
      'recording.finish',
    ]);
    expect(seam.store.get().take).toBe('none');
    expect(isPlaying(seam.store.get())).toBe(false);
  });

  it('begins no take that still waits for the microphone', async () => {
    const seam = await open();
    const recording = seam.player.record(1);
    await flush();
    await seam.leave();
    seam.microphone.open();
    await recording;

    expect(seam.host).toEqual(['left', 'rest']);
    expect(seam.store.get().take).toBe('none');
  });

  it('lets the take of an app go on, whose engine is not in the page', async () => {
    const seam = await open('native');
    const recording = seam.player.record(1);
    await flush();
    seam.microphone.open();
    await seam.runSeconds(0.5);
    await recording;
    await seam.leave();

    expect(seam.host).toEqual(['recording.start']);
    expect(seam.store.get().take).toBe('recording');
  });

  it('ends a piece sung with the song aside, which comes back as it was', async () => {
    const seam = await open();
    const line = { fromFrame: 4 * rate, toFrame: 6 * rate };
    seam.player.openLoop(line);
    const putBack = await seam.player.setAside();
    seam.player.setRange({ fromFrame: rate, toFrame: 3 * rate });
    const recording = seam.player.recordTry(1, tryPlan);
    await flush();
    seam.microphone.open();
    await seam.runSeconds(0.5);
    await recording;
    await seam.leave();

    expect(seam.host.slice(1)).toEqual([
      'left',
      'rest',
      'recording.finish',
      'try.drop',
    ]);
    expect(seam.store.get().take).toBe('none');
    await putBack();
    expect(seam.store.get().range).toEqual(line);
    expect(seam.position.read()).toBe(line.fromFrame);
  });

  it('stands a song where it was left, and a Play goes on from there', async () => {
    const seam = await open();
    await seam.player.play();
    await seam.runSeconds(2);
    const heard = seam.player.readHeardFrame();
    await seam.leave();

    expect(seam.host).toEqual(['left', 'rest']);
    expect(seam.store.get().transport).toMatchObject({
      playing: false,
      busy: false,
    });
    const left = seam.position.read();
    expect(Math.abs(left - heard)).toBeLessThan(0.05 * rate);

    await seam.comeBack();
    expect(seam.host).toEqual(['left', 'rest', 'wake']);
    expect(seam.position.read()).toBe(left);

    seam.turnOutput('running');
    await seam.player.play();
    await seam.runSeconds(0.5);
    expect(isPlaying(seam.store.get())).toBe(true);
    const gone = seam.player.readHeardFrame() - left;
    expect(gone).toBeGreaterThan(0);
    expect(gone).toBeLessThan(0.6 * rate);
  });

  it('ends a start whose answer was lost, and the next Play plays', async () => {
    const seam = await open();
    seam.onPostFromWorklet('setPlaying', losePost);
    seam.leaveAtPlay();
    await seam.player.play();
    expect(seam.toWorklet.at(-1)).toBe('stop');
    expect(seam.store.get().transport).toMatchObject({
      playing: false,
      busy: false,
    });

    await seam.comeBack();
    seam.turnOutput('running');
    await seam.runSeconds(0.5);
    expect(seam.player.readHeardFrame()).toBe(0);
    await seam.player.play();
    await seam.runSeconds(0.5);
    expect(seam.player.readHeardFrame()).toBeGreaterThan(0);
  });
});
