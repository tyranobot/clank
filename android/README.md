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
| `openLinkIn(url, package)` | `true` if that app opened the link. Android by itself often sends a streaming service's link to the browser; this sends it to the service's app |
| `linkApps(url)` | JSON: the packages that claim this link in particular, browsers left out. Nothing is opened |
| `searchApp(package, query)` | `true` if the app opened on its results for the search |
| `version()` | The app's version |

The accessibility service (`Hands.java`) does the same things without the page, and more: it asks the display server for work at `/api/shell/next`, does it, and answers at `/api/shell/answer`. While it is running the server sends every request to it, because Android keeps a service going while another app is in front and does not promise that of the page. Besides the five above it takes `app_look` (what is on screen in the streaming app in front: `{"app", "items": [{"n", "text", "kind"}]}`, or `{"refused": true}` in any other app) and `app_tap`, `app_type`, `app_scroll` and `app_back`, which answer `"ok"`, `"gone"` (look again), `"refused"` (it would buy, rent, subscribe or sign out) or `"outside"` (not a streaming app).

`answerShell` in `client/client.js` is the only caller of `ClankShell`. To add an ability, add a method here, a case there, an action name to `SHELL_ACTIONS` in `desk_display/server.py`, and a tool in `desk_display/tablet_tools.py`.

## Letting Clank press things in other apps

`Hands.java` is an accessibility service: Android's way for one app to read and press another's screen. Clank uses it to finish what a link cannot, such as choosing a live channel in Hulu. It is off until turned on, once, on the tablet:

1. Settings, Apps, Clank, then the three dots at the top right, **Allow restricted settings**. Android asks for this for any app not installed from the Play Store. If the three dots are not there, do step 2 first, tap the greyed-out entry once, and come back.
2. Settings, Accessibility, Installed apps, **Clank: tap inside other apps**, and turn it on. Android's warning speaks of full control of the device, because that is what the permission allows; what this service does with it is below.

In one game, Pokemon Champions (`WATCHED`), the service may take a picture of the screen and touch a point on it, so that Clank can find and read the person's team. A game has no labels, so the service cannot judge those touches; it only makes sure they land while the game itself is in front. While that game is in front the service also shows a small Clank button over it, which opens a panel from the display server (`client/overlay.html`) beside the game; both go when any other app comes to the front. After an update that adds this, Android may need the service turned off and on again before it will take pictures.

Android turns it off again when the app is updated on some tablets; turn it back on the same way.

What it will do is fixed in `Hands.java`, not in anything Clank is told:

- It acts only while an app in its `STREAMING` or `EVERYDAY` list is in front: video streaming apps, and Maps, the clock, the calculator, Samsung News, YouTube Music, Spotify, Google TV, Photos and the gallery. Everywhere else every request is refused, and Android sends it no events from other apps.
- It will not press anything labelled as buying, renting, subscribing, starting a trial or signing out, or showing a price. In the everyday apps it also will not press sharing, posting, sending, calling, ordering, booking or the trash.
- It never reads or fills a password field, and types at most 100 characters.

Adding an app to either list lets Clank read everything in it and press whatever the second rule does not catch. Mail, messages, browsers, shops and settings are left out on purpose. That is a person's decision, and a rebuild.

## Limits

- **Only the display's own address is shown.** Any other link opens outside the app, and only that address is given the microphone and `ClankShell`. This matters: `ClankShell` is handed to whatever page the WebView shows.
- **Once another app is in front, Clank cannot hear.** The page is in the background and Android stops its microphone. Listening in the background needs a foreground service, which is not built.
- **Plain http is allowed**, for an address on the tablet itself or a test emulator. The microphone still needs https or localhost.
- It has been run on a Galaxy Tab A11+ and in an emulator. Nothing else.

## Testing without a tablet

An emulator works, with the address `http://10.0.2.2:8765/` (the emulator's name for the computer it runs on), or `http://localhost:8765/` after `adb reverse tcp:8765 tcp:8765`. The emulator and its system image take about 7 GB, so they are not kept installed.
