# @musetric/measure

Measures recording on a real device. Each command drives a page of a measure
build, which carries the measurements, records into a temporary recording of
the open project, deletes it afterwards and writes the runs and `report.md` to
`packages/measure/tmp/measure/<command>`. It is run by hand, never in CI.

## Commands

| Command                                            | Output | What it measures                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @musetric/measure measure:timing`   | aloud  | The playhead against the click the microphone hears, the render to the sound, the take against the beats, and on Android Stop to silence ([#1072](https://github.com/musetric/musetric/issues/1072), [#1494](https://github.com/musetric/musetric/issues/1494))                                          |
| `pnpm --filter @musetric/measure measure:delay`    | aloud  | How far the voice line, the spectrogram and the newest audio trail the playhead, and how long the microphone's chunks take from their capture to the page ([#1072](https://github.com/musetric/musetric/issues/1072))                                                                                    |
| `pnpm --filter @musetric/measure measure:sound`    | aloud  | A synthetic file through the browser path and through a take, gaps in a long take ([#1072](https://github.com/musetric/musetric/issues/1072))                                                                                                                                                            |
| `pnpm --filter @musetric/measure measure:cursor`   | silent | The shown cursor through Play, Stop, seeks, a drag and a loop: steps back, stalls and jumps ([#1368](https://github.com/musetric/musetric/issues/1368))                                                                                                                                                  |
| `pnpm --filter @musetric/measure measure:failure`  | silent | A fault thrown in the player during a take: the notice, the stop, the take on the host, and play after a reload ([#1365](https://github.com/musetric/musetric/issues/1365))                                                                                                                              |
| `pnpm --filter @musetric/measure measure:seek`     | silent | Seeks to far frames while playing: the time to the first sound and the range requests of the stems ([#1364](https://github.com/musetric/musetric/issues/1364))                                                                                                                                           |
| `pnpm --filter @musetric/measure measure:frame`    | silent | The spectrogram's frames while playing and in a swipe of the progress bar, its screens against the ruler ([#1426](https://github.com/musetric/musetric/issues/1426))                                                                                                                                     |
| `pnpm --filter @musetric/measure measure:gestures` | silent | Presses, drags, flicks, pinches, the wheel and keys on every view, each judged by the rules of the player: whether the song stood under it, how far it moved and where it went on from ([#1430](https://github.com/musetric/musetric/issues/1430))                                                       |
| `pnpm --filter @musetric/measure measure:presses`  | silent | Play, Stop and Record pressed fast and after a rest, a take held, moved and sought, a busy page in a take, seeks in a loop: how the player ended and what the host keeps ([#1430](https://github.com/musetric/musetric/issues/1430))                                                                     |
| `pnpm --filter @musetric/measure measure:tries`    | silent | Tries of a loop through its buttons, the first kept in the recording during play: the notice the page shows, Play after Stop, the pieces on the host, the project opened again ([#1604](https://github.com/musetric/musetric/issues/1604))                                                               |
| `pnpm --filter @musetric/measure measure:plays`    | silent | Play tapped at gaps after the last Stop: the time from the tap to the cursor's first move, the first frame heard ([#1497](https://github.com/musetric/musetric/issues/1497))                                                                                                                             |
| `pnpm --filter @musetric/measure measure:load`     | silent | A loop played for `--turns` turns: the native engine's longest callback since the reading before, read at each turn and in the middle of each pass, and the callbacks' percentiles over the run, in a build with the cargo feature `measure` ([#1596](https://github.com/musetric/musetric/issues/1596)) |
| `pnpm --filter @musetric/measure measure:answers`  | silent | The page's stored answers to its first-time questions; `--forget` lets the page ask about headphones again ([#1497](https://github.com/musetric/musetric/issues/1497))                                                                                                                                   |
| `pnpm --filter @musetric/measure measure:monitor`  | silent | The voice in the headphones while the song plays: its delay, the reopenings of its input, its silences, gaps and levels, read from the native engine ([#1430](https://github.com/musetric/musetric/issues/1430))                                                                                         |
| `pnpm --filter @musetric/measure measure:voice`    | silent | The step that sets the voice level, taken as the user takes it: the row of the audio settings, the answer of its dialog to the singing and the time to it from Start, and the row after Keep or Cancel ([#1886](https://github.com/musetric/musetric/issues/1886))                                       |
| `pnpm --filter @musetric/measure measure:speaker`  | silent | A take tapped on a phone's speaker and, with `--plug`, another in the headphones plugged in during it: whether each piece on the host is marked as heard with the song ([#1897](https://github.com/musetric/musetric/issues/1897))                                                                       |
| `pnpm --filter @musetric/measure measure:cleaning` | silent | A take on a phone's speaker, a second while the host cleans the first, then Play until every cleaning ends: the output's underruns, the input frames lost, the microphone's overruns and the callback times of each ([#1897](https://github.com/musetric/musetric/issues/1897))                          |

A measure build of an app with the native engine hears through the engine's
own input, straight into the stream of the raw capture, with no
`AudioContext`: in a take, and opened for the measurement where there is none,
what the microphone gave comes to the page at the
microphone's own rate as the engine stores it, before the margin a take waits
out, after the processing of a phone's built-in microphone, timed by the
output's clock. So "Microphone chunks to the page" of `measure:delay` is the time
from the capture to the page and holds nothing of a take's round trip. Its
spectrogram run also compares each column as first drawn whole, from the preview
of the take, with the same column once the take's own samples have replaced the
preview: near 0 dB, nothing in the picture changes there.
`measure:timing` plays the song 3 s aloud there, stops it and takes Stop to
silence as the time from the call of Stop to the first 50 ms whose 10 ms
windows all stay 40 dB below the last second of playing. The render to the
sound is the output delay the playhead assumed, as reported plus the
calibration, and the playhead's error against the heard click.

`measure:timing` also gives the take's end against the cursor at Stop
([#1602](https://github.com/musetric/musetric/issues/1602)): the end is the
furthest frame the take's pieces reach on the song, the cursor the frame it
rests on after Stop, and both are given against the frame shown at the call of
Stop too. With `--over` the command first records an earlier take over the
same span into the same temporary recording, and the end is that of the take
laid on top: over earlier audio it ends where the singer tapped Stop, one
output latency and the fade of Stop before the cursor ([#1676](https://github.com/musetric/musetric/issues/1676)).
A take of the native engine is heard by the engine alone, so the
command opens the measure capture beside it where the page has one, in the
Android and Mac apps, and closes it at Stop; the iPhone has none and hears only
through the take. The capture feeds only the measurements, never the take or
its spectrogram, and `--unheard` leaves it closed to compare the take without
it.

`measure:monitor` plays the song at -120 dB from `--start`, turns the voice on
as the page does, sets its level to `--level` and reads the native engine every
500 ms for `--seconds`: the voice's delay or why it is muted, how often its
input was opened again, its silences and the longest of them, the gaps and drops
of its monitor, the underruns of the output, and the levels it heard and added,
the added one given before the -120 dB of the page. A silence runs from the last
20 ms in which the voice sounded to the first in which it sounded again, so it
is known to about 20 ms. `--route <kind>` makes the engine answer that kind for
every output instead of asking the phone, so a phone with no headphones plugged
in opens the voice, still at -120 dB. A kind of headphones takes the low latency
output too, which the built-in speaker does not get, once the output has rested
for 30 s and opens anew. `--most-delay <ms>` hears a voice up to that late, where
the app refuses it past 60 ms, so a slower phone runs its real
streams too. `--stall <seconds>` makes the voice's input read `--stall-ms` later
from then on and stand that far behind, as AAudio's input does after a stall of
the phone's DSP raises the lateness its clock model allows for. All three exist
only in a measure build, and the command takes the route and the limit back when
it ends. `--record` turns the voice on first and then records a temporary take
over the song for `--seconds`, so that the voice and the take in progress run
together, and adds to the report how far the newest audio of the take trails the
playhead and how late the microphone's chunks reach the page. Set the phone's
media volume to 0 before it, so that the voice plays to nothing even where the
route is simulated.

`measure:tries` opens the loop through the engine at tempo 1, then taps Record
for each try, the first try and the button that keeps it, as the user does, and
reads the notice the page shows. A try is a take: when the setup has no
calibration, it skips it as the Skip of the page's prompt does, so it plays
nothing aloud, and undoes the skip once the last try ends. Last it taps the
home button and the project, reads the player and the notice of the project
opened again, and taps Play.

`measure:voice` opens the audio settings through the project's menu and reads
the row of the voice level, all with taps as the user gives them. Where its
button is disabled, as through a phone's speaker, the command reports the row's
text and closes the settings. Otherwise it taps the button and Start, and reads
each text the dialog shows from the click on Start: the room heard first, the
seconds of singing and the answer. Whoever is at the device may sing then;
without singing the answer is that the voice stood over the room too briefly,
which is a result too. With `--keep` it taps Keep where the dialog offers it,
else Cancel, then reads the row again and closes the settings. The song plays
from the cursor at -120 dB, as in every silent command
([#1886](https://github.com/musetric/musetric/issues/1886)). In a song with
words and a singer, through headphones, the button opens the window of a sung
piece instead: the command taps Sing and reads the count, the singing and the
answer. That window keeps what it finds by itself, with `--keep` or without
([#2046](https://github.com/musetric/musetric/issues/2046)).

`measure:speaker` taps Record into a temporary recording with the song at
-120 dB and ends the take with Stop after `--seconds`. With `--plug` the first
take runs until whoever is at the phone plugs in headphones, which ends it as
any other output that takes over does, and the command then taps a second take
in them. It reports each take's output and notice, and each piece on the host
with its mark: a piece sung through a phone's own speaker into its own
microphone is heard with the song, and every other piece without it
([#1897](https://github.com/musetric/musetric/issues/1897)).

`measure:cleaning` taps a take of `--seconds` on the speaker into a temporary
recording with the song at -120 dB, waits for the host to begin cleaning it,
taps a second take of the same length at once, and then taps Play until no
cleaning is left. Every 500 ms it reads the native app's output underruns, the
input frames the engine lost, the microphone's overruns, the longest callback
and the host's cleanings started and done, and it reports each window and the
half-second steps with a cleaning on the host against those without one
([#1897](https://github.com/musetric/musetric/issues/1897)).

`measure:gestures` plays each gesture once a cycle while the song plays, as
trusted events of the mouse and of touch where the page has a debugging port,
and as events of the page on the Mac and the iPhone, which play no pinch. A
gesture is judged by its rule in
[player.md](https://github.com/musetric/headquarters/blob/main/player.md#input-comes-before-playback),
and the last column says what differed. The bar and the tracks are held to the
place of the song in every gesture; in a loop their cursor is read against the
loop's edges in them, while the loop and its view stand. The
drag of the cursor line gives the time the spectrogram shows, by which the
drags of the picture and the zooms are judged. After a flick, a tap on Stop
or Play, or Space, 150 ms into the glide is judged by what the audio thread
sends to the output, and its glide by the flick with no press, each step as a
share of the glide's whole way; the song stands stopped before the flick that
Play follows. A flick that takes over 100 ms longer than it should is a slow
drag and is played again, up to 5 times. The gestures over words need a project
with lyrics near `--start`. The page is loaded anew at the end, which puts its
views back.

`measure:presses` calls the player as the buttons do, since no finger is as
fast. What a take must hold is taken from the cursor at each press, and a
piece may differ from it by 60 ms.

`measure:plays` stops the song, seeks to `--start`, waits each gap of
`--gaps` after the last Stop and taps Play, then plays 2 s and stops again;
`--cycles` repeats the gaps, each cycle in another order. The time to the sound
is the time from the tap's click to the first frame the cursor moves past where
it stood: the cursor shows the frame heard, so its first move is the first
frame heard. The first Play after the page opened is not counted, since its gap
is unknown.

`measure:load` sets the tempo of `--tempos`, the key's `--semitones` and the
voice's `--octave`, plays a loop of `--loop` seconds from `--start` and reads
the native engine's longest callback since the reading before at each turn and
in the middle of each pass, for `--turns` turns, then puts the settings back.
With `--takes` it first puts one or two takes of a quiet tone into a temporary
recording, one from 1 s before the loop to its middle and one from its last
quarter to 1 s past its end, and removes that recording after.
A reading at a turn holds the turn's callback: the engine renders the turn
before the cursor, which shows the frame heard, gets there.

A command that plays aloud measures with the calibration stored for the setup
and stops before it plays when there is none, unless the engine has no microphone;
`--calibrate` runs the app's calibration first, which plays its clicks aloud.
`--estimate` goes on with the app's estimate instead, and every delay then
rests on it.
A silent command needs no
calibration and refuses `--calibrate`: before every Play and take it turns the
output gain of the measure build down to -120 dB, checks in the page that the
gain holds that value and stops if it does not, and the page stays that quiet
until a command that plays aloud or a reload. The gain is never 0, since 0
changes the timing: WebKit then marks the output silent and no longer counts
the page as playing audio, and Chromium moves an output of only zeros to a fake
sink after 30 s. At -120 dB the page plays as it does aloud, far below hearing.
A call it cannot parse prints its options. Open a project before running one,
or name it with `--project`.
A take is kept as it was recorded, never stretched: frame k of a piece sung at
tempo t lies on the song at the piece's start plus k × t, so at every tempo the
take's distance from the beats is in milliseconds as heard, like the playhead's.
`measure:delay` and `measure:sound` play their file from this computer with
`ffplay`, which must be on `PATH`: put the speaker next to the microphone.
`measure:delay --no-signal` plays nothing and runs silently: the newest audio
and the microphone's chunks need no signal, the voice line then stays empty and
the spectrogram follows the room's own noise.
`measure:frame` swipes the progress bar with `adb shell input swipe`, captures
the screen during the swipe and then the stopped picture at each capture's
place, and compares the shift of the picture with the shift of the ruler; the
parts of a frame, each GPU pass and the work before the submit, come only from
a build with `frontendSpectrogramProfiling=true` as well.

## Measure build

A frontend built with `frontendMeasure=true` carries the engine's measure
points, which a native engine answers as the browser engine does: the
`measure` command of the engine's
[protocol](../engine/readme.md#the-protocol), which sets the gain of the
output that the commands mute and unmute, injects a fault and tells the frames
of a take the engine sent, and the streams of what crosses the protocol and of
the raw capture. What uses them lives in `src/__test__/injected`, which
`measureBuild.vite.ts` puts into the page and its workers of such a build and of
no other; it reaches no internals of the audio thread. Every report names the
engine that answered and its output's underruns, and of a native engine the path
of its output and the allocations of its audio thread too. The variable goes
before the [app's commands](../app/readme.md#commands).

- **A command sends the page data, never code.** The calls are a closed list,
  `src/__test__/calls.ts`, and the page refuses any other. Where an inspector
  protocol carries a call, the text it takes as code is a constant of
  `src/__test__/driver`, and the call is an argument of it.
- **A build and the command come from the same sources.** The build carries
  their hash and a command stops at another one, so a change to the code of the
  page needs a new build, and a dev server a restart.
- **One open page carries the measurements.** The pages of one origin share the
  channel of their workers, so a command stops when it finds two.

- Android: `frontendMeasure=true pnpm build:android --features measure`, then
  `pnpm start:android <serial> --install`. The APK is Musetric Dev with the
  native engine, whose WebView can be inspected; the command forwards its socket
  with `adb`, and the feature `measure` gives the engine its gain and its fault.
- Chrome: the frontend run with `frontendMeasure=true` and Chrome with
  `--remote-debugging-port=9334`, then `--device chrome`.
- Windows app: `frontendMeasure=true pnpm build:app --features measure`, started
  with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9335`, then
  `--device desktop`. The app has the native engine, and the feature `measure`
  gives the engine its gain and its fault. The take and `--calibrate` go through
  the engine's input ([#1590](https://github.com/musetric/musetric/pull/1590)),
  which the page hears as the measure capture above says.
- Mac app: `frontendMeasure=true pnpm exec tauri build --debug --bundles app --features measure`
  in `packages/app`, with `--config` setting `identifier` to
  `com.musetric.client.dev` and `productName` to `Musetric Dev`, started with
  its window in front, then `--device mac`. The app is Musetric Dev with the
  native engine, and the feature `measure` gives the engine its gain and its
  fault.
- iPhone: `frontendMeasure=true pnpm build:ios --debug --export-method debugging --features measure`
  installed over Musetric Dev, and `pymobiledevice3 webinspector cdp --port 9333`
  serving the phone's Web Inspector, then `--device iphone`. The app is Musetric
  Dev with the native engine, and the feature `measure` gives the engine its gain
  and its fault.

The page answers over the binding of `Runtime.addBinding` on Android, in Chrome
and in the desktop app, and over a socket to port 9336 on the Mac, whose WebView
no command can inspect; the socket's address carries the hash of the page's
sources, and the command leaves alone a page of other sources, such as another
measure build that runs for other work.
On the iPhone the command asks for the answers every
50 ms, since WebKit has no such binding. The page finds its way when it runs,
not from the build's platform, so a frontend built apart from Tauri's command
answers too. A tap or a swipe on the Mac and the
iPhone is played in the page as pointer events, `isTrusted` false, a mouse on the
Mac and a touch on the iPhone, not through WebKit's input pipeline as CDP's input
goes through Chromium's.
