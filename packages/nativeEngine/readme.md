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
  queue of one quantum, and at the start of each quantum applies what
  arrived, in the order it was sent, at the output frame where the quantum
  starts: up to 8 commands and up to 1024 changes in all, so that pages sent
  ahead of a command never delay it.
- `control`, everything sent to the player in one order: the page's commands
  in the words of the player's codec (`musetric_dsp::player::words`), the
  words the worklet takes, and what changes the player's structure: the room
  for pages and tracks, the layout of a track, the takes, a page, the
  metronome and a restart. It prepares each change off the audio thread,
  takes back what the callback replaced, a page's buffer for the next page,
  and tells which track or page the callback refused, keeping up to 256
  refusals between two reads and counting the rest. What a failed engine
  drops is not a refusal.
- `events`, the words of the player's events, those the worklet posts, and
  whether the engine failed since the last read.

`capture::capture(options)` opens the microphone in two parts:

- `Capture`, the audio thread's, which `control.set_capture` sends to the
  callback. At the start of each quantum it reads, without waiting, what a
  `Reader` of the platform holds, in the frames and at the rate of the device,
  into the ring of `musetric_dsp::capture`, and gives the player 128 frames at
  48 kHz: those captured `latency_frames` before the quantum is heard. A phone's
  microphone passes its processing after the ring.
- `CaptureClock`, which stays with the thread that reads the positions of both
  streams, some 50 times a second. `follow` takes a moment of each, which say at
  which frame of the device the output's frame 0 lay, and the median of the last
  15 takes the noise of the readings away, so the conversion of the rate gathers
  no error. A drift of the two clocks is steered away, a quarter of the error in a
  second. `is_ready` says that the capture gave the player its first whole
  quantum: `control` refuses a take before that.

An output that stood plays on at another place, and so does a device that numbers
its frames anew. Two readings in a row that lie more than 1.5 ms off and agree
begin the new place half way between the last reading of the old one and the first
of the new one. The take reads what was heard `latency_frames` ago, so it learns
of the new place before it gets there, changes to it at that frame, and
`Losses::jumps` counts it. A smaller error is steered away, a quarter of it in a
second. One over 5 ms never is: a capture nobody heard for a while, as beside a
failed engine, goes to its place at once, which is a jump too.

A platform's `Reader` gives one channel:

- `read` fills what the device holds, without waiting, and says the `Run` and the
  device's frame of the first sample. It ends at a break in the frames, so a short
  read does not mean that no more is there; an empty one does.
- A `Run` is a stretch of one rate and one numbering of frames. A device that
  changes its rate, or numbers its frames anew, begins the next one: its number
  goes up, its frames may begin at any, and a read never crosses from one to the
  other. The clock is told of the run of every position.
- Within a run the frames go forward. One whose frames go back all the same begins
  the ring anew, which is a jump.
- It says nothing of a microphone that is lost: the platform tells that apart, as
  an output does by `Failure`.

Every run has a ring of its own, which the clock's thread builds. It builds the
ring of the next number at the same rate before that run begins, so a device that
only numbers its frames anew does not wait for the thread. The ring of a run that
changes the rate, or skips a number, is built at the first position of the run;
what is read before that waits, and the rest stays with the platform. So a rate acts
from the frame where it began, not from the moment when it became known. The old run
is heard to its last frame and the new one from its first, by a place of its own,
which its first reading gives and the next ones refine. The pause between the two
counts as lost, and what of the new run passed before its place was known as late.
A run whose ring is ready before its first reading comes goes on right after the old
one's last frame, and that reading moves it.

Where the take changes from one stretch of sound to another, or to silence, the
difference between their levels fades out over 256 frames, so that nothing clicks.
A frame that has not come when it is due is late: the player goes on in place
without it.

A capture set in the middle of a take goes on with it at its own `latency_frames`,
and what was not heard between the two is missing.

`monitor::monitor(options)` gives a `Monitor`, the user's own voice in the output
([#1496](https://github.com/musetric/musetric/issues/1496)), which
`control.set_monitor` sends to the callback, and a `MonitorWatch` of its counts, or
refuses a `cushion_frames` outside 1 to 2048. It needs a `Reader` of its own, never
the capture's, so the take reads what it read without it:

- Each call of `fill` reads all that the reader holds, whatever the level and also
  beside a failed engine, since an input of AAudio's MMAP that is not read for 80 ms
  runs over and stays a whole buffer behind. It adds the newest frames to both
  channels of what the call plays, after the song and not in its quantum, which would
  hold them up to 128 frames more: the voice is heard one call and
  `cushion_frames` after the frame was captured, at any size of a call. The caller
  gives a cushion of at least the microphone's burst; a smaller one leaves gaps.
- It plays once it holds a call and the cushion, and from then on keeps the cushion:
  what a faster microphone heaps up beyond another cushion for 0.1 s, or beyond 50 ms
  at once, is dropped, also after a stall that ran over its ring of 8192 frames. A
  call longer than the ring holds beside the cushion and those 50 ms stays silent,
  drains the microphone and is counted in `counts().long_calls`. A slower microphone
  that leaves the voice short, a break in the frames, and a new run are gaps, after
  which it waits for the cushion again. Each change of the frames joins through the
  seam of the take, and a monitor taken back or replaced fades out over one more
  call, so nothing clicks; while the output calls no `fill`, it waits in the callback
  with its reader until the next call.
- A run of another rate than 48 kHz is refused until a run of 48 kHz comes, and
  samples no microphone gives are silent. `control.set_monitor_level` sets its level,
  reached over one call; a failed engine plays it at zero. `control.set_monitor_reverb`
  takes a `reverb::Choice` of dsp, a kind and a level, and adds that reverb of
  [#1496](https://github.com/musetric/musetric/issues/1496) to the voice before its
  level, reached over one call, or over its first 1024 frames in a longer one, since
  the reverb runs in pieces of 1024 frames: dry by default and at 0, kept when it
  comes while the engine is failed, and its tail rings on after the voice and is cut
  with it when the voice is muted. A frame where the song and the voice, its reverb
  with it, would pass full scale together lowers both at once by one gain, so the
  voice keeps its level against the song, and both come back with a time constant of
  50 ms, within 0.1 dB some 200 ms after a cut of 6 dB; under full scale nothing
  changes, the song alone included.
- `MonitorOptions::curve` takes a `microphone::MicrophoneCurve` of dsp, the curve
  of a phone's model that the take of its built-in microphone passes: the monitor
  runs it on each sample it stores, so the voice is heard through it.
- While `MonitorWatch::listen` is on, each sample the monitor stores, after its
  curve and before its level and its reverb, also goes to a ring of 0.5 s that `take_listened` empties,
  and those that found no room are counted.
- A reader that panics, or gives more frames than it was asked for, ends the
  monitor alone: the callback gives it back, `counts().failed` says so, and the song
  and the take go on.

The feature `measure` adds the measure build's gain of the output, a fault
injected into the audio thread, and `times`, how many calls of `fill` took how
long since the engine opened, in steps of a hundredth of a millisecond. A step
is named by its lower edge, and the last one, 49.99 ms, holds all that took
longer. It also meters the monitor (`MonitorWatch::take_levels`): the peak and
the squares of the voice from the microphone and of the voice in the output, the
lowest gain of the guard of full scale, the frames where it cut, as the sum reached
full scale, and the frames it played under 1, which go on while it comes back.

## The engine of an app

`native::Native` plays the parts above through the output of a platform,
behind the app's Cargo feature `native-engine`, which every app but the Linux
one always takes ([#1579](https://github.com/musetric/musetric/issues/1579),
[#1497](https://github.com/musetric/musetric/issues/1497),
[#1498](https://github.com/musetric/musetric/issues/1498),
[#1499](https://github.com/musetric/musetric/issues/1499)),
on three threads of its own beside the platform's audio thread:

- the output's, which opens, reads and closes the stream. It tries the
  platform's attempts to open one in order, closes each before it opens the
  next, and keeps the first that gives a position within 500 ms, since the
  page's clock of the output comes from it; the last one has 2 s for it. It says
  which attempt it took and why it passed over the others, reads the position 50
  times a second, and asks for a wider buffer after an underrun. A stream that
  asked for no frames while the song played, for longer than its buffer and a
  burst and 10 ms at least, stands: the clock tells the page where the sound
  was heard when the stream last asked (`Clock::stand`), until it asks again
  or another one opens, and the page's cursor waits there
  ([#1832](https://github.com/musetric/musetric/issues/1832)). The time is read
  before the position, so a thread that the system does not run between the two
  tells no stand of an output that plays. A burst rendered
  while the callback's lock was taken, or whose callback failed, is silence that
  is heard only when the output plays it: the clock takes it off the place heard
  as it sounds, not when it is written, and tells a stand where it begins, so the
  cursor waits through it rather than running on and stepping back
  ([#1917](https://github.com/musetric/musetric/issues/1917)). A preallocated
  history keeps up to 16,384 busy bursts apart. If it fills, or render calls
  overlap, the clock combines the unavailable part as one stretch ending at
  its last busy frame, then resumes the separate history. The count wraps after
  2^32 busy frames in one turn. At 48 kHz the history holds at least 682 ms of
  alternating one-frame busy and successful renders. The callback publishes
  its total before a history slot; the output reads that total before draining
  the slots and accounts for a slot not yet published. Overlapping callbacks
  suspend separate history until the output reads a stable count and latest
  end. A stream the
  platform lost, as when headphones come or go, or whose position stood still
  for 500 ms, since a platform can stop one without a word, it closes and opens
  again by the same attempts, until one sounds; after 2 s without sound it
  begins no other. A stream that sounds for less than 2 s does not start them
  anew, but after the first such one in a row it tries once in any case.
  Before it opens another, it asks the platform what became of the output
  (`Output::change`), as
  [player.md](https://github.com/musetric/headquarters/blob/main/player.md)
  wants ([#1683](https://github.com/musetric/musetric/issues/1683)): for an
  output that is gone, a song that plays stops where it was heard, so none of it
  reaches the output that comes next, the page hears of the stop at once, before
  another output opens, and the next Play goes to that one. Where it was heard
  is the stand the page was told, or without one the place that the output's
  last clock puts at the first report of the loss, no further than what was
  written ([#1926](https://github.com/musetric/musetric/issues/1926)). A take
  that runs stops the song for any loss and is cut (`Cut::Output`), since it was
  timed through the old output. The cut take ends once it has heard the voice up to
  the stop, or after 1.5 s (`FLUSH_LIMIT`) if the platform takes longer to open the
  next output or opens none: an iPhone takes 0.75 to 0.8 s for headphones plugged
  in, and the page hears of the change only then. Until an output opens, a take
  that still records gets no time of the output, only the commands are taken, so
  its end never reaches the page before the change does. Otherwise the song
  follows the output that took over, or the one the platform could not tell about.
  An output that is gone
  while nothing plays counts as a pause too: the page sees no change, but a Play
  or a Record pressed before the page heard of it starts nothing on the output
  that comes next, and the next press plays there.
  An output that is gone while it opens is met the same way: the song stops and
  starts nowhere until the next Play, and a take that the opening was for is
  cut. So a Play that waits for an opening, after a `REST` or a loss, never
  sounds on the output that comes next instead. Such a take is cut with the song
  for an output that takes over meanwhile too, but goes on through a change the
  platform cannot tell about if the same device opens again: on iOS that may be
  its own microphone joining the unit. A Record asks for its take before its Play, and a take that ended first
  counts as a pause, so that Play starts nothing either.
  Meanwhile it plays the player to nobody: the song waits where it was rendered
  to, so what the old stream still held is not heard, the output's time goes on,
  and the commands are taken except while the platform opens a stream. An
  attempt plays silence until it is kept. Then the song starts a new line of the
  playhead from where it waited, by the new output's delay. The page hears which
  path the sound came back through and after how long, or for a song that does
  not play, that the output opened again, and then the output's clock at once,
  since the report makes it forget what it read of the old one. Both wait for
  the messenger, the only thread that posts clocks: a clock of the old output
  that it still holds could otherwise reach the page after them.
  If none sounded, a song that was playing is paused at its place and the page
  is told; nothing is opened then until the next Play, the page's or the
  system's, which has 2 s of its own. A platform that has a `REST` gets there
  without a loss too, once nothing has sounded for that long and, with the
  callback held, the player neither plays nor has a command waiting. A stream
  lost there waits for the Play too, and a widened buffer is asked for again
  after it, as after a loss. With a `REST` of zero the engine starts as if its
  output had rested since the start: the first Play waits for a position and
  adds the new stream's delay, since the page has no clock yet;
- the pages': `pages::Loader` reads the pages that the player's window asks
  for, the nearest in the song first, whatever track it is of, from the host
  (`pages::Masters`, the stems' FLAC masters and the takes' WAV pieces) or from a
  try that the process holds (`pages::Sound::Held`), and puts them through
  `control`. A page read under an older
  layout of the tracks than the one `control` holds, after a project or the
  takes changed during the read, is never put;
- the messenger's: `messenger::Messenger` posts the events to the page every
  5 ms, the clock of the output every 100 ms, with the report of a return, and at
  once when it is the first one, over 5 ms off the line of the last one, or the
  first or the last of a stand, and a
  failure for a fault, for words lost with it and for a track or page the engine
  refused. A clock can leave its line right after a stream starts, where no
  stream before it says that its first positions are early. The output's thread
  leaves the messenger the clock and the report under one lock, so the page never
  reads a clock on the wrong side of a return. It sleeps and is never parked: on
  Windows a park with a timeout ends on a tick of the system's timer, after 16 ms,
  and a seek waits for two of them. `Clock::ahead` is how far the output is filled
  past the place heard right after a burst: the most of the last 500 readings,
  some 10 s, against the place heard now, so a delay that changes shows at once.
  Until the next burst it falls by a whole one, 33 ms on the power saving path of
  the Galaxy S24. The page gets a clock every 100 ms, which is three such bursts,
  so out of its own readings it would take one point between two bursts, always
  the same, for the delay.

The commands, the mount and the takes come from the page through the Tauri
commands of `packages/app`, on the threads those run on.

The system's card and buttons command the player past the page, which the system
freezes in the background. `remote::Remote` puts Play, Pause, the one order of a
button that is both, and a seek among the page's commands. Its calls only queue
them, so the system's main thread may make them, and they work like the page's: a
Play waits for a page of the song that is not read yet and opens an output that was
closed. They answer with what refuses them: no loaded song, a closed engine or a
full queue.

`remote::Card` is told what to show:

- `show` gives whether the song plays, how fast, how long it is, and the place of it
  that is heard at that moment, by the output's own clock, with the delay of the
  headphones in it. It is called from the first Play on, whenever that differs from
  what was shown last and the time passed since: at Play, Pause, a seek, another
  tempo, the end of the song, a lost output and its return. While the song simply
  plays on, it is not called. A song that plays and waits, held by a finger or for a
  page of it, has the speed 0.
- `clear` is called when the song is closed or another one is, and when the engine
  closes, as it does with its window, or is opened anew.

On Android the app gives the first the media session's orders and the losses of the
audio focus. When the system says that the sound is about to turn to the speaker
(`ACTION_AUDIO_BECOMING_NOISY`, as headphones go), the app stops the song through
`Remote::lose_output` before it turns, and a take that runs is cut with
`Cut::Output`, as for an output that is gone.
The second goes to the media session and its notification, whose title comes from
the page.

On iOS `apple/interruptions.rs` gives the first a Pause for what the system tells an
app, from the start of the engine to its end, whether a stream is open or not:

- A call, Siri, an alarm or the sound of another app interrupts the audio session. The
  stream takes the same notice for a loss, so it closes at once, and the Pause is taken
  before any attempt to open another, whichever of the two was told first. The end of
  the interruption starts nothing, whatever it recommends.
- An app without `audio` among its `UIBackgroundModes` may not play off the screen. iOS
  fades it out, tells it of no interruption and plays on from there when the app is
  back, so the song stops at the notice that the app left the screen. With the mode it
  plays on.
- What covers the app and what leaves it is told to the voice, not to the song:
  `cover_app(true)` when the app is about to be no longer active, `leave_app(true)` in
  the background, sooner than the page learns of it, and both are taken
  back when the app is active again. The notices tell it, since the state of the app
  still reads active inside the first of them.
- The output in use is gone while no stream has the song: from a Play, a loss or a
  stream that closes to open again with the microphone, until the next one takes the
  song over, which would then start on the speaker. The notice's previous route tells
  what was in use, so headphones that played nothing stop nothing. A stream that has
  the song tells of its own loss instead, so the song stops once, and a take is cut for
  the output.

On macOS `apple/sleep.rs` gives the first a Pause for the Mac's sleep, and ends a take
at once through `Microphone::lose`, as an interruption fails the input on iOS:

- The Mac that goes to sleep stops the song.
- A closed lid stops the input and the output of the built-in device at once, while
  the Mac sleeps only seconds later, so a lid that closes stops the song too when the
  Mac is to sleep for it, as the root domain of IOKit's power management tells. A lid
  closed on a Mac that stays awake, as on an external display and power or with sleep
  turned off, which the root domain's `SleepDisabled` tells, and screens that sleep
  after a while without input stop nothing.
- The wake starts nothing: only Play or Record goes on.

On macOS and iOS `apple/card.rs` is both, for the card that the system shows in its
Control Center and on the lock screen, and the page has no part in it:

- The app names the song once the engine took its mount, with the project's name and
  picture read from the host. Each mount makes the name before it stale, so one that is
  read late never reaches the card of another song. The card does not wait for it, and
  it forgets the name when the engine closes.
- The picture is cut down to 1024 pixels on its longer side as it is read, off the main
  thread, so the card holds 4 MiB of it at most. A project without a picture, or with
  one the system cannot read, gets the app's own.
- The card is on the system from the first Play until `clear`, and only then does the
  system send the app its orders: Play, Pause, the one of a button that is both, and a
  seek. The other commands are turned off. An order goes to the engine at once, on the
  main thread, and its refusal is the answer to the system.
- Everything else about the card happens on the main queue in the order it was told.
  The place is counted on to the moment the system is given it, and kept within the
  song.
- macOS is told whether the song plays. iOS judges that by the output alone, which is
  open there only while a song plays.

`apple/media_player.rs` declares the few classes of MediaPlayer that this takes.

The page is told no orders but where the player is, so after a sleep of any length
it takes the last state and sends nothing back:

- A seek of the system counts a revision, as a seek of the page does, and the page
  takes a revision above its own for its place. The end of the song counts one too,
  as the page counts it.
- `pauses` in an ack counts the system's pauses. The page sends back with its Play
  the count it had heard of when Play was pressed, and a Play with a smaller one
  plays nothing: it was pressed before the pause was heard of.
- After an order of the system, a Stop of the page leaves the song where the player
  has it, not where the page last saw it.
- A Play of the system while a take closes waits in the player until the take is
  flushed. A Pause, a second press of the one button for both or a Stop of the page
  takes it back; the stops for the output that the take lost do not.
- A range that was played once plays in a circle at the system's Play, as at the
  page's, and the page takes a song that it did not start for that.

`Native::microphone` is an `input::Microphone`, which opens the microphone for a
take on a fourth thread and needs no hold on the `Native` while it waits:

- `open` answers once the callback hears sound that has its place, about 0.5 s on
  a phone, with the device the system gave and `latency_frames`, the round trip
  through which it hears the song: the latency of the output at that moment and
  150 ms, the margin measured on both phones
  ([#1495](https://github.com/musetric/musetric/issues/1495)). It refuses an output
  without a position, beside which a take would have no place, and gives up on a
  microphone that is silent for 3 s.
- An output that rests, as one with a `REST` of zero does between a Stop and the
  next Play, stays open while a microphone is open, and one opened then opens it
  without a Play, so that the microphone has positions to be placed by. The
  microphone opens only once the output is open again, never by the position it
  left when it rested. Once the microphone closes, the output rests at the next
  Stop, or at once if the song stands.
- The thread ties the two streams 50 times a second by their positions. When the
  stream fails, it lets the callback read what was captured to the end; when the
  position stands for 3 s it does not wait for that, nor when `lose` says that the
  system took the microphone, which also fails an opening that waits for the
  output. Then it cuts the take, gives the capture back once the take has ended or
  after 2 s, closes the microphone, and only then says why through the request's
  `lost`, which the app tells the page with the number of the microphone. `lost`
  runs on this thread and only passes the word on: a `close` or an `open` inside it
  would wait for the thread it runs on, forever.
- An output that stays slower than the round trip for half a second, as when the
  system names a slower default output while the microphone is open, would leave
  the microphone deaf: each of its frames would come too late. A take holds the
  round trip of its microphone from its start until the microphone closes, even
  after the take ended. While it is held, a slower output closes the microphone
  and cuts the take if it still runs (`Cut::Output`). Before the first take, the
  round trip moves to the latency of the output and the margin, and the capture
  hears through it from then, so the level and the calibration hear the song
  again. The request's `moved` tells the page the new `latency_frames` on this
  thread before the capture hears through it, while the engine's state is held, so
  the page hears of the move before any notice heard through the new round trip;
  like `lost`, it only passes the word on. An output that opens again, as when
  headphones are pulled and the speaker takes over, may stay in time by less than
  its own burst, and a calibration would then end by the first readings beyond it.
  So the round trip moves at once when the new opening leaves less than 40 ms of
  the margin. A take on a microphone whose round trip moved after `open` answered
  is refused (`Refused::MicrophoneMoved`), since the page has timed it by the old
  one. The page shows nothing for it and nothing retries it: the user presses Record
  again, which opens a new microphone. A move before the answer is in the answer.
- The page lays a take by the calibrated correction of its pair of output and
  microphone, which it looks up right after `open` answered, so the engine
  remembers the device that played at the answer (`Granted::device_id`). A take
  that starts while another device plays records nothing, and one that started
  ends before another device sounds, whatever the platform told of the change:
  both end with `Cut::Output`, and the song pauses, so that the Play of the take
  starts nothing ([#1723](https://github.com/musetric/musetric/issues/1723)).
  A microphone that is ready while no output is open belongs to the next one that
  opens, since the page already sees that one in its list: on iOS the microphone
  itself makes the output open again, maybe on another route. After a `REST` the
  microphone opens only beside the new output. The same device opened again
  changes nothing, and an output that names no device counts as the same, such as
  one that AAudio leaves unspecified on Android.
- `close` and the next `open` return when the device is released, and interrupt an
  opening that waits. An `open` asked while a `close` waits begins after it, so one
  microphone never takes back the capture of the next. The reader comes back from
  the callback before the stream closes, so the audio thread never closes one.
- The request's `number` names the microphone, and `close` takes the number of the
  one to close: it closes it only if it is still the one open, under the lock in
  which `open` replaces it, so a close that waited behind a newer opening leaves
  the newer one. The engine's own closes, as of a microphone that an absent page
  left open, close whichever is open.
- Beside an output that is lost and does not come back, no callback gives the
  reader back. `close` returns after 0.5 s then, and the device stays open until
  the engine closes. The reason told there names the microphone, which gave no
  sound, though it is the output that stands.
- `counts` has the frames lost, late and jumped over, and the overruns the
  platform tells.

A take goes to the store of the host in the same process and never through the
page. `Native::start_take` takes the words of `StartRecording` and gives the
engine a `take::TakeStore`; `command` refuses those words. It asks for the store
with whether the song reaches the microphone: the device's own microphone
(`Input::is_built_in`, or a phone's, which the page names), under the built-in
speaker that the output opened on (`Output::is_built_in_speaker`, which Android
answers through `know_outputs` and Windows by the kind of the endpoint). The
output and the microphone stay the pair they were through the take, since any
change of either cuts it,
so the answer holds for every piece of the take
([#1897](https://github.com/musetric/musetric/issues/1897)). Such a take starts the
player's writer with `played`, and the store gets beside every chunk, through
`TakeStore::write_played`, the song the speaker played while it was sung, at the
same place and in two interleaved channels. The messenger hands the
store every chunk as it comes, and `finish` with a `TakeReport`: what cut the take,
if the singer did not end it, where it is silent though the singer sang: frames
that were lost and quanta that are missing within a second of each other are one
gap, and how many of its samples the capture clamped or silenced. The take is whole to its last frame whatever ends it:

- a flush, or the start of the next take;
- a microphone that is lost (`Cut::Microphone`);
- a page that does not answer for 10 s (`Cut::Page`). While a take runs or a
  microphone is open, `Page::ask` asks the page once a second, and `Native::answer`
  is its answer. An absent page's microphone without a take is closed;
- a store that shut (`Cut::Host`) or has more than 10 s waiting (`Cut::Store`);
- an output that became slower than the round trip of the take for half a second
  (`Cut::Output`), since the take would miss its end, and one that is lost while
  the take runs, at once and before another opens;
- a fault of the engine (`Cut::Engine`), and an engine that closes
  (`Cut::Closing`), which waits up to 2 s for its take.

A cut stops the song too, and the store has what was sung until then. The gain of
the recording, `Native::set_input_gain`, stands after the phone's processing and
moves to its new value within a quantum.

A try of a loop is a take that stays out of the recording until the singer puts it
there, so its store is memory: `loop_tries::LoopTries` holds the sung passes of the
loop, outside the `Native`, so that an engine opened anew still plays them. A
`LoopTryPage` shows a try while it is sung and hears its end. The page reads the whole
try once it ended, draws it and gives it to the host when the singer inserts it, and
tells with `LoopTries::keep` which tries it still lists; a try that the pages' thread
still reads goes when that track goes.

The level of the microphone and the calibration of the latency hear what a take
hears, after the phone's processing and before the gain. The callback only copies
each quantum for them and adds the clicks of a calibration to the output; the
messenger does the rest:

- `Native::watch_input_level` tells the page the level of every 1024 frames, and one
  zero when the microphone is gone.
- `Native::start_voice_level`, `sing_voice_level` and `finish_voice_level` measure
  the singer's voice level ([#1886](https://github.com/musetric/musetric/issues/1886))
  by the `voice_level::VoiceLevelMeter` of [`musetric-dsp`](../dsp/readme.md),
  which the browser's worklet runs too: the start needs an open microphone and hears
  the room until the mark of the singing, a quantum that did not reach the messenger
  counts as lost, and the finish answers within 2 s what the meter heard, or why it
  heard nothing. A calibration and the measure hear the same quanta side by side.
- `Native::calibrate` runs the `calibration::Session` of
  [`musetric-dsp`](../dsp/readme.md), which the browser's worklet runs, and tells the
  page each `Notice`. It needs an open microphone and begins with the first quantum
  that is heard. The latency it measures is the whole way of the take, the round trip
  of the microphone and what the positions of the streams do not know, so it takes
  the place of both. A quantum that did not reach the messenger fails it, since a
  click could have been in it, and so does a round trip that moved during it, since
  its clicks would be measured through two; the page, told of the move first, says
  that the output plays later. A `Failed` names which of these, or a failed audio
  thread, or an input that is not finite, and the page logs that reason. Each
  `Notice` goes with the round trip through which it heard, and the page saves the
  latency against that one: a round trip that moves after the last quantum of a
  calibration can reach the page before its `Done`, which was still measured
  through the old one. A `Done` that measured nothing through a later round trip
  than the one the page searched behind also says that the output plays later,
  since the move came before its clicks; a move after them leaves their verdict.

The tap of the input hands the page what the microphone gave, at its own rate,
while the page asks for it with `Native::tap_input`: the page opens it while a take
records, to draw the take in progress before the host's socket places it, and a
measure build keeps it open to time the microphone.

- The callback taps each read as it stores it, before the margin that the take
  waits out, so a sample reaches the page as late as the device gives it. It copies
  the read with its place in the output's frames into a ring of 65,536 frames, as
  many as one quantum can read, and never waits: a read that finds no room is
  dropped and counted, and the messenger logs how many frames. A read that has no
  place yet is not tapped.
- The messenger sends what came once it lasts 10 ms, or once a step brings no more,
  so nothing waits for the next microphone. It runs the processing of a phone's own
  microphone over them, with a state of its own, so that they sound as the take
  does; the callback is spared it, since after a stall one quantum can bring a
  second of samples. Each chunk carries the time of the output's clock at its first
  frame, and another begins after a gap or at another run of the device.
- A device whose clock moved is followed as late as the take follows it.

The measure build counts the allocations of the callback with
`assert_no_alloc`, and on macOS and iOS those of the microphone's callback in the
same count. It also lets a test hold the callback's lock (`AudioThread::hold`).

## The output of a platform

A platform implements `output::Output` in a module of its own, which holds every
call into the platform's interface, and `lib.rs` names it `System`:

- It gives the audio thread two channels of floats at 48 kHz, the rate of every
  master, or refuses the attempt: the engine has no resampler at its output.
- `open` takes the system's id of the output the user chose, or none for the
  system's default, which the stream then follows. One rule decides every
  opening: the chosen output while `has_device` says the system has it, the
  default otherwise. A chosen output that goes away thus leaves the song on the
  default, and an opening after it comes back plays there again, unless the page
  has chosen the default meanwhile, as the app's does. `Native::choose_output` opens
  a new choice at once while a stream is open, also in the `REST` after a Pause, as
  an output that took over, so that a take running then is cut. One made after the
  stream closed waits for the next Play. Where the chosen output does not open, the
  engine goes back to the one before and answers with the reason. A platform whose
  system routes the sound, Android's and Apple's, takes no notice of the id.
- Its audio thread calls `AudioThread::render` and nothing else of the engine,
  with any number of frames. The callback is behind a lock that the audio thread
  tries and never waits for: the output's thread takes it only between two
  streams. `Failure::report` says from any thread that the stream is lost, by
  the platform's code or one of the module's own, never 0, and keeps when it
  was first told. Every code told is
  weighed, so a later one does not hide that the output is gone or that another
  took over. A code that `reopens` names, as when the iPhone's microphone joins
  its unit, opens the same attempt again rather than the next.
- `change` tells by the code of a loss what became of the output:
  `DeviceChange::Gone` when it is no more, `TakenOver` when another took its
  place while it is still there, as when the user or the system chose another,
  and `Unknown`, which every platform answers until it tells more. The song stops
  for the first and follows the others. `change_unopened` tells the same by the
  code alone when `open` failed, so that no output is there to ask. Where the code
  leaves open which of the first two it was, as a Mac's changed default does, the
  answer is `TakenOver`: a take stops for both.
  Only what was reported by the time `open` returns counts, so a platform whose
  calls can fail before its notice of the loss comes asks for itself and reports it.
- A `Position` says which frame of the stream is heard at which moment of the
  platform's monotonic clock, the one `clock_nanos` reads, and how many frames were
  written by when. It goes on while only silence is rendered, and every frame it
  counts went through `AudioThread::render`.
- `underruns` counts the gaps since the stream opened, and after `widen`, which
  does nothing at the capacity, the `granted` buffer is the one in force. A
  `widen` answers every gap until it returns, and only a later one asks for
  another. One that the platform refuses is the last of its stream: the old
  buffer plays on, and only the log is told.
- `REST` is how long after the last frame was heard the stream is closed until the
  next Play, and `None` keeps it open. Android, Windows and macOS have 30 s: an
  open stream keeps the phone or the laptop awake, and opening one takes 100 to
  160 ms on a phone, 70 to 500 ms on Windows and 60 to 110 ms on a Mac, which a
  Play after a shorter pause does not pay. iOS has
  `Duration::ZERO`, since an open stream takes the sound from the other apps there: the
  engine starts without one, a stream that is lost while nothing plays is not opened
  again before a Play, and a pause ends the attempts to open one. The player goes on
  meanwhile as over a loss, and over a sleep of any length its time is moved in one
  step.
- Dropping it closes the stream. What a platform still calls after that plays
  silence and reaches no player, and the memory it reads outlives it. `rest` closes
  it so after its last sound, not after a loss, and a platform may keep there what
  opens the next one sooner: iOS keeps its audio session and its stopped unit.
- `keep_fast`, which the output's thread calls 50 times a second, keeps the audio
  thread where it renders fast, on a platform that would move it elsewhere. It
  hears the player's load: at rest, the song as it is, or the song stretched,
  which is most of what a callback ever does.
- `VOLUME_TURN` says where the system's volume turns the sound it plays, for the
  song kept beside a take on the speaker: `Native::hear_system_volume` places
  each change there, from the moment the system told of it. Android's mixer
  turns it at a lead of 624 frames over the frames written
  (`VolumeTurn::OverWritten`). The built-in speaker of a laptop on Windows turns
  it at the frame that sounds when the system tells (`VolumeTurn::OverSounding`):
  in 13 turns of its endpoint volume between 30 and 15 %, heard through the
  laptop's own microphone, it sounded 1 ms before to 6 ms after the system told,
  some 2,000 frames behind the frames written, since the codec turns it in its
  hardware. A platform that says nothing refuses the news.

On Android it is `aaudio.rs`: first a shared stream of power saving, kept only
where Android puts it on the built-in speaker, then an exclusive stream of low
latency with the stereo channel mask, which MMAP takes where the system has the
mask (API 32), then a shared one with a count of two channels, and last the same
without low latency. On the speaker, power saving is the system's deep buffer,
the one path that carries the maker's processing of the speaker; the paths of low
latency leave it out, and the speaker plays a song quieter than other players do.
The deep buffer costs about 0.2 s more between the stream and the sound, as a
microphone in the room hears it: 217 ms on the OnePlus 9RT and 195 ms on the
Galaxy S24 Ultra. `Granted` says such a stream is `processed`, so the page keeps
the calibration of the speaker apart from the one of its fast path. On any other
output the stream of power saving is closed before it starts, and the next
attempt opens.
A stream starts with at least 6 ms of buffer, at least two bursts: the Galaxy S24
Ultra wakes its audio thread up to 5.5 ms late now and then, which the two
bursts of 2 ms of its MMAP stream did not cover. On the OnePlus 9RT the two
bursts, 8 ms, are the least: at 6 ms and at 4 ms its output underran within three
minutes.
A position timed before the stream started counts as none: after a silence the
OnePlus 9RT first answers a new stream with the last time of the output from
before its standby, seconds old.
The first positions after that can be Android's own estimate, 21 ms early on the
9RT's Legacy stream, and they run at the stream's rate, so no two of them give it away.
They are not read more often: since no position goes back, each early one read holds the
next. For `SETTLES` after an opening, a position that puts the sound over 5 ms sooner
than the last stream of the same path and device did is not told, and the song takes its
turn by that stream's delay.
On Bluetooth headphones Android knows the place of the sound only later. When they
connected while a song played on the 9RT, it told the place in its own mixer for the
first 0.28 s, 11 ms from the ear. Then it held that place for 0.17 s more, until the
sound, 235 ms from the ear, came up to it. So on an output that `Output::is_bluetooth`
names, the cursor starts by a supposed delay: the one the last Bluetooth output had, or
250 ms before there was any. What the output tells is taken once it has not moved for
0.1 s and is at least half the supposed delay, and after `BLUETOOTH_SETTLES` whatever
it is, for headphones that really are that quick.
Since a data callback can come after `AAudioStream_close` returned, what it reads
is never freed and gives silence from then on.
AAudio disconnects a stream both when its device goes and when another output takes
over, as when headphones are plugged in, so `change` asks the app whether the
device the stream opened on stays among the system's outputs (`follow_outputs`):
`Gone` when it does not, `TakenOver` when it does, and `Unknown` for any other loss
or when the app does not answer in 300 ms. The device is the one read at the open:
after the disconnect a Legacy stream, as on the OnePlus 9RT, already names the
device that took over. The system can take a pulled device off its list only after
the disconnect, about 20 ms later on the 9RT, and the app does not wait for it. It
also takes a device for gone when `ACTION_AUDIO_BECOMING_NOISY` came before the
disconnect, and for one that stays when another output was added within the last
second. A device it took for one that stays and that then leaves the list stops the
song through `Remote::lose_output` before the new output is open.
A stream that opened and does not start asks the same before it is closed, and when
its device is gone reports the module's own code, which `change_unopened` knows.
One that does not open at all names no device.
`cores.rs` keeps its audio thread on the cores with at least half the capacity
of the fastest one, and while the player stretches the song on the fastest
alone: on the others the Galaxy S24 Ultra keeps too low a clock for it, and on
the slow ones a callback can take longer than its burst plays. At rest the
thread has every core again. While the song plays the cores are set once a
second, since the system gives a thread its cores anew as the app comes and
goes. The OnePlus 9RT switches its fastest core off about once a second and lets a
thread that was bound to it run on any other, the slow ones too, so a thread found
elsewhere goes to the first set at once, and after the second time it stays there
until the song rests. Ten seconds alone on the fastest core clear the count. Where
the capacity of a core cannot be read, the thread runs where the system puts it.

On Windows it is `wasapi.rs`: a shared stream on the output that is the system's
default when it opens, at the smallest period `IAudioClient3` gives, then, where
the device mixes at another rate or another count of channels, with the system's
own conversion. Each attempt asks for the raw mode, which leaves out the effects of
the device's driver; where the device refuses it, the attempt opens the usual
stream and says so in the log, and the path it reports names the mode. A speaker
whose usual mode carries effects that its raw mode lacks opens in the usual mode
(`wasapi/speaker.rs`): a laptop's own speakers are tuned by the maker with those
effects, and without them they play a song quieter than other players do. A
speaker is an output whose form factor says so, and the effects are those that
Windows lists for each mode; an interface whose output carries the same in both,
as a USB one, and headphones stay raw. Those effects delay the sound by tens of
milliseconds that neither the clock of the stream nor its latency counts, so
`Granted` says the output is `processed`, and the page keeps the calibration of
such an output apart from the raw one. Windows has
no words for the codes of the audio client, so the reason of a failure names the
code and says what it means (`wasapi/failure.rs`). Its audio
thread runs as "Pro Audio" of the multimedia scheduler, wakes once a period and
keeps written the fewest whole periods that hold 256 frames. WASAPI counts no
underruns, so the thread takes one when the stream's clock falls behind the
performance counter by more than half a period between two groups of 8 readings.
When the system's own audio engine misses periods, that clock goes wrong by some of
them and stays so. The frames that the system took from the buffer, less the position,
lie between the mix and the sound, and that distance can't change while a stream is
open: `Lead` takes it from the first 8 readings, and what a later group has more or
less is taken back from the position. The first readings can be wrong too, so the
stream is reset in place, which puts its clock right, after its first second without
a sound and a second after each gap, as soon as nothing sounds (`Calm`).
A stream on the default is lost when the system names another default output, so
that the next one opens there, as `apple/device.rs` does on a Mac; a stream on a
chosen output does not follow the default, and is lost with its device. What became
of the output is its state in Windows: one that is unplugged, disabled or removed is
gone, and one that is still active when the default moved was taken over. An output
that is still active when its stream fails, as after a change of its format, stays
`Unknown`. An opening that fails leaves no output to ask, so the audio thread asks
before it returns and reports an output that is gone by a code of its own.
What an endpoint is, the engine reads from its bus, its form factor and the jacks
of its connector (`wasapi/kind.rs`), for the mark of a take and for the app's list
of devices alike. An endpoint on Bluetooth is that, one on a software bus (`ROOT`
or `SWD`) is a software one, and one whose form is headphones or a headset is worn.
The built-in speaker or microphone is an endpoint of the speaker's or the
microphone's form, not on USB, whose connector describes at least one jack and
every one of them as an integrated device: a laptop's own speakers and microphone
say so, its headphone jack and an interface's outputs say jack, and the outputs of
a maker's software say integrated device from the bus `SWD`
([#1897](https://github.com/musetric/musetric/issues/1897)). An endpoint whose
jacks cannot be read is never built in. The output's mode keeps its own rule, the
form factor alone. `SystemVolume` (`wasapi/volume.rs`) follows for the app the
volume of every built-in speaker, on a thread of its own: each one's level in
decibels as a gain, or silence where it is muted, once when it starts and at
every change the system tells of.
The arithmetic of its periods, `periods.rs`, builds and is tested on every system.
The output's thread, which a lost stream has to wake, is parked, so there it reads
the position 32 times a second.

On macOS and iOS it is `apple/output.rs`, over the system's output unit, which takes
48 kHz and converts to the rate of the device. What only one of them has is in a
module of the same shape, the `Route`; the unit, the positions, the clock and the
output know neither:

- `apple/device.rs` on a Mac: the HAL's device that is the default one when the stream
  opens, its latency, its buffer and its listeners. The buffer, this process's own, is
  all that the engine sets of it. A device that dies is gone, and so is one that the
  system leaves as its default when it is dead by the time the engine asks, as it is
  when a plug is pulled; a default that moves while the device is still alive, chosen by
  hand or by the system for headphones that come, took over. A device can die while
  it is being set up, and a call can then fail before the HAL's notice comes, so
  every opening that fails asks whether its device is still alive, by the id it
  began with: the default may already be the next one. A listener of a device that
  is gone goes with it, so the HAL's answer that the device is no more,
  `kAudioHardwareBadObjectError`, is no failure to stop listening.
- `apple/session.rs` on an iPhone: the app's audio session, which the engine alone
  configures and which is active while the stream is open. `category` is the one place
  that names what the session is for: to play and record from the output's first
  opening, so that a take never changes it under a playing unit, on the speaker rather
  than the receiver, with Bluetooth headphones only as an output, to AirPlay, and not
  mixed with other apps.
  The rate and the buffer are only preferred there, and the buffer in force is read
  back. At a pause the unit stops but stays initialized, and the session stays active
  with it for 30 s: a Play within them only starts the unit again, on the same output
  and buffer, about 70 ms sooner than a new one. The card follows the unit, not the
  session, so it shows the pause at once. After the 30 s, or at once for an output that
  was lost or heard the microphone, the session goes, and the other apps are not told
  that they may play again: a player that the song interrupted would play in that
  pause. In a suspended app it goes only once the app runs again.
  Headphones that are gone are no interruption: iOS makes one of them for the app whose
  card it shows unless the session says no, and the song would stop or not by the card.
  The unit moves to another output by itself, as to headphones that connect, but the
  stream keeps the latency and the channels of the one it opened on. So after each
  notice of the route `apple/port.rs` compares the two: another output, rate, latency
  or count of channels is a loss, and another category on the same output is none.
  The notice's reason tells what became of the output it left: an old device that is
  no longer available, or no route left for the category, is gone, so headphones that
  are pulled out stop the song; a new device, or an override of the output, took over;
  any other reason, another category among them, is unknown.

What both keep:

- The buffer is a time, 128, 256, 512 or 1024 frames of the stream, asked of the system
  in its own measure: seconds of the session, or whole frames of the device's rate. A
  driver may give a longer one, so `widen` asks for the first of these times that is at
  least half as long again as the buffer in force. A request that leaves the buffer as
  it was counts as refused.
- `widen` asks right after a callback, from a thread that is awake: on a Mac the change
  tears the sound at another moment. A tear of its own is not counted as a gap.
- A gap is a jump of the stamp. iOS calls missed cycles back to back, mostly without a
  jump, so there a callback that ends after the time of its own stamp is a gap too, and
  a row of them one.
- A gap asks for a wider buffer only where the widest one would cover it. A longer one
  is a pause by the system, such as when the app leaves the screen, or a stuck callback.
  On a Mac it asks only with the HAL's notice of an overload,
  `kAudioDeviceProcessorOverload`, which comes within 2 ms of the late callback's end:
  a gap that has none yet waits one more callback for it, and one that no notice
  follows is a pause by the system, however short.
- The unit maps channels and mixes none, so a route with one channel gets the mix of
  the two in both.
- A position is the callback's stamp plus the latency of the route. The stamp holds the
  unit's own already. The clock of the output is the one the stamps are in.
- A handler that the system calls, the observer of a notice included, gets its data
  through the gate of `apple/gate.rs`, which frees it only once no call is inside and
  lets no later one in.

`apple/coreaudio.rs` holds the safe wrappers of the HAL, `apple/permission.rs` those of
AVFAudio's permission to record on both systems, and the microphone capture of
`packages/app` is built on them. `access.rs` reads and asks for the access to the
microphone without opening it: by that permission on Apple's systems, and on Windows
by the system's privacy settings through `AppCapability`, which tells a desktop app
whether its microphone is allowed, blocked or still to be asked.

## The microphone of a platform

A platform implements `input::Input` beside its output, and `lib.rs` names it
`SystemInput`:

- `open` gives the part that stays with the input's thread and a
  `capture::Reader`, which goes to the callback of the output. `read` runs on the
  audio thread: it neither waits nor allocates, and gives one channel of floats
  with the number of their first frame. The rate may be any: the engine converts
  it. The first `Run` has the number 0 and the rate that was granted.
- A `position` says which frame of which run was captured at which moment of the
  clock that the positions of the output use, in the numbers `read` gives.
- A failure comes by `Failure::report`, from any thread, the reader's too.
- The request's `phone` names the model of an Android phone and the ids of its
  built-in microphones: the sound of those takes the model's processing, the sound
  of a headset does not.

On Android it is `aaudio/microphone.rs`: a shared stream of one channel in the
ordinary mode with `VOICE_PERFORMANCE`, since a fast input gives no positions on
the OnePlus 9RT, and with a buffer of 0.5 s, so that a callback that stands for
300 ms loses nothing. The position comes from `AAudioStream_getTimestamp`, the one
getter that AAudio's
[guide](https://developer.android.com/ndk/guides/audio/aaudio/aaudio#thread-safety)
does not call safe between threads. Only the input's thread calls it, and beside
the reads of the callback it changes nothing but a counter of its own: a legacy
stream answers under the lock of its `AudioRecord`, an MMAP one from an atomic
pair.

On Windows it is `wasapi/microphone.rs`: a shared stream of one channel at 48 kHz,
which the system converts from the device's own format, polled, with a buffer of
0.5 s. It asks for the raw mode as the output does, and opens the usual stream
where the device refuses it. Whether it is the built-in microphone it reads from
the kind of its endpoint, as the output does. The callback of the output takes
the packets of the device itself, one at a time, and keeps the rest of one for its next read. Every
packet gives the device's number of its first frame and the moment it was captured
on the performance counter, the clock of the output's positions; the callback
leaves the last pair in a `latest::Latest`, which the input's thread reads as its
position without a lock. A packet that the system marks as a break after the first
one counts as an overrun. The COM interfaces of the stream go to the output's
thread: both threads are in the multithreaded apartment. A stream that Windows
refuses with `E_ACCESSDENIED`, as it does while its privacy settings keep the
microphone from desktop apps, fails the opening with `input::MICROPHONE_ACCESS_DENIED`,
the name the page reads as a microphone the app may not hear.

On macOS it is `apple/microphone.rs`: an IO procedure of CoreAudio's HAL on the
device itself, with no voice processing and at the device's own rate. The device is
the one the request names by its UID, or the
system's default input, read once: the engine stays on it when the default
changes, while its output follows the default. A cycle goes through `apple/ring.rs`, which both Apple
systems share: it writes its first channel into a wait-free ring of one second,
beside a mark of its run and its first frame in the device's sample time; a cycle
that finds the ring full is dropped and counted as an overrun. A cycle whose first
frame comes before the end of the one before, as when the device restarts its IO
after a sleep or a change, begins a new run; one that comes later stays in the run,
and the frames between are lost. The position is the last cycle's sample time at its
host time less the input latency, on the host clock that the output's positions use:
here the device's and the stream's. A device that goes away fails the input
through a listener like the one that watches the output's device. A device that
changes its rate does not: the same listener reads the new rate and the latency
there, and the next cycle begins a run at that rate, which the capture converts as
it converts the first. What it cannot read it reads again for 40 ms, less than a
listener being closed waits for: a rate or a latency it still cannot read fails the
input, as does a device found gone meanwhile. Cycles of the new rate that come
before the listener hears of it stay in the old run. The HAL's answer that a device
is no more, `kAudioHardwareBadDeviceError`, is no failure to stop or release the
microphone.

On iOS it is `apple/remote_input.rs`: bus 1 of the output's own RemoteIO unit, with
no voice processing, so that both directions run on one IO cycle and one sample
clock. It refuses to open without the permission to record, so the engine never
asks for it. Opening puts the ring into one of the two places of `unit_input.rs`,
one for a take's microphone and one for the voice of monitoring, which each cycle
passes to both. Bus 1 can be enabled only on a unit that is not initialized, so
every opening of the unit decides it, by the port that the session plays to and
before the unit starts:

- For a take or a calibration it is enabled on every port, and an output that plays
  without it fails with a code that reopens it at once with the same buffer.
- A take ends with the unit that it was sung through, so the next unit opens without
  its microphone (`Output::end_take`), also while the page has not closed it yet. A
  new microphone asks for it anew.
- For the voice it is enabled only while monitoring awaits it
  (`FastInput::await_output`) and only on headphones, so headphones that are plugged
  in open with the microphone at once and the song has one gap, and the speaker or
  Bluetooth never opens with it. The session moves to the chosen microphone first,
  so that no input changes under a running unit. The system does not say whether a
  USB port is headphones or loudspeakers, so one counts as headphones only where
  `request.usb_headphones` says that the user confirmed them.
- A unit that does not start with the microphone of the voice alone opens once more
  without it: the song plays on, and monitoring ends with the reason.

The unit's input callback pulls one channel at 48 kHz into a buffer allocated at the
opening, with the input's own stamp, and passes it to the ring as on a Mac, less the
latency of the session's input, which every opening of the unit and every opening of
the input reads anew with the session active. Every opening of the unit begins a new run. A cycle that the unit does
not render, or that finds the slot taken, counts as an overrun. Closing the input
empties its place, and the bus stays enabled until the unit closes at the next Stop.
The request's device is the UID of one of the session's available inputs, made the
preferred one, or the system's choice; Bluetooth microphones are not among them, since
the session leaves out HFP, which would take the song down to its rate. An
interruption, a reset of the media services, and a route that moves to another input
fail the input at once; a route that lists no input, as one may while the session is
inactive between two openings, does not. `apple/session_ports.rs` gives the app the
session's available inputs, the current one, the outputs of the route and a watch of
their changes and of the engine's activation of the session, in the engine's category,
each named by its port with " (Bluetooth)" after a Bluetooth one, as a Mac names its
devices; `apple/permission.rs` asks for the permission to record once, when it is
undetermined, and opens the app's settings.

## Monitoring

`native.monitoring()` gives the `monitoring::Monitoring` of the engine, which plays
the user's own voice in the output through a `Monitor` of the callback
([#1496](https://github.com/musetric/musetric/issues/1496)), from a microphone of
its own, never the take's. `open::<F>(request)` closes what it played before and
starts a thread that answers once: `OpenedMonitoring::Heard` with the voice's
delay, `OpenedMonitoring::Muted` while it waits for headphones, or a
`monitoring::Refusal`. A refusal is the kind of an output that is not headphones,
an output of no known kind, a delay later than the rule, a delay that is unknown, or
any other failure with its reason, so that the page can say each in its own words:

- Where `request.current` tells an output that is not headphones, it answers `Muted`
  at once, opens no output for that and waits for headphones as below.
- Else it waits up to 3 s for an output that plays, and asks `request.route` the kind of
  the output's device (`Granted::device_id`). Only wired and USB headphones pass, a
  bare USB device only with `request.usb_headphones`, since it may drive
  loudspeakers: the speaker, Bluetooth, HDMI, an output of another kind, one that does not tell its
  device and one whose kind cannot be asked, as when `request.route` panics, answer
  `Muted` with the reason, open no input and wait for the next opening of the
  output. Each new output is asked again: a new kind of refusal is told to
  `request.changed`, headphones open the voice as below and tell its delay, and any
  other failure then is told to `request.lost`.
- The request's `phone` is a take's: the voice of one of its built-in microphones
  passes the curve of its model, the one its take passes, and a headset's passes
  none.
- While it runs it holds `F::await_output`, so that a platform whose microphone is
  the input of the output's own unit opens both at once.
- It opens the fast input `F` only then, under a running output, and hands its
  reader to the callback at once, with a cushion of the input's burst: an MMAP input
  of AAudio started before the output runs, or not read for 80 ms, runs over and
  stays its whole buffer behind. After 150 ms, an input behind by more than a call of
  the output and 4 of its bursts is closed and opened again, up to 3 times.
- The fast input of the OnePlus 9RT gives no timestamps, so what it needs is known
  from measurements on that phone (`UNTIMED_INPUTS` of `input.rs`): an age of 120
  frames, the 1 ms after which a sound can be read and half of its burst of 3 ms, and
  a cushion of two bursts, since with one the voice broke off 4 times in 9 minutes and
  with two not once. The same input of another phone without timestamps is closed and a
  timed one opened in its place, since its age is unknown: with another preset it was
  60 ms on the same 9RT.
- Its number is the input's delay by its timestamps, the cushion, the output's
  delay by its position and `request.output_correction_frames`, the part of the
  output a calibration of the route measured beyond its position: a USB headset
  holds more than its position shows. A route with no calibration takes
  `Granted::untold_frames` in its place, what calibrations found on that kind of
  path, so the number does not say too little: 10 ms on an MMAP output (the Galaxy
  S24 Ultra in USB headphones), 16 ms on a legacy one (the speaker of the OnePlus
  9RT), 0 on an iPhone, whose session counts it all. A voice later than `request.most_frames`, or one whose
  delay is unknown, is refused, and its input closed: the voice is heard only once
  its delay passed.
- A delay is too late only when it stays so for 2 s, wherever it is judged. Till then
  the voice is silent and nothing is told: after a stall of the phone the output tells
  a delay of 70 ms and more for up to a second, and its own again after that.

Then it follows the voice every 20 ms:

- Each opening of the output has a number (`Started::opening`), counted before the
  stream starts. The monitor plays only while the output's opening is the one whose
  route was checked, and starts each new opening at level zero, so a new output
  hears no voice until its route is known. A route that is refused mutes it and
  closes its input, so no microphone stays open that nothing hears, and it waits as
  at the opening: the next headphones open the input again and tell its delay. A
  delay that stays past the rule on a new opening does the same, with the reason in
  `state()`: the next opening of the output is judged anew. While the voice is muted
  for a delay that is unknown, the delay is read again every 20 ms, so one unknown
  for a moment unmutes it.
- `request.changed` is told the state when the voice is muted or heard again, when
  the kind of its refusal changes, and when a new opening of the output brings a new
  delay; a check that only finds the same refusal again tells nothing.
- An input that fails, or that stands behind for 150 ms while the output plays, is
  muted, opened again and heard only once its delay passed again: a delay that
  another device or a shared path made too long keeps it muted with the reason. One
  that cannot be opened again, or was opened again more than 10 times in a minute,
  is told once to `request.lost`, and monitoring ends.
- A thread of monitoring that panics still mutes the voice, gives its monitor back,
  so its input closes, and tells `request.lost`.
- `set_level` takes a level from 0 to 4096 (+72 dB) and refuses any other, since the
  level is the take's gain, up to +45 dB, raised by 5 dB and by the volume in the
  mix, up to 1.5 times,
  `set_reverb` the kind of the reverb and its level, from 0 to 1, and `close` takes
  the monitor back and closes its input. An output that rests stays open while monitoring runs,
  except while the voice waits muted by its route and `request.current`, the kind of
  the output the system plays to now, read with no output open, is not headphones:
  then it rests as with no monitoring, and `request.changed` is told that kind, also
  when it becomes another one or the app is back. The monitor reads that kind every 100 ms, and
  once it is headphones, or cannot be read, the output opens and its route is asked
  as above. iOS gives `current` from the audio session's route, since there an output
  that runs makes the system show the song as playing
  ([#1849](https://github.com/musetric/musetric/issues/1849)); Android gives none.
- `leave_app(true)` says that the app is not in front. The voice falls silent and its
  input closes, the state is muted by `Refusal::Left`, and the output rests as with
  no monitoring, in headphones too. A voice opened meanwhile answers `Muted` with the
  same refusal. `leave_app(false)` opens the voice again in the output that plays
  then: it waits for one without a limit, as for a new output, and one that
  `request.current` tells to be no headphones stays at rest.
- `cover_app(true)` says that something covers the app, which is still on the screen:
  a Control Center, the notices, a prompt of the system. While no song plays and no
  microphone of a take is open, the voice closes its input and the output rests, so
  that the player of the system shows Play, and nothing is told, since the voice comes
  back by itself. A song that plays, a count, a take, a try and a calibration go on with
  the voice, and an output that opens for a Play or for a voice just asked for is not
  closed before it sounds. The voice comes back once the app has been uncovered for
  200 ms, since iOS uncovers it for 5 to 70 ms between two covers, or at once with a
  Play, which opens the output once, with the voice. An output
  that opened under a cover and did not start with the microphone plays on without it,
  and the voice waits for the front with nothing told. There it asks for the microphone
  once more, and a refusal in front ends it. A voice of a left app waits for
  both, `leave_app(false)` and `cover_app(false)`. Both may be said in any order and
  twice. Only iOS says it.

A platform implements `monitoring::FastInput` for it, which `lib.rs` names
`SystemFastInput`: on Android an AAudio input of low latency, exclusive if the
platform gives it and shared if not, with `VOICE_PERFORMANCE`, one channel of
floats at 48 kHz and a buffer of 2 bursts. Its `behind_frames` is what the device
wrote less what was read, and its `latency_frames` comes from its timestamp. The
Android app asks the kind of an output from `AudioManager` by the device's id. On
iOS it is the input of a take, bus 1 of the output's RemoteIO unit, with a ring of
its own ([#1497](https://github.com/musetric/musetric/issues/1497)): its
`behind_frames` is what the ring holds, and its `latency_frames` the latency of the
session's input. The output tells the UID of the route's port as its device, and
`apple::session_ports::output_kind` reads the type of that port in the current
route: `Headphones` as wired headphones, `USBAudio` as USB, `Speaker` and
`Receiver` as the speaker, the Bluetooth ports as Bluetooth, `HDMI` as HDMI, and
any other as another kind.

## Rules

- The callback allocates, locks and posts nothing: whatever changes the
  player's structure is built off the audio thread and swapped in, what it
  replaces goes back to `control` to be freed, and every queue is wait-free.
- A mutex that an IO procedure takes with `try_lock` is made by
  `apple::lock::allocated`, which takes it once before the procedure starts: on
  macOS and iOS a `std::sync::Mutex` allocates its pthread mutex at its first
  lock.
- An unread line of the playhead in motion, which the next line replaces, is
  dropped and counted when its queue nears full; a line at rest, which no
  line follows, and every other event keep room of their own, and the engine
  fails only when 64 Ki words of them wait unread.
- The take keeps its length whatever the microphone does. Frames the device
  never gave fade to silence and back in the ring, and `Losses::lost_frames`
  counts them. A quantum whose frames have not come yet is missing to the
  player, whose next chunk starts as far ahead, and `Losses::late_frames` counts
  those that the device did give, but too late: `latency_frames` is chosen so
  that it stays zero. Both count frames at 48 kHz, and no frame twice.
- No sample of the microphone is left out. One over four times the full scale is
  clamped to it, and one that is not a number or is infinite becomes silence:
  `capture::Tamed` does both for the take and the monitor alike, and
  `clamped_frames` and `broken_frames` of `Losses` and of the monitor's counts
  count them in the device's samples.
- `control` refuses to start a take while no capture is set, before it is ready or
  once its round trip moved, and a take whose capture is taken back ends with what
  it holds.
- A panic in the callback is caught at its edge: the engine goes silent,
  `events` reports the failure after the words posted before it, counting
  those that found no room, and only a restart, which brings a new player,
  plays again. A restart of an engine that has not failed first posts what
  its old player posted.
- `tests/output.rs` holds the output thread's checks against a fake platform:
  the attempts in order, the frames counted over all of them, a wider buffer
  after an underrun, the old one after a refusal, a lost stream and one that stands
  still opened again, none opened for a song that was paused after its stream stood, and
  silence at once from a callback that is held.
  `tests/callback.rs` holds the native checks of the engine: every size of a callback
  plays what the player renders quantum by
  quantum, one order for commands and changes, a command behind a hundred pages,
  a fault silences it until a restart and no word of the failed player follows
  it, unread events stop nothing and lose no line at rest, and a refused track or
  word fails nothing. `tests/pages.rs` holds the loader's: a page read under an older
  layout never plays, and the page of the current one does, and the pages of all
  tracks are read by their distance in the song. `tests/capture.rs` holds the
  take's, through a simulated microphone and clock: a voice lies where it was sung
  at every rate of the device and over a change of it, under a drift and noisy
  positions, over lost and late frames, broken samples and an output that stalled,
  and the callback never allocates; the take is the same bit for bit while a monitor
  reads a second input of the same microphone at a reverb of 1. `tests/monitor.rs` holds the monitor's
  against a simulated microphone: it is heard one call and the cushion late at calls
  of 96 to 5664 frames, at its level on both channels, beside a song as both are
  while they fit under full scale, and with the song under full scale at the voice's
  own level against it when they do not, plays and measures a phone's built-in microphone through the
  curve of its take, the very samples of a quiet take that its dynamics leave alone,
  rings on after the voice at a reverb of 1, and not at 0, in each kind, changes
  the kind under the voice without a click,
  silent and drained at a call too long for its ring, drops what
  a faster microphone heaps up, at once past 50 ms and after a stall, fades over the
  gaps of a slower one, over a break, a change of its level and its removal,
  clamps or silences samples no microphone gives and counts them, refuses another rate until 48 kHz comes back, drains its
  microphone at level zero and beside a failed engine but no more once taken back,
  and a reader that panics ends it alone.
  `tests/studio` holds the input thread's against a fake microphone and output: a
  take lies by the positions of both, a lost microphone keeps its sound to the last
  frames and is told once it is closed, and
  one that is refused, silent or closed while it opens leaves nothing open. There too:
  each end of a take above, the places of lost and late frames, nothing of a take
  on the page, a try of a loop that is whole, plays from memory and goes when the page
  lists it no more, and a calibration that finds how far behind the song the microphone
  hears it, also once an output became slower or opened again with a longer way while
  no take ran, and one that fails when that happens during it, and a measure of the
  voice level on the microphone of a take with no monitoring, refused while no microphone is open. Monitoring there, against a fake fast input:
  headphones play the voice and tell its delay, a voice opened on any other output
  waits muted with no input open, tells each new kind of output and is heard once
  headphones come, and an input that cannot open then is told, a voice later than
  its rule or of an unknown delay is refused unheard and its input closed, one that is
  late only for a second is heard with nothing told, an input
  that stands behind is opened again, a new
  output that is the speaker is silent from its first call until headphones come
  back, with its input closed meanwhile and opened again by the headphones, with
  each new kind of refusal told once, a voice that waits muted lets an output that
  rests rest while `current` reads the speaker, and opens it and is heard once it
  reads wired headphones, while with no `current` the output stays open, an output
  whose unit has the microphone opens once for headphones and an awaited voice, with
  no microphone on the speaker or Bluetooth, once with no microphone and no voice for a
  USB interface not confirmed as headphones, and once without the voice when it does
  not start with the microphone, a voice asked for while `current` reads the speaker
  opens no output there, and one asked for anew in playing headphones opens none
  either, a cover lets the output of a standing song rest and touches no playing song,
  count, take, try or calibration, a microphone refused under it is asked for in front, a route
  that cannot be asked mutes it, an input a call of the output and 4 bursts behind is no lag, an input opened
  again is muted until its delay is known and heard once it is, a thread that
  panics mutes the voice and tells it, an input that cannot come back is told
  once, the tail of the reverb is muted with the voice on a new output, and a
  level outside 0 to 4096 or a reverb outside 0 to 1 is refused.
