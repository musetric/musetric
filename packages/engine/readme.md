# @musetric/engine

The audio engine of the interface: it plays a song from the pages of its stems
and takes, records takes and sends them to the host, calibrates the latency,
and draws the spectrogram and the waves. The frontend creates one engine with
`createEngine`, commands it and reads its state; the engine imports nothing
from the frontend. What the player must do for the user is in headquarters'
[player.md](https://github.com/musetric/headquarters/blob/main/player.md).

## Parts

| Folder         | What it holds                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `player`       | Play, Stop, seeks, holds, the range, the loop and its tries, takes, tempo, key and volumes: the commands on the main thread, and the worklet that renders and plays the song                           |
| `places`       | The rule that finds the places of a recording worth singing again, and the worker it runs in                                                                                                           |
| `project`      | The worker of the open project: the pages of the stems and takes it reads from the host, its socket and the takes sent over it, also once it was left, the recordings, the tries                       |
| `audioSession` | The microphone of each platform: `getUserMedia` in the browser, the system's devices the engine's plugin lists in the apps                                                                             |
| `audioOutput`  | The output device, its rest after 30 s unused, the idle node that keeps it on the device while the page is visible, the output clock that reads how far the sound sent runs ahead of the sound heard   |
| `calibration`  | The latency calibration by clicks, and the latency kept for each pair of devices                                                                                                                       |
| `spectrogram`  | The worker that draws the spectrogram of the song and the takes on WebGPU with `@musetric/spectrogram`                                                                                                 |
| `waveform`     | The worker that draws the waves of the stems and the recording                                                                                                                                         |
| `audioRequest` | The workers' requests to the host's HTTP API                                                                                                                                                           |
| `measure`      | The taps of the measure build, behind `frontendMeasure`: what crosses the protocol, and the raw capture                                                                                                |
| `native`       | The native engine of the apps, in an app that marks the page with it: the bridge to it over Tauri, the runtime that answers the player as the worklet does, its microphone and takes, its output clock |

Two engines answer the page. The browser engine is the worklet with the audio
code in WebAssembly, `getUserMedia` and Web Audio, and nothing else: it runs in
a browser, in the Linux app, which has no native engine and so marks no page,
and in an app built without the feature `native-engine`. Its microphone comes
only from `getUserMedia` (`audioSession/web.ts`); where the track tells its
capture time, as in Chrome, the timed microphone aligns the take by it, and a
worker of its own reads the track, so that a busy page loses no sound. The
native engine of the apps opens the microphone itself, and the session takes the
system's devices from its plugin (`audioSession/engineDevices.ts`). Each
workaround of a browser, such as the output clock and the alignment of the
microphone, stays in the browser engine ([#1500](https://github.com/musetric/musetric/issues/1500)).

When the output changes, playback stops for an output that is gone and follows
one that took over, and a take stops with it either way
([player.md](https://github.com/musetric/headquarters/blob/main/player.md),
[#1683](https://github.com/musetric/musetric/issues/1683)). The native engine
decides that itself, as [its readme](../nativeEngine/readme.md#the-engine-of-an-app)
says, and the page only follows it: a take it stops ends with the reason
`output`. For the browser engine the page decides when it reads the devices
again (`calibration/index.ts`), and tells an output that is gone by the one it
resolved before missing from the list. A browser hides the devices until the
page is granted the microphone, with empty ids or none listed, and reveals them
after the grant (`calibration/devices.ts`): that changes no device, so the first
take of a session goes on, and only the latency of the revealed pair is restored.

On Apple's WebKit, which its `GestureEvent` tells (`common/webKit.ts`), a
worker that rests between its uses holds the timer of
`common/awakeThread.cross.ts` while it is in use: such a worker may otherwise
take one message after a rest and leave the next for a second
([#1532](https://github.com/musetric/musetric/issues/1532)). The page holds it
for the audio worklet, which has no timers, while the output does not run: the
first Play may otherwise sound a second late
([#1800](https://github.com/musetric/musetric/issues/1800)). Other engines hold
none, and the timer goes once WebKit no longer does so
([#1534](https://github.com/musetric/musetric/issues/1534)).

The output clock of the browser engine hears the output by the timestamp it
reports. A delay that jumps is taken only once it has stood for a second,
since Chrome on Android can tell a false one of many seconds
([#1794](https://github.com/musetric/musetric/issues/1794)). On Apple's
WebKit, which its `GestureEvent` tells, it hears it one render quantum behind
`currentTime`, since WebKit's timestamp leaves the output's latency out and
stands still in some processes, and `outputLatency` of macOS falls short and
stays behind a change of the output
([#1657](https://github.com/musetric/musetric/issues/1657)). The calibration
of a device pair carries the rest of the delay, and a calibration taken on
another basis moves onto the quantum when it is restored. Only the estimate of
a pair with no calibration takes `outputLatency + baseLatency`, as a floor.
A delay set by hand is kept as the clicks keep the one they find: it is the
delay of the output, so the takes and the picture move by it together.
A pair keeps a calibration for each route of its output: the latency the
clock reads, within 30 ms, and whether the output plays through the device's
own processing, which the native engine tells with each reading of its clock.
That processing delays the sound beyond what the clock reads, so a calibration
taken without it is not taken for an output that has it, and the other way
([#1581](https://github.com/musetric/musetric/issues/1581)). The processed path
is one route whatever latency the clock reads: on a phone's speaker that latency
moves by more than 30 ms from one opening to the next
([#2005](https://github.com/musetric/musetric/issues/2005)). Any other route is
left only after the clock has read another latency for 3 s, and the clock goes on
reading for that time though nothing plays, since Chrome can tell a wrong latency
for a moment. A calibration that was let go is looked for once more when a take
asks for it ([#2198](https://github.com/musetric/musetric/issues/2198)).
WebKitGTK of the Linux build has no `GestureEvent` and keeps the timestamp; it
was not measured.

`engine.ts` builds the parts and connects their ports, and `view.ts` holds the
commands of the picture. The store keeps two parts of one state: `state.ts`
holds `EngineState`, the part the frontend reads, with the readings derived
from it, and `ownState.ts` the part only the engine reads, such as the states
of the transport. `protocol.cross.ts` types the engine's protocol, and the
`protocol.cross.ts` of a folder types the messages between the main thread and
its worker or worklet.

## What the frontend uses

- **Commands** are methods of `engine.player`, `engine.view`,
  `engine.calibration`, `engine.microphoneAccess` and `engine.project`, which
  mounts a project; `engine.spectrogram` and `engine.waveform` mount their
  canvases.
- **Readings**: the position from `engine.position`, which the views draw
  and which stands still while the page is hidden, the frame heard at any
  moment from `engine.player.readHeardFrame`, a seek from
  `engine.seeks`, the transport through `isPlaying`, `isRecording`,
  `isTransportBusy` and `isBuffering`, and the rest of `EngineState` from
  `engine.store`, which the frontend can only read.
- **The pitch of the recording**: `engine.spectrogram.readRecordingPitch`
  gives the pitch the user sang every 10 ms of the song, in cents with A4 at
  6900 and 0 where nobody sings, in the key and at the tempo of the song itself.
  It is tracked only when asked for, and after a new take only where the
  recording has changed. It gives nothing while a take is recorded and when the
  recording changes meanwhile: ask again then.
- **The places to sing again**: `engine.places.follow` takes the lead's pitch,
  in the same form, and the lines and words of the lyrics, and keeps `places` of
  `EngineState` true to the recording that plays until it is left: all of them,
  the worst first. They are looked for whenever the recording has changed, with
  the picture closed and in a loop too, but never while a take is recorded or
  while a try that is not kept is chosen: `places` stay as they were then. Notes
  sung late or early are told from 8 s sung over the lines on. No `places` means
  that nobody knows yet, and `isNothingToSingAgain` is true only when at least
  8 s of notes were judged, `placesJudgedSeconds`. `placesSought` is true from
  the end of a take, or from a try that was kept, until its places are found or
  the search is given up; a song that is only opened is searched without it.
- **The walk over the places**: `enterPlaces` gives the worst of them and
  `stepPlaces` the next milder or the next worse one, none past either end, and
  change nothing. When the places are judged anew, the walk goes on from how bad
  its place was when it was opened.
  `engine.player.openLoop` takes the walk they give and keeps it as `placeWalk`
  of `EngineState`; a loop opened without one, or another range, leaves the
  place, but the walk goes on from it. One edge pulled with `setRange` is kept
  with the place. `closePlaces` ends the walk and leaves the loop open,
  `closeLoop` ends both.
- **How the voice was sung**: `judgedVoice` of `EngineState` tells of the voice
  that plays, the recording with the chosen try in it, how close to the notes
  each stretch is (`near`, `off`, `far`; no stretch where there is nothing to
  tell) and the arrows from what was sung to the note. Both, and the places, come
  from one judgement: how far apart the picture draws the two lines. A stretch
  is `far` only where an arrow can stand. `arrows` has one for each part that is
  off or far, and `listArrowsWithin` picks those that a loop shows, the worst of
  each miss. While a try is sung the stretches grow with the voice, without
  `far` and without arrows, as long as the picture is open. No `judgedVoice`
  means that nobody knows yet.
- **The engine itself**: `engine.opened` names the engine that answers, the
  rate of its frames and who holds the card of the system's player, `card`:
  the page, or the engine itself, as the native one does on macOS and iOS. There
  the page makes no media session and no silent `<audio>`, which would interrupt
  the engine on iOS. `engine.supports(feature)` answers whether the engine can
  choose the output, open a duplex stream or record; of the native
  engines only the one on Windows chooses the output. The frontend asks
  these, never the platform, and reads no object of the browser.
- **The wave of the voice**: `engine.project.voiceWave` gives by `read` the
  loudest sample of the voice one hears in every 512 frames of the song, with
  the gain it is heard at: the recording with the chosen try in it, and while a
  try is sung that try alone. `subscribe` tells when it changes, up to a hundred
  times a second while one sings; the array is filled anew and not replaced. The
  recording is read once somebody has subscribed, so `read` gives nothing until
  then. It needs no canvas.
- **The voice in the headphones**: `engine.monitoring` plays the user's own voice at
  its volume in the mix, `setPercent`, with the kind and percent of its reverb,
  `setReverb`, which `musetric.monitoring.reverb` keeps. `toggleReverb` mutes the
  reverb and brings back its last percent over 0 %, 40 % at first. 0 % of the voice closes
  the microphone and anything over it opens it; the volume is 0 % at each start, and
  `open` brings back the last one over 0 %, which
  `musetric.monitoring.voicePercent` keeps, 100 % at first
  ([#2038](https://github.com/musetric/musetric/issues/2038)). A voice lost or refused
  by anything but the route goes back to 0 %, and one the route refuses keeps its
  volume and opens by itself with other headphones. The engine keeps `monitoring` of `EngineState` (unavailable with its
  reason, off, opening, heard with its delay, muted or refused with the kind of the
  refusal, lost), `monitorPercent` and `monitorReverb`. Only the
  native engine on Android and iOS monitors ([#1496](https://github.com/musetric/musetric/issues/1496),
  [#1497](https://github.com/musetric/musetric/issues/1497)); in another
  engine `monitoring` is unavailable and says why: the
  voice needs the Android or iOS app, or the app runs on a computer, where it
  plays no voice ([#1775](https://github.com/musetric/musetric/issues/1775)).
  The page passes the gate of `engine.microphoneAccess` before it opens the voice,
  as before a take, and the engine drops an opening the page
  closed at each step. It numbers each opening and follows only the changes of
  the last. It sends the output's correction that the calibration of the route
  measured with each opening, so the voice's delay counts it, and opens the voice
  again in an engine opened again, in the microphone the user chose, and with a
  new correction, once no take or calibration runs. A delay set by hand moves at
  every step, so the voice takes the last one, when the window of the calibration
  closes ([#2305](https://github.com/musetric/musetric/issues/2305)). It plays the voice
  at level zero while a calibration runs. It tells the engine the phone that the
  native input prepares, so the voice of a phone's built-in microphone passes the
  curve of its model, as its take does. While the page is hidden the engine keeps the
  voice muted, its microphone closed, and it is heard again at its volume once the
  page is shown. Its reverb starts as Room at
  40 %. `isMonitoring` tells whether the voice is on: opening, heard or muted.
  With the voice off, the state is refused by the output's kind as soon as the devices
  are listed, unless that is wired or USB headphones
  ([#2037](https://github.com/musetric/musetric/issues/2037)). An engine that waits for
  headphones at rest says so at its opening (`awaitsHeadphones`): there a voice over 0 %
  stays with the engine on the speaker, muted from the first moment, whatever the
  correction, and opens again only for another microphone, or in headphones with
  another correction, so that the engine opens headphones and voice at once. An opening
  on the speaker sends no correction, since the speaker's would count in the headphones
  ([#2456](https://github.com/musetric/musetric/issues/2456)). A bare USB output may drive
  loudspeakers: until the user said that the headphones are on (`headphonesAreOn`, kept
  in `musetric.monitoring.headphones`), the voice goes back to 0 % there, and the next
  turn up asks. `canHearVoice` says no
  then, and after a refusal that an opening measured, late, untimed or on an unknown
  output, until another microphone, another output, a calibration or a new try that is
  heard.
- **The voice level** (`voiceLevel/`,
  [#1886](https://github.com/musetric/musetric/issues/1886)) brings a voice to
  the singer of the open song with one gain for a whole take, so the singing
  keeps its own dynamics. What is kept is the microphone's, not the song's:
  `localStorage` `musetric.microphone.voiceByInput` holds, by the input's key,
  how loud the voice comes in where the singer is as loud as in the whole song.
  `setLead` tells how loud the singer of the open song plays, and the gain of
  `voiceLevel` in `EngineState` is what lies between the two, within -20 to
  +45 dB; a song with no singer puts the voice at -16.5 LUFS. A voice is wanted
  2 dB over the singer, `goalOverSingerDb`, and `measureSinging` and
  `judgeTakeLoudness` measure from that goal; `goalDb` in the kept entry says which
  goal it was measured from, so a number from before the goal keeps its gain until
  the next one is found. A microphone never
  set gets 0 dB, or +18 dB when the phone names it its own, where ordinary
  singing into a phone sets it. `songReachesMicrophone` tells of a built-in
  speaker with a built-in microphone, where the step is refused unless the
  engine can take the song out. `listen` opens the microphone and the measure of
  the engine, in a worklet of the capture module or on the native engine's
  messenger, and takes the row of the singer's loudness along the song; its
  `sing` marks where the singing begins after the room, and its `finish`
  compares the loudness of the sung blocks with the singer in the same place, so
  a quiet verse and a loud chorus give the same answer. It also tells how far
  the voice stood over the room, and how far it stays off when the gain is at
  its end; less than 3 s sung is answered short. The listening's
  `keep` keeps the result only for the microphone it measured. `holdUnlimited`
  keeps the gain at 10 dB at the most while a piece is sung to be measured, so
  the limiter of a take bends neither a loud voice nor an overload; its answer
  lets go ([#2310](https://github.com/musetric/musetric/issues/2310)). `holdUnset`
  shows the microphone in use as one never set until a new level is kept for it,
  and its answer brings back what was kept if none was. `forget`
  drops what is kept for every microphone, as the `forget` of `calibration`
  drops the timing kept for every pair of devices, so that a first calibration
  can be walked again. The take is written 12 dB under it, with a gain of
  +12 dB kept with each of its pieces, so that a peak louder than usual singing
  stays whole; the preview of a take is written as the take is, the input level
  of the audio settings shows the voice at the level, and the voice in the
  headphones plays 5 dB over it at 100 %, its volume in the mix, up to 150 %.

## The protocol

`protocol.cross.ts` types what passes between the page and an engine, so that
a native engine can answer the page as the browser engine does
([#1430](https://github.com/musetric/musetric/issues/1430)). Its channels
follow those of
[openDAW](https://github.com/andremichelle/openDAW/blob/2ceaab7/packages/studio/adapters/src/protocols.ts):

- **Commands** (`EngineCommandMethods`) go from the page to the engine in the
  order the page sends them. Play, Stop, a seek, a hold and the range carry a
  `command` number and are answered by one ack, `setPlaying`, with the motion
  and the frame, or by `failed`; whatever moves the position carries the
  page's seek `revision`, and the page drops what is older. An ack of a later
  revision than the page's tells of a seek by the system, which the native engine
  takes past the page, and one that plays a song nobody on the page started tells
  of its Play; `pauses` counts its pauses, and Play carries the count the page
  had heard of when it was pressed ([why](../nativeEngine/readme.md)). The settings, the
  latency and the take are applied in order and not acked. The player sends
  every command itself, never through a subscription.
- **Events** (`EngineEventMethods`): the acks, the song mounted, the start and
  end of a loop's try, each turn of a loop, a take drained, a failure, and a song
  paused because the system gave no output. The core of `packages/dsp` tells a
  loop's turn, `loopTurned`, when its heard position goes back to the loop's
  start within one revision, with the loop and the frame of the output at which
  the turn is heard, so two turns between two screen frames stay two. The page
  draws the turn from the playhead's `loop` and needs no more; the event is for
  whoever counts the turns, such as `measure:cursor`, which reports the turns the
  engine told beside those the cursor showed.
- **The playhead** (`EnginePlayheadMethods`): `PlayheadValue` of
  [`@musetric/transport`](../transport/readme.md) with the last `command` the
  engine had run, sent at each change of its line and in a pulse of 15 Hz.
  `outputFrame` counts the frames of the output, the context's in the browser
  and a stream's natively, and `outputOffset` maps the page's clock onto the
  output's heard one.
- **The state** the engine writes into `EngineState` and the page reads once
  per screen frame: the motion through the session machine, `statuses.player`,
  the latencies, `outputRunning`, `outputClosed`, `audioDevices` and
  `inputLevel`.
- **The take in progress** as the engine placed it: one stream, `writeLiveTake`
  of the spectrogram's data channel, from which the spectrogram and the pitch
  line draw the live take. The project's worker writes it from the placed
  chunks of either engine: the worklet's take port in the browser, the host's
  realtime socket natively. The worklet places the voice only once it has
  waited out the timed microphone's margin, which left the drawn take 59 to
  115 ms behind the playhead
  ([#1074](https://github.com/musetric/musetric/pull/1074)), so the browser
  engine also writes ahead of it what the microphone captured, placed by the
  playhead at the time of its capture (`project/livePreview.worker.ts`). The
  take's own samples overwrite that preview and are never overwritten by it,
  and after a press or a seek the preview waits until the take reaches where it
  stopped. The native engine writes the same preview from the tap of its input
  (`native/tap.ts`), which the page opens while a take records: what the
  microphone gave, before the margin that the take waits out, at the time of its
  capture and after a phone's processing. `project/index.ts` gives the preview of
  either engine the gain the take is recorded with, so that its edge does not
  change when the take's own samples come.

The browser engine answers it with the messages of its worklet
(`player/protocol.cross.ts`), which add only what a worklet needs: the ports
and the module at boot, the output clock, the latencies sent with Play and
Record, and the port of the take. A resolved `addModule` proves nothing of the
worklet, so one that has not answered its boot after 5 s of a running output
fails with `failed`, as if it had sent it (`player/workletStart.ts`). The 5 s
count only while the context runs and start again whenever it resumes, so a
page waiting for a gesture does not fail; the next Play starts the player
again.

The two engines keep a take in different ways, behind `AudioThreadInput` of
`player/input.ts`. The worklet streams it to the project's worker, which sends it to
the host. The native engine gives it to the host in its own process
([nativeEngine](../nativeEngine/readme.md#the-engine-of-an-app)), so a page that
hangs or is gone loses nothing of it: the page follows the take through the host's
realtime socket (`project/hostedTakes.worker.ts`), reads from the bridge's
`takeEnded` what the host kept, what ended the take and how much the microphone
lost, and answers the engine's `ask` once a second. After 10 s without an answer the
engine ends the take and keeps it.

The native engine opens its microphone itself, and the system's session only names
it: in every app with the native engine `audioSession/engineDevices.ts`, over the
browser's session, takes from the engine's plugin the inputs, the outputs, their
changes, the permission, the phone, the volume of the system and the settings, so the page never
opens a microphone through `getUserMedia` there and every list holds the system's
own ids and names. On Android the phone is its model and its built-in inputs, given
once the permission is granted; on iOS a device is named by its port's UID, the
phone is none and the volume is the system's alone; on Windows a device is named by
its endpoint's id and on macOS by its UID, and on both the page itself opens the
system's privacy settings. On Android and iOS the list says the kind of each output
too, `outputKind`, as the system names it, so the page knows headphones from
everything else with no microphone open.

The access to the microphone is one state of the engine, `microphoneAccess`:
allowed, not asked, or blocked by the app's permission, the system or the site, as
headquarters' [product.md](https://github.com/musetric/headquarters/blob/main/product.md#access-to-the-microphone)
requires ([#1867](https://github.com/musetric/musetric/issues/1867)). Each session
reads it without opening a microphone, at the boot and each time the page comes back
to the front: the browser's through the Permissions API, which also tells its
changes, and the app's from the engine's plugin. A session that cannot read it leaves
the state as it is, to be learned at the first use. `engine.microphoneAccess.use()`
is the one gate every use of the microphone passes, a take, a loop's try, a
calibration, the voice and the choice of an input: it goes on, asks the system, or
opens the access box, `microphoneAccessBoxOpen`, which nothing else opens. Asking
also wakes the output, in the same press: the answer may come after the time in which
WebKit lets a press start the sound. An opening that the system refuses sets the state
and opens nothing, and one that succeeds sets it to allowed.
A microphone that the engine loses is told by the bridge's `microphoneLost`, and in a
browser by the end of its track, which the browser ends when the site's permission is
taken back or the device leaves. A take whose microphone is lost stops with the song and
is kept, with the refusal `microphone`, which also reads the access again. In the apps the
host cuts it and pauses the song; in a browser the worklet's input, which has no host,
refuses its recording stream through the project, and the player stops as for Stop. The
calibration's preview opens one again, as it does when the device or the output changes.
When the microphone it opened again is lost within 10 s, it shows its error instead, since
a device that keeps failing would be opened over and over; 10 s is longer than the 3 s the
engine waits on a device that gives no sound. One that worked longer is opened again as the
first was. A calibration whose microphone is lost ends at once, as one whose microphone
could not be used, unless its output changed too, as when Bluetooth headphones are turned
off: then it says that the output changed, as its notice asks to calibrate again for it.

A try of a loop stays with the page in the browser, in the memory of the project's
worker. The native engine sings it into the memory of the app's process and plays it
from there. The page draws it from the same live packets and replaces them by the whole
try when it ended, so an inserted try goes one way to the host from both engines. A try
that the engine had to cut, as when the microphone is lost, is kept as far as it was
sung; one that the person stops is not. `player/heldLoopTries.ts` tells the engine which
tries the page still lists.

In the measure build `engine.player.measure` sets the output's gain, -120 dB
to play below hearing, injects a fault into the audio thread and answers with
`measured`: the gain, the underruns and the frames of the take the engine
sent; `engine.measurePoints` streams what crosses the protocol, with the
page's time, and the raw capture. [`@musetric/measure`](../measure/readme.md)
reads the engine only through them.

## Position and transport

The audio thread's part lies in the player's core of
[`@musetric/dsp`](../dsp/readme.md), which the worklet runs through
`player/playerCore.worklet.ts`, and the page's part in
[`@musetric/transport`](../transport/readme.md).

- The core's timeline map is the only writer of the position. The core
  publishes the playhead on every change of its line and in a pulse of 15 Hz,
  the worklet posts it to the main thread and the spectrogram worker, and each
  of them shows it through one presenter (`playheadPresenter.ts`)
  ([#1369](https://github.com/musetric/musetric/issues/1369)).
- Where a Stop ends the sound is known only from the engine's line, which can
  come after that place was due on the screen. What the engine had rendered at
  the press is heard whatever happens, so both readers follow the line up to
  there, `soundingUntilMs` of `SentStop`, and wait there for a line that knows
  the Stop, by its `command`. The cursor so reaches the sound's end from before
  it, however late the answer or a frame is
  ([#1743](https://github.com/musetric/musetric/issues/1743)).
- In a browser the audio context stands for a moment when another output takes
  over or the computer is busy. No sound can be heard past the context's
  `currentTime`, so when the cursor reaches it, the page tells both readers of
  a `SoundGap`: they wait there until the output's clock has read the output
  again, and go on once the sound has come back to that place
  ([#1789](https://github.com/musetric/musetric/issues/1789)). On Apple's
  WebKit the clock hears the sound one quantum behind `currentTime`. It
  allows for the spread of its recent offsets before it tells a gap, since
  a large buffer advances `currentTime` in large steps
  ([#1869](https://github.com/musetric/musetric/issues/1869)). Those offsets
  are sampled in step with the buffers and miss most of the spread, so a gap
  must also lie more than 2 ms behind each of the last 60 readings: in WebKit
  `performance.now()` goes in steps of 1 ms, and `performance.timeOrigin` can
  move by 1 ms
  ([#1987](https://github.com/musetric/musetric/issues/1987)).
  A native engine tells the place itself, in its
  clock's `stand`: where the sound was heard when the output last asked for
  frames. Both readers wait there the same way
  ([#1832](https://github.com/musetric/musetric/issues/1832)).
- A gap ends with the run it cut, so that the next Play waits only for its own
  sound: if the output's clock was going again when the Stop was sent, the
  worklet's answer to the Stop ends the gap for both readers and for the media
  card. A Stop sent while the output still stands leaves the gap to the next
  run, since the worklet can still find the output lost after it
  ([#1988](https://github.com/musetric/musetric/issues/1988)); the page's
  answer to that loss then ends the gap.
- When the worklet finds the output lost, it mutes itself, and only the page's
  answer lifts the mute, `answerBreak` of `player/stops.ts`: a Stop goes
  first when the output that was shown as the sound stopped is gone, hidden or
  cannot be read in time. A Play or a Record pressed meanwhile waits in the
  queue for the answer
  ([#1991](https://github.com/musetric/musetric/issues/1991)).
- The transport has one writer on each side: the session machine
  (`session.ts` of `@musetric/transport`) holds what the user asked for, and
  the core's motion what really sounds
  ([#1371](https://github.com/musetric/musetric/issues/1371)). The session
  machine also writes `transport` of `EngineState`, the four readings above,
  with each of its transitions.

## Tests

The tests run the worklet's runtime, the project worker and the capture in Node on
the WebAssembly of `@musetric/dsp`, which `pnpm --filter @musetric/dsp
build:project` builds first. `player/__test__/seam.test.ts` is the oracle of
the seam between the main thread, the project worker and the worklet
([#1368](https://github.com/musetric/musetric/issues/1368)).
