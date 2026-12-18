import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { microphoneAccessDenied } from '../../audioSession/engineAudioSession.js';
import { isPlaying } from '../../state.js';
import { rate } from './player.fixtures.js';
import { createSeam, type CreateSeamOptions, flush } from './seam.fixtures.js';

const open = async (options?: CreateSeamOptions) => {
  const seam = await createSeam(options);
  onTestFinished(() => {
    seam.close();
  });
  return seam;
};

const quantaOfSeconds = (seconds: number) => Math.round((seconds * rate) / 128);

describe('the commands of the player', () => {
  it('plays at a tempo set before the worklet booted', async () => {
    const seam = await open({
      before: (store) => {
        store.update((state) => {
          state.tempoRatio = 0.5;
        });
      },
    });
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.5));
    await seam.frame();
    const from = seam.position.read();
    await seam.run(quantaOfSeconds(1));
    await seam.frame();
    const moved = seam.position.read() - from;
    expect(moved).toBeGreaterThan(0.4 * rate);
    expect(moved).toBeLessThan(0.6 * rate);
  });

  it('fails a Play whose output does not wake and says the sound stopped', async () => {
    const seam = await open();
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    onTestFinished(() => {
      errors.mockRestore();
    });
    seam.failWake(new Error('The output did not resume in 5000 ms'));
    await seam.player.play();
    expect(errors).toHaveBeenCalledOnce();
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().outputClosed).toBe(true);
    expect(isPlaying(seam.store.get())).toBe(false);
  });

  it('starts the song only once the output tells where its sound is heard', async () => {
    const seam = await open();
    const reading = Promise.withResolvers<void>();
    seam.outputClock.whenRead = async () => reading.promise;
    const playing = seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    expect(seam.toWorklet).not.toContain('play');

    reading.resolve();
    await playing;
    expect(seam.toWorklet).toContain('play');
    expect(isPlaying(seam.store.get())).toBe(true);
  });

  it('fails a take whose output does not wake and says the sound stopped', async () => {
    const seam = await open();
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    onTestFinished(() => {
      errors.mockRestore();
    });
    seam.failWake(new Error('The output did not resume in 5000 ms'));
    await seam.player.record(1);
    expect(errors).toHaveBeenCalledOnce();
    expect(seam.host).toEqual([]);
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
    expect(seam.store.get().outputClosed).toBe(true);
  });

  it('keeps a take playing when the ack of an earlier seek comes after it began', async () => {
    const seam = await open();
    seam.player.seek(rate, 'player');
    const recording = seam.player.record(1);
    await flush();
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await recording;
    await seam.run(quantaOfSeconds(0.5));
    expect(seam.store.get().session).toBe('taking');
    expect(isPlaying(seam.store.get())).toBe(true);
  });

  it('keeps a take playing when a seek comes before the ack of its Play', async () => {
    const seam = await open();
    const recording = seam.player.record(1);
    await flush();
    seam.onPostToWorklet('play', () => {
      seam.player.seek(rate, 'player');
    });
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await recording;
    await seam.run(quantaOfSeconds(0.5));
    expect(seam.store.get().session).toBe('taking');
    expect(seam.store.get().take).toBe('recording');
    expect(seam.store.get().motion).toBe('rolling');
  });

  it('plays when Play is pressed while a Stop waits for its ack', async () => {
    const seam = await open();
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    const stopping = seam.player.stop();
    expect(seam.store.get().session).toBe('stopping');
    const playing = seam.player.play();
    await Promise.all([stopping, playing]);
    expect(seam.store.get().session).toBe('playing');
  });

  it('starts a take when Record is pressed while Play starts', async () => {
    const seam = await open();
    const playing = seam.player.play();
    expect(seam.store.get().session).toBe('starting');
    const recording = seam.player.record(1);
    await playing;
    await flush();
    expect(seam.store.get().take).toBe('arming');
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await recording;
    expect(seam.store.get().session).toBe('taking');
    expect(seam.store.get().take).toBe('recording');
  });

  it('cancels a take that arms while playing when Stop is pressed', async () => {
    const seam = await open();
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    const recording = seam.player.record(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    const stopping = seam.player.stop();
    seam.microphone.open();
    await Promise.all([stopping, recording]);
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
    expect(seam.host).toEqual([]);
  });

  it('says nothing of a take stopped while it arms when its microphone then fails', async () => {
    const seam = await open();
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    const recording = seam.player.record(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    const stopping = seam.player.stop();
    seam.microphone.fail(new Error('microphone-failed'));
    await expect(recording).rejects.toThrow('microphone-failed');
    await stopping;
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
    expect(seam.store.get().takeRefusal).toBeUndefined();
  });

  it('clears the notice of a take that could not start at the next Record', async () => {
    const seam = await open();
    const failed = seam.player.record(1);
    await flush();
    seam.microphone.fail(new Error('microphone-failed'));
    await expect(failed).rejects.toThrow('microphone-failed');
    expect(seam.store.get().takeRefusal).toBe('unstarted');
    const recording = seam.player.record(1);
    await flush();
    expect(seam.store.get().takeRefusal).toBeUndefined();
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await recording;
    expect(seam.store.get().take).toBe('recording');
  });

  it('stops when the microphone of a take begun while stopped fails to open', async () => {
    const seam = await open();
    const recording = seam.player.record(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    seam.microphone.fail(new Error('microphone-failed'));
    await expect(recording).rejects.toThrow('microphone-failed');
    expect(seam.store.get().takeRefusal).toBe('unstarted');
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
    expect(isPlaying(seam.store.get())).toBe(false);
    expect(seam.toWorklet).not.toContain('play');
  });

  it('plays on when the microphone of a take begun while playing fails to open', async () => {
    const seam = await open();
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    const recording = seam.player.record(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    seam.microphone.fail(new Error('microphone-failed'));
    await expect(recording).rejects.toThrow('microphone-failed');
    expect(seam.store.get().takeRefusal).toBe('unstarted');
    expect(seam.store.get().session).toBe('playing');
    expect(seam.store.get().take).toBe('none');
  });

  it('stops when the microphone of a try begun while stopped fails to open', async () => {
    const seam = await open();
    seam.player.openLoop({ fromFrame: rate, toFrame: 3 * rate });
    seam.player.lockLoop();
    const trying = seam.player.recordTry(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    seam.microphone.fail(new Error('microphone-failed'));
    await expect(trying).rejects.toThrow('microphone-failed');
    expect(seam.store.get().takeRefusal).toBe('unstarted');
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
    expect(seam.store.get().loopTryPhase).toBeUndefined();
    expect(seam.toWorklet).not.toContain('play');
  });

  it('stops when the song ends while a take arms and its microphone fails', async () => {
    const seam = await open();
    seam.player.seek(7.7 * rate, 'player');
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.1));
    const recording = seam.player.record(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    await seam.run(quantaOfSeconds(1));
    expect(seam.store.get().motion).toBe('stopped');
    seam.microphone.fail(new Error('microphone-failed'));
    await expect(recording).rejects.toThrow('microphone-failed');
    expect(seam.store.get().takeRefusal).toBe('unstarted');
    expect(seam.store.get().session).toBe('idle');
    expect(isPlaying(seam.store.get())).toBe(false);
  });

  it('ends a take whose song ended while it armed', async () => {
    const seam = await open();
    seam.player.seek(7.7 * rate, 'player');
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.1));
    const recording = seam.player.record(1);
    await flush();
    await seam.run(quantaOfSeconds(1));
    expect(seam.store.get().take).toBe('arming');
    expect(seam.store.get().motion).toBe('stopped');
    seam.microphone.open();
    await seam.run(quantaOfSeconds(0.5));
    await recording;
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
    expect(seam.store.get().takeRefusal).toBe('stopped');
    expect(seam.host).toEqual(['recording.start', 'recording.finish']);
  });

  it('stops a take whose playback fails after it began, with an error read as a denial', async () => {
    const seam = await open();
    const recording = seam.player.record(1);
    await flush();
    const failure = new Error(microphoneAccessDenied);
    seam.failWake(failure);
    seam.microphone.open();
    const rejected = expect(recording).rejects.toBe(failure);
    await seam.run(quantaOfSeconds(0.5));
    await rejected;
    expect(seam.host).toEqual(['recording.start', 'recording.finish']);
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
    expect(seam.store.get().microphoneAccess.status).not.toBe('blocked');
  });

  it('keeps a denied microphone as blocked, opens nothing and settles the Record', async () => {
    const seam = await open();
    const recording = seam.player.record(1);
    await flush();
    expect(seam.store.get().take).toBe('arming');
    seam.microphone.fail(new Error(microphoneAccessDenied));
    await expect(recording).resolves.toBeUndefined();
    expect(seam.store.get().microphoneAccess).toEqual({
      status: 'blocked',
      blocker: 'app',
    });
    expect(seam.store.get().microphoneAccessBoxOpen).toBe(false);
    expect(seam.store.get().session).toBe('idle');
    expect(seam.store.get().take).toBe('none');
  });

  it('drops a Play that waits when Stop is pressed after it', async () => {
    const seam = await open();
    await seam.player.play();
    await seam.run(quantaOfSeconds(0.2));
    const plays = seam.toWorklet.filter((type) => type === 'play').length;
    const stopping = seam.player.stop();
    const playing = seam.player.play();
    const stoppingAgain = seam.player.stop();
    await Promise.all([stopping, playing, stoppingAgain]);
    expect(isPlaying(seam.store.get())).toBe(false);
    expect(seam.toWorklet.filter((type) => type === 'play')).toHaveLength(
      plays,
    );
  });

  it('sends a message for each command at once, in the order of the commands', async () => {
    const seam = await open();
    const before = seam.toWorklet.length;
    seam.player.setTempoRatio(0.8);
    seam.player.setVoiceOctave(1);
    seam.player.setTrackVolume('lead', 0.5);
    seam.player.setTrackVolume('recording', 0.5);
    seam.player.setMetronomeEnabled(true);
    seam.player.setTransposeSemitones(2);
    await flush();
    expect(seam.toWorklet.slice(before)).toEqual([
      'setTempoRatio',
      'setVoiceOctave',
      'setTrackVolume',
      'setRecordingVolume',
      'setMetronome',
      'setTransposeSemitones',
    ]);
  });
});
