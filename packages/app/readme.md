# @musetric/app

The Musetric application for desktop, Android and iOS: a Tauri shell that
links the shared Rust server and runs the Musetric frontend in a WebView.

## Commands

Every command runs from the root of the repository and builds all that the app
packs: `pnpm build:ui`, which every build of the app and `pnpm dev:app` run,
builds the WebAssembly of `@musetric/dsp` first. None of them needs
`build:project`, which builds the packages for npm. A change of the page alone
is checked quickest in a browser, with [`pnpm dev`](../../readme.md#development).

| Command                                 | What it gives                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev:app`                          | Musetric Dev on this computer, a debug build whose window reads the page from `dist` at every load: after a change of the frontend, `pnpm --filter @musetric/app build:ui` and a reload of the window show it without a build of Rust                                                                                                                                                 |
| `pnpm build:app`                        | `packages/server/target/release/musetric-app.exe`, the release build without an installer, on the data of the installed app                                                                                                                                                                                                                                                           |
| `pnpm pack:installer`                   | The installers of this computer's platform, as `appBuild.yml` builds them                                                                                                                                                                                                                                                                                                             |
| `pnpm build:android`                    | Musetric Dev for an arm64 phone, a release build signed with the debug keystore, in `src-tauri/gen/android/app/build/outputs/apk/universal/release`; `--debug` builds a debuggable APK, which `adb shell run-as` can enter                                                                                                                                                            |
| `pnpm start:android <serial> --install` | Installs that APK with `adb install -r`, which keeps the app's data, starts Musetric Dev again until it stays up, since an install can stop its first start, and forwards the DevTools of its WebView to port 9333; `--eval <expression>` prints the value in the page, of the app that runs without starting it again, since a start hides the page for a moment and so stops a take |
| `pnpm dev:ios`                          | Runs a connected device against the development server                                                                                                                                                                                                                                                                                                                                |
| `pnpm build:ios`                        | Builds the app                                                                                                                                                                                                                                                                                                                                                                        |

## Rules

- A script drives the window of the desktop app over the Chrome DevTools
  Protocol, such as Playwright's `chromium.connectOverCDP`, when the app starts
  with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>`.
  WebView2 adds it to the app's own arguments of `src-tauri/src/lib.rs`, so the
  WebView keeps `--force_high_performance_gpu`.
- A download of the page goes through `src-tauri/src/download.rs`: the file is
  staged in the app's cache, and the system's Save dialog asks where to keep it
  when it is complete.
- `src-tauri/gen` is generated and untracked: edit only its overlay `native`,
  which `scripts/initNative.ts` copies over it before a mobile `dev` or `build`.
  It lists the files it laid in `overlay-files.json` of the platform directory
  and removes from there each file the overlay no longer has, so a file moved
  or deleted in `native` leaves nothing behind for the build to compile.
- A mobile build is a development build, `com.musetric.client.dev` named
  Musetric Dev; only a release build with `MUSETRIC_PUBLISH=true` is
  `com.musetric.client` named Musetric. The `prepare` job of `appBuild.yml`
  sets it by name, for the release and testing modes only: any other mode, or
  none, builds Musetric Dev. The two install side by side, each with its own
  data, and on Android only the development build's WebView can be inspected.
  The Tauri CLI sets the identifier itself: on Android it writes the debug
  suffix from `debugApplicationIdSuffix` of `tauri.android.conf.json` and
  starts the app by it, and on iOS it takes `identifier` from
  `gen/apple/identity.conf.json`, which `initNative.ts` writes and
  `pnpm dev:ios` and `pnpm build:ios` pass with `--config`.
- `native/apple/PrivacyInfo.xcprivacy` gives the reason for every required
  reason API the iOS binary calls, now file timestamps and disk space: App Store
  Connect refuses a build that calls one without its reason.
- `ITSAppUsesNonExemptEncryption: false` in `native/apple/project.yml` answers
  the export compliance questions of App Store Connect for every build: the app
  uses standard encryption, rustls for HTTPS, and is not distributed in France.
  Encryption of its own or distribution in France changes the answer.
- `appBuild.yml` is the one workflow of the app build: it takes the mode, sets
  the version and `MUSETRIC_PUBLISH`, builds every platform and publishes the
  GitHub release. The steps of each job live in a composite action of
  `.github/actions`: `appBuildDesktop`, `appBuildAndroid`, `appBuildIos`,
  `uploadTestflight`, `uploadTestflightMacos` and `uploadGooglePlay`. A job
  runs the scripts of this package, so its build is the same command here:
  `pnpm pack:installer --target <triple>` for a desktop,
  `pnpm --filter @musetric/app build:android --aab --target aarch64 x86_64`
  and `pnpm build:ios --no-sign`, with `MUSETRIC_PUBLISH=true` for Musetric
  rather than Musetric Dev. Only the dev mode marks its version as a
  development one; the testing and release modes carry the version of
  `package.json`, which the stores take. It numbers every iOS, macOS and
  Android build 1000 plus its run number, since App Store Connect and Google
  Play refuse a number they already have.
  The macOS app is built once, by the desktop job: its DMG goes to the GitHub
  release, and the same app, unsigned, to the Mac App Store.
  In the testing mode jobs of their own sign the iOS build, the macOS app and
  the Android App Bundle and upload them to TestFlight and to Google Play
  internal testing once the owner approves the run in the `app-store` and
  `google-play` environments; they check out only `.github/actions` and run
  none of the project's code. The macOS app is signed into the App Sandbox with
  `src-tauri/macAppStore.entitlements` and packaged as an installer the Mac
  Installer Distribution certificate signs. The Google Play job signs in to
  Google Cloud through Workload Identity Federation, so its service account
  has no key.
- On Windows `appBuild.yml` also packs the app as an MSIX for the Microsoft
  Store with `scripts/packMsix.ts`: `makeappx` of the Windows SDK puts the
  app, its notices and its logos under `src-tauri/windows/AppxManifest.xml`,
  whose identity is the app's record in Partner Center. The package goes
  unsigned, since the Store signs it, and its version is the major and minor
  version of `package.json` with 1000 plus the run number. Started from a
  package, from under `WindowsApps`, the app runs no updater of its own,
  since the Store updates it. The manifest turns off the redirection of the
  package's writes (`unvirtualizedResources`), so the packaged app keeps its
  data in `%LOCALAPPDATA%\Musetric` as the NSIS build does; Windows would
  otherwise move a folder it creates there into the package. `buildIcons.ts`
  draws the taskbar logos unplated, which `makepri` indexes in
  `resources.pri`: a plated logo shows the plate in its transparent corners.
- Delete the platform directory under `src-tauri/gen` after an interrupted
  generator run or a Tauri CLI update.
- Both windows load from the embedded host over the loopback address
  (`WebviewUrl::External` in `src-tauri/src/lib.rs`): the page reaches Tauri
  IPC only for what a capability with `remote` grants it: the commands of the
  `engine` plugin everywhere but on Linux (`src-tauri/capabilities/engine.json`)
  and, on a desktop, a request to close its window
  (`src-tauri/capabilities/closing.json`).
- Before the main window closes, `src-tauri/src/closing.rs` asks the page by
  `window.musetricHoldsWindow` whether it keeps the window for a question. A
  page that has no such function, says no or gives no answer in 3 seconds does
  not keep it. Cmd+Q on macOS ends the app without that request.
- An app built with the Cargo feature `native-engine` registers the `engine`
  plugin, which marks the page before its first script, and the page plays through
  the native engine by that mark alone. An app without the feature has neither, and
  its page, like the website's, plays through the browser. Every app but the Linux
  one, which has no native engine, takes the feature in every build, those of the
  stores among them, from `build.features` of
  `src-tauri/tauri.android.conf.json`, `src-tauri/tauri.ios.conf.json`,
  `src-tauri/tauri.macos.conf.json` and `src-tauri/tauri.windows.conf.json`
  ([#1579](https://github.com/musetric/musetric/issues/1579),
  [#1497](https://github.com/musetric/musetric/issues/1497),
  [#1498](https://github.com/musetric/musetric/issues/1498),
  [#1499](https://github.com/musetric/musetric/issues/1499)); an Android build
  without it plays and records through the browser engine, its microphone through
  the WebView's `getUserMedia`, and an iOS, a macOS or a Windows build with
  `--config '{"build":{"features":[]}}'` goes without it the same way, its
  microphone through `getUserMedia` of WebKit or of WebView2; none of them was
  checked. Kotlin gives the Android page no sound: the Kotlin half of the
  `engine` plugin (`EnginePlugin.kt`)
  answers the commands of the system's inputs that Rust leaves to it, so the page
  asks them of the engine as on iOS: the devices and their changes
  (`AudioDevices.kt`), the access to the microphone, which it reads and asks for
  without opening it (a no to its question reads as blocked until the
  permission is given or the page opens the app's settings, where the user may
  let the system ask again), the phone's model and which inputs are built in, which
  `prepare_input` gives only while the permission is granted, the
  volume and the app's settings. `MusetricClock` (`EngineClock.kt`) is the clock by
  which the page reads the engine's time. Elsewhere Rust answers `prepare_input`
  with no phone and `output_volume` with none (`src-tauri/src/engine/inputs.rs`). On iOS
  the audio session belongs to the engine. On iOS, Windows and macOS the
  `engine` plugin lists the inputs and the outputs by the system's own ids and
  names and tells their changes (`src-tauri/src/engine/devices.rs`): the port's
  UID of the route on iOS, the endpoint's id on Windows and the device's UID on
  macOS. A Bluetooth device's name ends in ` (Bluetooth)`, as Chromium names it, by
  which the page estimates its latency and, when the user chose no microphone,
  takes another one first. On Windows and macOS each input also has its
  `sourceKind`: built in, Bluetooth, virtual or unknown, on Windows also a wired
  headset. It comes from the transport on macOS, and on Windows from the bus, where
  a device made by software is on `ROOT`, and the endpoint's form. A microphone in
  the headphone jack looks like the built-in one by these, and the data source on
  macOS and the description of the jack on Windows tell them apart. The page tells
  an input without a `sourceKind` by the words in its name. On Android and iOS each
  output has its `outputKind`, the kind by which the native engine lets the voice
  into headphones or refuses it. On iOS and macOS
  the plugin also reads the permission to record and asks for it, and on Windows
  the system's privacy settings of the microphone (`microphone_access`,
  `ask_microphone`), through `access.rs` of the native engine; `open_microphone`
  opens nothing without the permission and never asks for it. On iOS the plugin
  opens the app's settings too, on macOS and Windows the page opens the system's.
  On Android, Windows and
  macOS the app with the feature hears the microphone through the engine itself
  (`src-tauri/src/engine/microphone.rs`), and the page gives the engine the id of
  the device it chose from that list; on Windows also the output the user chose,
  at `open` and through `choose_output`. When the chosen output leaves the list,
  the page goes back to the default, as with the browser engine, and stays there
  when it comes back. `open_microphone` numbers each microphone it opens, and
  `close_microphone` closes only the one whose number the page names: a close
  that waited behind a newer opening leaves the newer one. The engine checks the
  number under the lock in which an opening replaces its microphone. The page
  opens its microphones one whole opening after another, so a later one never
  overtakes an earlier one.
- On Android the `engine` plugin also plays the user's own voice in headphones
  (`src-tauri/src/engine/monitoring.rs`,
  [#1496](https://github.com/musetric/musetric/issues/1496)): `open_monitoring`
  opens it with the phone a take is opened with, the output's correction the calibration of the route measured, and a
  rule of 60 ms, and answers `heard` with how late the voice comes,
  `muted` while it waits for headphones, or `refused`, each with a kind the page
  puts in its own words: an output that is not headphones, one of no known kind, a
  delay over the rule, a delay that is unknown, or a failure. It tells the page
  `monitoring` when the voice is muted or heard again and `monitoring lost` when
  monitoring ends on its own, both with the number of the opening the page gave.
  `set_app_left` tells the engine that the page is hidden, where the voice waits
  muted with its microphone closed.
  `set_monitor_level` sets its level, from 0 to 4096, and `set_monitor_reverb` the
  kind of its reverb, `room`, `plate` or `hall`, and its level, from 0 to 1,
  `monitoring_state` tells whether it is muted and why, and
  `EnginePlugin.kt` tells the engine the kind of the output's device, within 1 s
  or the output counts as unknown; a USB accessory, often a dock or a car with
  speakers, counts as an output of another kind. iOS plays the voice too. On macOS
  and Windows the app plays none, and the page never asks for it.
- The native engine closes with the main window, and also when the page's process
  died, since no page is left to stop the song (`src-tauri/src/dead_page.rs`). A take
  in progress is kept, and the page is loaded again. Tauri has the hook for it only on
  macOS and iOS, where it takes the place of Tauri's own reload. On Windows the app
  listens to `ProcessFailed` of WebView2 itself. On macOS and Windows the app so loads
  the hidden page that processes songs again too. On Windows, when WebView2's own
  browser process ends, both windows are made anew, and the main page opens at the
  address it had. A page that only doesn't answer is alive.
- Android closes an app whose `WebViewClient` doesn't answer `onRenderProcessGone`,
  and the client is wry's. `src-tauri/.cargo/config.toml` gives wry's build that
  method, which calls `meetDeadPage` of `MainActivity.kt`. A WebView can't be used
  after its process, so the activity is made anew, and its page goes on to the address
  of the old one. In the background this waits until the app comes back, and the
  system's card goes until then, since nothing would answer it. It always waits until
  the engine has closed: wry keeps only eight messages for the main thread, the events
  of an open engine fill them while the activity is made, and the main thread would
  then wait for itself. The hidden page answers for itself.
  `EnginePlugin` outlives the activity, so it listens to the system through the
  application and asks for the microphone through the activity that is shown.
- An app without the native engine, on Linux always, records as a browser
  does: the page captures through `getUserMedia` of its WebView.
- On Windows the app grants the microphone to the embedded host's origin in
  the WebView2 profile when the main window opens
  (`src-tauri/src/permission.rs`), so a page that records through
  `getUserMedia` asks nothing of its own. The Mac App Store build reaches the
  microphone from the app's own process through `audio-input` of
  `src-tauri/macAppStore.entitlements`.
- The workspace denies unsafe code, and the app has it only for Windows: `grant` of
  `permission.rs` and `events` of `dead_page.rs`, since WebView2 sets a permission
  ahead of a request and tells of a dead page and of its address only through its COM
  interface, and `endpoint` of `engine/devices/windows.rs`, which reads the bus, the
  form and the jack of a device. The safe wrappers of CoreAudio and AVFAudio, which
  have only C and Objective-C interfaces, are `apple/coreaudio.rs` of
  [`musetric-native-engine`](../nativeEngine/readme.md).
- Each identity has its own port of the embedded host, so that its page keeps
  one origin and with it its local storage: Musetric listens on 47206, Musetric
  Dev, a desktop debug build included, on 47205. `src-tauri/build.rs` sets the
  `development` cfg by the same rules that pick the identifier and the desktop
  data folder. On iOS it compares the identifier in `TAURI_CONFIG` with the one
  of `tauri.conf.json`, the identity of Musetric: cargo runs there inside Xcode,
  which the Tauri CLI starts with a few variables of its choice, and
  `MUSETRIC_PUBLISH` is not among them.
  While another process holds the port, the host takes a free one for that run.
- An app in the App Sandbox, as every app of the Mac App Store is, leaves its
  updates to the store and never starts its own updater
  (`APP_SANDBOX_CONTAINER_ID` in `src-tauri/src/update.rs`).
- `src/favicon.svg` is the only icon source, of the app and of the page.
  `pnpm build:icons` redraws the iOS icons that `tauri icon` writes as PNG
  without an alpha channel: App Store Connect refuses an app icon with one.
- `pnpm build:icons` also writes `gen/AppIcon.icon`, an Icon Composer icon of the same
  background and glyph, and on macOS compiles it into `gen/Assets.car` with `actool`
  from Xcode 26 or later. The macOS bundle lists that `Assets.car` next to
  `icon.icns`: macOS 26 draws a bundle with only the legacy icon on a light plate at
  16 and 32 px. The script runs `actool` itself because the Tauri bundler's own call
  fails on the `.icon` with "Bad file descriptor".
- It is the shell of [the product](https://github.com/musetric/headquarters/blob/main/product.md#how-it-is-built) on
  [every platform it supports](https://github.com/musetric/headquarters/blob/main/product.md#where-it-runs): the hidden
  executor WebView is `ExecutorViewPlugin`, `minimumSystemVersion` of
  `tauri.macos.conf.json` and `tauri.ios.conf.json` holds Apple systems at
  version 26, the macOS app is built for Apple silicon alone, `minSdk` of
  `native/android/app/build.gradle.kts` and `tauri.android.conf.json` hold
  Android at version 12, and the Linux build is not offered.
- Pull requests do not build the app (`.github/workflows/appBuild.yml`); the
  installed app is checked by a [release run](https://github.com/musetric/headquarters/blob/main/practices/release.md).

## Data

| Platform | Folder                                                                   |
| -------- | ------------------------------------------------------------------------ |
| Windows  | `%LOCALAPPDATA%\Musetric`                                                |
| macOS    | `~/Library/Application Support/Musetric`                                 |
| Linux    | `$XDG_DATA_HOME/Musetric`, else `~/.local/share/Musetric`                |
| Android  | `/data/user/0/com.musetric.client`                                       |
| iOS      | `Library/Application Support/com.musetric.client` in the app's container |

The folder holds `storage/db/app.db`, `storage/blobs`, `storage/work`, `models`
and `logs` (`src-tauri/src/lib.rs`). A desktop debug build uses
`Musetric Dev` (`src-tauri/src/lifecycle.rs`), a local `pnpm build:app` the
installed app's folder; one process holds a folder at a time. A mobile
development build is an app of its own: on Android its folder is
`/data/user/0/com.musetric.client.dev`, on iOS
`Library/Application Support/com.musetric.client.dev` in its own container.

## Log

Every platform keeps the log of the last 7 days in `logs`, a file a day and at most
5 MiB together (`packages/server/src/kept_log.rs`). A line has its time in UTC, its level
and who wrote it. The host writes the lines of our own crates, the GPU executor's page
among them, and the warnings of other crates. A day that writes too much loses its own
earlier lines, never those of another day. A line equal to the one before it is counted,
not written again.

No line names a song, a recording, a file of the user, a word of the lyrics or an audio
device, and the folder of the app stands as `<data>`, since its path can hold a person's
name. The log stays on the device: the app sends it nowhere.

The page writes there too (`packages/frontend/src/log`), and so do the engine's workers
their faults (`packages/engine/src/common/faultLog.cross.ts`):

- a press, as the text of `en.json` the control shows, with the names left out of it, and
  a key as its code; a control that shows no such text is only a kind of a control;
- what of the engine's state changed, a seek, the page shown, hidden or frozen, a page that
  stood still for 2 s or more, a request that failed, a line of the console;
- the frames a second while a song plays, once a minute and at once when they fall below 30:
  `page`, what the page could draw; `picture`, what the worker of Notes and Spectrum drew,
  out of the frames it was `asked` for, with its `slowest`; and on Android `screen`, what
  the app's window drew (`DeviceLog.kt`), with the display's rate, the power saving and
  the heat. A `picture` far below its `page` with a small `slowest` was not asked for its
  frames; with a large one it waited for the GPU.

A page writes at most 150 lines a minute, and 150 more of warnings and errors, and says how
many it left out. On Android the
start of a page tells how the last runs of the app ended.

`GET /api/log` of the host gives it whole. From a phone with USB debugging, a published
build too, while Musetric runs there:

```sh
pnpm read:log <serial>
```

The same lines go to stderr. It reaches `logcat` on Android, with the tag
`RustStdoutStderr` and the priority Info, so a filter by priority finds no error: the
level is a word of the text. On iOS it reaches the unified log of a debug build only:
Tauri keeps a release build's lines back.

What the native engine tells the page of a failure, of its output closed or open
again and of a microphone lost is a line of the log too (`src-tauri/src/engine.rs`),
so the log keeps what a notice said. So is each order of the system's controls, with
whether the song played when it came (`packages/nativeEngine/src/remote.rs`).

## Toolchain

- Android: `ANDROID_HOME`, `NDK_HOME` and `ANDROID_NDK_HOME` at the same NDK,
  and JDK 21 in `JAVA_HOME`.
- Android on Windows: `sdk.dir` in forward slashes, the NDK's LLVM `bin` on
  `PATH`, and its `clang.exe`, not the `.cmd` wrapper, as Cargo's linker for
  `aarch64-linux-android` with `-Clink-arg=--target=aarch64-linux-android31`.
- iOS: Xcode, the `aarch64-apple-ios` Rust target, XcodeGen and an Apple team
  id in `DEVELOPMENT_TEAM`.
