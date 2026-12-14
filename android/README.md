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

A game draws its whole screen itself, so it has no labels to list or to judge a press by. In one game, Pokemon Champions (`WATCHED` in `Hands.java`), the service may instead take a picture of the screen and touch a point on it, from 0.15: Clank reads the person's teams that way, and builds a team they have agreed to. Nothing in the app can tell what such a touch presses, so what he may spend and change there is a rule he is given (`desk_display/tablet_tools.py`), not one this code keeps. What the code does keep: a picture is taken and a touch lands only while that game's own window is in front, so never in another app and never on a payment sheet, which belongs to the store. A picture is of the whole screen, so it also shows a notification that happens to be over the game at that moment; pictures go to Clank's model and are not written to disk. (This was possible from 23 to 26 November 2026, was taken away at the user's asking, and was put back at their asking on 7 December 2026.) The small Clank button and its panel (`client/overlay.html`) show only over a streaming app, and go when any other app comes to the front. From 0.14 the button can be turned off and on with a switch in the display's dock (a screen with a dot at its edge, beside the one for Clank's voice); the app keeps the choice, and the switch shows only inside the app.

From 0.16 the app lends the display two more things, both for the family calendar. The camera: the display's page, and no other, may ask for it by itself (never together with the microphone), Android asks the person the first time, and it is used only while a person has the calendar's "Take a picture" box open; the picture goes to the server as one small file for Clank to read events from (`docs/architecture.md`). Clank has no tool that opens the camera. And sleep: `asleep(true)` turns the screen's own light down as far as Android allows while the display's sleep mode shows its dark screen, and `asleep(false)` gives it back to the tablet's setting. The screen stays on and takes the touch that wakes it; an app cannot switch a screen off and still be woken by a tap.

Android turns it off again when the app is updated on some tablets; turn it back on the same way.

What it will do is fixed in `Hands.java`, not in anything Clank is told:

- It reads and taps by label only while an app in its `STREAMING` or `EVERYDAY` list is in front: video streaming apps, and Maps, the clock, the calculator, Samsung News, YouTube Music, Spotify, Google TV, Photos and the gallery. Everywhere else every request is refused, and Android sends it no events from other apps.
- It will not press anything labelled as buying, renting, subscribing, starting a trial or signing out, or showing a price. In the everyday apps it also will not press sharing, posting, sending, calling, ordering, booking or the trash.
- It never reads or fills a password field, and types at most 100 characters.

Adding an app to either list lets Clank read everything in it and press whatever the second rule does not catch. Mail, messages, browsers, shops and settings are left out on purpose. That is a person's decision, and a rebuild.

## Limits

- **Only the display's own address is shown.** Any other link opens outside the app, and only that address is given the microphone and `ClankShell`. This matters: `ClankShell` is handed to whatever page the WebView shows.
- **Hearing while another app is in front is new in 0.13 and has not been seen working on a tablet.** While hearing is on at the display (the microphone button in the dock), the app runs a small service, `Ears.java`, that Android requires of any app using the microphone out of sight; it shows "Clank is listening" in the notification shade and Android's own microphone mark stays lit. The microphone is still the page's: the service holds nothing. It is started only while Clank is in front, so after the tablet restarts Clank has to be opened once. Turning hearing off at the display stops it. If Android refuses the service, or the WebView stops the page's microphone anyway, he hears only while in front, as before.
- **When the display cannot be reached the app says why**, as far as it can tell: no Wi-Fi (with a button to the Wi-Fi settings), Tailscale off (with a button that opens Tailscale), or connected but the computer not answering. Those two buttons work only on that page; the display's own pages cannot open the settings.
- **Plain http is allowed**, for an address on the tablet itself or a test emulator. The microphone still needs https or localhost.
- It has been run on a Galaxy Tab A11+ and in an emulator. Nothing else.

## Testing without a tablet

An emulator works, with the address `http://10.0.2.2:8765/` (the emulator's name for the computer it runs on), or `http://localhost:8765/` after `adb reverse tcp:8765 tcp:8765`. The emulator and its system image take about 7 GB, so they are not kept installed.
