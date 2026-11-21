---
name: clank-android
description: Build Clank's Android app and publish it for the tablet to download. Use after changing anything under android/, or when the tablet needs the app installed or updated.
---

# Building and publishing the Android app

Read `android/README.md` first; it explains what the app is and its limits.

## Build

```
cd android
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export PATH=$JAVA_HOME/bin:$PATH
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
gradle --no-daemon -q assembleDebug -PclankUrl=<the display's https address, ending in />
```

- The display's address is the one `tailscale serve status` prints. Never write it into a tracked file.
- "Task 'assembleDebug' not found" means Gradle could not read `app/build.gradle`. See "Files reading as empty" in `docs/operations.md`.
- If you changed what the app does, raise `versionCode` and `versionName` in `android/app/build.gradle` first.

## Publish

```
cp android/app/build/outputs/apk/debug/app-debug.apk .cache/clank.apk
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' http://127.0.0.1:8765/clank.apk
```

The server offers that file at `/clank.apk`. Then tell the user to open `https://<the display's address>/clank.apk` in Chrome on the tablet and install it over the old one. You cannot install it for them.

## Verify

You cannot see the tablet. After the user installs and opens it:

```
curl -s -X POST -H 'Content-Type: application/json' -d '{"action":"list_apps"}' http://127.0.0.1:8765/api/shell
```

A list of apps means the app is running and the bridge works. "No display running Clank's Android app answered" means it is not open, or the display is still a browser tab. `tools/dev/services.sh status` shows whether its microphone connection is open.

Do not call `open_app` or `open_link` to test without telling the user: it takes over their screen.

## Changing what the app can do

Four places, in this order: a `@JavascriptInterface` method in `MainActivity.java`; a case in `answerShell` in `client/client.js`; the action's name in `SHELL_ACTIONS` in `desk_display/server.py`; a tool in `desk_display/tablet_tools.py`. Only the first needs a new build; say so, because the user must reinstall.

Say plainly what you could not test. The emulator is not kept installed (about 7 GB).
