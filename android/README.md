# Clank's Android app

A small app that shows Clank's display full screen on a tablet and gives it what a web page in a browser cannot have:

- the tablet's other apps: the page gets `window.ClankShell`, through which Clank lists them and opens one, or a link in one
- the microphone without a touch, so hands-free listening starts as soon as the app opens
- the tablet's location, for the weather and the planes overhead (asked for the first time a widget wants it)
- sound without a touch
- a screen that stays on, with the system bars hidden

Everything else is the same web page a browser shows. The whole app is `app/src/main/java/dev/clank/shell/MainActivity.java`.

## Building

It needs Java 17, Gradle and the Android SDK (platform 36 and build-tools 36). `docs/operations.md` says where they are on the computer that runs Clank.

```
cd android
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
gradle --no-daemon assembleDebug -PclankUrl=https://<the display's address>/
```

`-PclankUrl` is the address the app opens. It is given when building and never written in the repository; left out, the app asks for it the first time it is opened. The result is `app/build/outputs/apk/debug/app-debug.apk`.

## Putting it on a tablet

Copy the built file to `.cache/clank.apk` in the project. The display server then offers it at `/clank.apk`:

1. On the tablet, open Chrome and go to `https://<the display's address>/clank.apk`.
2. Download it, open it, and allow Chrome to install apps when Android asks.
3. Open Clank and allow the microphone.

An update installs over the old one the same way, because every build on one computer is signed with that computer's debug key. A build from a different computer has a different key, and Android will refuse it until the old app is removed.

Raise `versionCode` and `versionName` in `app/build.gradle` when the app's behaviour changes.

## What the page can ask of it

| `window.ClankShell` | Returns |
|---|---|
| `listApps()` | JSON: `[{"name": ..., "package": ...}]`, every app that can be opened |
| `openApp(package)` | `true` if the app was opened |
| `openLink(url)` | `true` if something on the tablet opened the link |
| `version()` | The app's version |

`answerShell` in `client/client.js` is the only caller. To add an ability, add a method here, a case there, an action name to `SHELL_ACTIONS` in `desk_display/server.py`, and a tool in `desk_display/tablet_tools.py`.

## Limits

- **Only the display's own address is shown.** Any other link opens outside the app, and only that address is given the microphone and `ClankShell`. This matters: `ClankShell` is handed to whatever page the WebView shows.
- **Once another app is in front, Clank cannot hear.** The page is in the background and Android stops its microphone. Listening in the background needs a foreground service, which is not built.
- **Plain http is allowed**, for an address on the tablet itself or a test emulator. The microphone still needs https or localhost.
- It has been run on a Galaxy Tab A11+ and in an emulator. Nothing else.

## Testing without a tablet

An emulator works, with the address `http://10.0.2.2:8765/` (the emulator's name for the computer it runs on), or `http://localhost:8765/` after `adb reverse tcp:8765 tcp:8765`. The emulator and its system image take about 7 GB, so they are not kept installed.
