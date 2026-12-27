# @musetric/spectrogram

The frequency spectrogram and the pitch line on WebGPU. The engine draws them
in its spectrogram worker, and the lead pitch step of `@musetric/ai` runs the
same pitch tracker through `trackPitch`. A tracker that is used again and again,
as for the recording, is kept: `createPitchTracker`, since building its
pipelines holds the picture for up to 0.1 s on a phone. `toPitchLine` turns what
they give into one pitch every 10 ms, in cents.

## Pitch tracker

`src/fundamentalFrequency` computes the pitch line as a chain of compute
pipelines (`pipeline.ts`), each with an explicit bind group layout built from
the `kinds` of its spec by `computeBufferEntries`.

- A binding added to a shader is added to its `kinds` too.
- A pitch is looked for from 55 to 1760 Hz. Above `periodCheckFrequency` a
  candidate counts in full only while its own period fits within
  `periodCheckSlack` of the frame's best one, and over the next
  `periodCheckRange` its weight falls to zero. Without that, a note at C5 to B5
  whose second harmonic is louder than its fundamental was read an octave up.
- `voiceDb` is the loudness of the voice, in LUFS over both channels as the app
  measures it, 3 dB over the same sound on one. Where it is known, the line
  leaves out the pieces that never come within `faintDropDb` of it, such as the
  song from the headphones. A mapped source has one for each of its takes: a
  take can stand far under the lead, and by the loudness of the lead its singing
  would be left out as well. The lead itself is drawn without one: separation
  leaves little sound in its pauses, so the rule would mostly take quiet singing
  from it.

## Measuring the pitch line

```sh
pnpm --filter @musetric/spectrogram measure:pitch all --audio <file|dir>
```

`scripts/measurePitch.ts` scores the tracker against the neural reference
`musetric-pitch` of [musetric/lab](https://github.com/musetric/lab): the
accuracy (`src/__test__/pitchAccuracy.es.ts`), the line as a singer sees it
(`src/__test__/pitchLine.es.ts`) and the worst 5 s windows, into `tmp/pitch`.
A call without a stage prints the stages, `perf` among them, and the options.
It is run by hand, never in CI, with `ffmpeg` on `PATH`, in headless Chromium
under Vitest (`vitest.pitch.config.ts`), which the package skips on Linux.
