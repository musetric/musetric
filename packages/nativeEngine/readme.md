# musetric-native-engine

The native audio engine of the apps
([#1430](https://github.com/musetric/musetric/issues/1430)): the player's core
of [`musetric-dsp`](../dsp/readme.md) run on the audio thread of the
platform's output, so that the native engine plays the samples the browser's
worklet plays. The crate is a member of the Cargo workspace of
`packages/server`, whose `pnpm check:rust` checks it.

## Use

`open(sample_rate)` gives an `Engine` of three parts, each for one thread:

- `callback`, the audio thread's: `fill(output)` writes interleaved stereo
  frames of any count. It renders the player in quanta of 128 frames into a
  queue of one quantum, and at the start of each quantum applies up to 8 of
  the changes that arrived, in the order they were sent, at the output frame
  where the quantum starts.
- `control`, everything sent to the player in one order: the page's commands
  in the words of the player's codec (`musetric_dsp::player::words`), the
  words the worklet takes, and what changes the player's structure: the room
  for pages and tracks, the layout of a track, the takes, a page, the
  metronome and a restart. It prepares each change off the audio thread,
  takes back what the callback replaced, a page's buffer for the next page,
  and tells which track or page the callback refused.
- `events`, the words of the player's events, those the worklet posts, and
  whether the engine failed since the last read.

The feature `measure` adds the measure build's gain of the output and a fault
injected into the audio thread.

## Rules

- The callback allocates, locks and posts nothing: whatever changes the
  player's structure is built off the audio thread and swapped in, what it
  replaces goes back to `control` to be freed, and every queue is wait-free.
- An unread line of the playhead, which the next line replaces, is dropped
  and counted when its queue nears full; every other event keeps room of its
  own, and the engine fails only when 64 Ki words of them wait unread.
- The engine records nothing until its input comes
  ([#1495](https://github.com/musetric/musetric/issues/1495)): `control`
  refuses a take's commands.
- A panic in the callback is caught at its edge: the engine goes silent,
  `events` reports the failure after the words posted before it, and only a
  restart, which brings a new player, plays again.
- `tests/callback.rs` holds the native checks of the engine: every size of a
  callback plays what the player renders quantum by quantum, one order for
  commands and changes, a fault silences it until a restart, unread events
  stop nothing, and a refused track or word fails nothing.
