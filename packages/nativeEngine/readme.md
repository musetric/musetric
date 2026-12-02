# musetric-native-engine

The native audio engine of the apps
([#1430](https://github.com/musetric/musetric/issues/1430)): the player's core
of [`musetric-dsp`](../dsp/readme.md) run on the audio thread of the
platform's output, so that the native engine plays the samples the browser's
worklet plays. The crate is a member of the Cargo workspace of
`packages/server`, whose `pnpm check:rust` checks it.

## Use

`open(sample_rate)` gives an `Engine` of four parts, each for one thread:

- `callback`, the audio thread's: `fill(output)` writes interleaved stereo
  frames of any count. It renders the player in quanta of 128 frames into a
  small queue, and at the start of each quantum applies what arrived, at the
  output frame where the quantum starts.
- `commands`, the page's commands in the words of the player's codec
  (`musetric_dsp::player::words`), the words the worklet takes.
- `data`, what changes the player's structure: the room for pages and tracks,
  the layout of a track, the takes, a page, the metronome, and the measure
  build's gain and fault. It prepares each off the audio thread and takes back
  what the callback replaced, a page's buffer for the next page.
- `events`, the words of the player's events, those the worklet posts, and
  whether the engine failed since the last read.

## Rules

- The callback allocates, locks and posts nothing: whatever changes the
  player's structure is built off the audio thread and swapped in, what it
  replaces goes back to `data` to be freed, and every queue is wait-free.
- A panic in the callback is caught at its edge: the engine goes silent,
  `events` reports the failure after the words posted before it, and only
  `data.restart()`, which brings a new player, plays again.
- `tests/callback.rs` holds the native checks of the engine: every size of a
  callback plays what the player renders quantum by quantum, a fault silences
  it until a restart, and the codec refuses what is not a command.
