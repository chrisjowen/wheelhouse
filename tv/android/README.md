# Wheelhouse for Google TV

A small Android TV app that shows Wheelhouse's [TV mode](../../docs/guide.md#wheelhouse-on-a-tv) full screen on a Google TV (Chromecast with Google TV, Google TV Streamer, or a TV that runs Google TV or Android TV). It is a single WebView of the gateway's `/tv`. That page signs the TV in as a **screen**, then opens your machine's Wheelhouse at `/tv`. The app adds what a WebView lacks on a TV:

- Back goes to the page first.
- Speech comes from Android's own recogniser, which hears the remote's mic.
- It has a launcher banner.

It isn't on the Play Store yet: you sideload it.

## Which APK

CI builds the app on every pull request and push. Open the run on GitHub (**Actions → CI → the run**) and download the **wheelhouse-tv** artifact, a zip that holds:

| File                              | Opens                                         |
| --------------------------------- | --------------------------------------------- |
| `wheelhouse-tv.apk`               | `https://fleetyard.io/tv`                     |
| `wheelhouse-tv-dev-fleetyard.apk` | `https://dev.fleetyard.io/tv` (Fleetyard Dev) |
| `wheelhouse-tv-debug.apk`         | for development ([below](#a-debug-build))     |

The first two are the same app pointed at different gateways, so installing one replaces the other. For a gateway of your own, [build it](#building) with `-Pwheelhouse.url`.

## Install it on your TV

Both ways need the TV and your computer on the same network.

### With adb

1. On the TV, turn on Developer options. Go to **Settings → System → About**, then select **Android TV OS build** seven times.
2. Turn on debugging in **Settings → System → Developer options**:
   - Most models use **USB debugging**, which also allows adb over the network.
   - Newer models (the Google TV Streamer) use **Wireless debugging**. Select it to see an IP address and port, and use **Pair device with pairing code**.
3. Find the TV's IP address in **Settings → Network & Internet**, under your network.
4. Connect from your computer. [adb](https://developer.android.com/tools/releases/platform-tools) comes with Android's platform tools (on macOS, `brew install android-platform-tools`).
   ```bash
   adb connect <tv-ip>:5555                 # USB debugging; allow it on the TV
   # or, with Wireless debugging:
   adb pair <tv-ip>:<pairing-port>          # type the pairing code
   adb connect <tv-ip>:<port>
   ```
5. Install it:
   ```bash
   adb install -r wheelhouse-tv.apk
   ```
6. Open **Wheelhouse** from **Apps** on the Google TV home screen.

### With Downloader

1. On the TV, install **Downloader** (by AFTVnews) from the Play Store.
2. Allow it to install apps: **Settings → Apps → Security & restrictions → Unknown sources → Downloader**.
3. Serve the APK from your computer. A CI artifact needs a GitHub sign-in, so the TV can't fetch one directly.
   ```bash
   cd <folder with the APK> && python3 -m http.server 8000
   ```
4. In Downloader, enter `http://<computer-ip>:8000/wheelhouse-tv.apk`, install it, and let Downloader delete the APK afterwards.

### Updating

Install a newer APK the same way, over the one you have. Every build is signed with the same key ([Signing](#signing)), so it replaces the last one and keeps the TV signed in.

## Sign in the TV

The first time, the app opens the gateway's **Sign in this TV**. It shows a code, a QR code and the TV's two-word name.

1. On your phone, open the gateway's `/pair` (or scan the QR code) and type the code.
2. Pick the TV's name from the four shown, and choose which of your machines it shows.
3. Approve it with your passkey.

The TV then opens that machine's Wheelhouse at `/tv`, and does so by itself each time after, for as long as its sign-in lasts. The TV appears in **My machines**, where you can remove it.

## Using it

- **The D-pad** moves the focus and **OK** selects. To approve, hold OK until the button fills.
- **Back** closes what is open, then goes back a screen. On the Bridge, the first Back opens the left rail and the next closes the app.
- **Talk to Firstmate**, in the rail, or a **Reply** button, listens through the remote's mic. The first time, the TV asks to let Wheelhouse record audio. If it hears nothing, type the reply with the on-screen keyboard instead.
  - The remote's Assistant button stays with Google Assistant, and the app never sees it.
  - A remote with its own search or mic key that reaches apps opens Talk to Firstmate too.
- The screen stays on while the app is open. After a minute without a key, `/tv` shows its ambient screen, which drifts slowly against burn-in.

If the gateway can't be reached, the app says so and tries again every 15 seconds.

## Building

You need JDK 17 or later and the Android SDK with platform 36. Either set `ANDROID_HOME`, or set `sdk.dir` in `local.properties`. The Gradle wrapper downloads the rest.

```bash
cd tv/android
./gradlew assembleRelease     # app/build/outputs/apk/release/app-release.apk
./gradlew assembleDebug       # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease -Pwheelhouse.url=https://gateway.example.net/tv
```

### Signing

Without a release key, the release APK is signed with `app/debug.keystore`, Android's standard debug key (password `android`), which is checked in so that every build installs over the last. That key is public. It is fine for sideloading on your own TV, but never for the Play Store. To sign with a key of your own, set these before building:

- `WHTV_KEYSTORE` (the keystore's path)
- `WHTV_KEYSTORE_PASSWORD`
- `WHTV_KEY_ALIAS`
- `WHTV_KEY_PASSWORD`

An APK signed with another key doesn't install over this one: uninstall it first.

### A debug build

A debug build installs beside the release (`io.github.chrisjowen.wheelhouse.tv.debug`), opens `http` addresses, lets Chrome inspect its WebView (`chrome://inspect`), and takes another address from adb, which it keeps until you reset it. To try it against a Wheelhouse on your computer:

```bash
adb reverse tcp:4310 tcp:4310
adb shell am start -n io.github.chrisjowen.wheelhouse.tv.debug/io.github.chrisjowen.wheelhouse.tv.MainActivity \
  --es url http://127.0.0.1:4310/tv
adb shell am start -n io.github.chrisjowen.wheelhouse.tv.debug/io.github.chrisjowen.wheelhouse.tv.MainActivity \
  --ez reset true                          # back to the built-in address
```

A release build never takes an address from outside, since any app on the TV could start it.

To try it without a TV, use a Google TV emulator:

```bash
sdkmanager "emulator" "platform-tools" "system-images;android-36;google-tv;arm64-v8a"
avdmanager create avd -n tv -k "system-images;android-36;google-tv;arm64-v8a" -d tv_1080p
emulator -avd tv
```

Use `x86_64` in place of `arm64-v8a` on an Intel machine. `adb shell input keyevent DPAD_RIGHT` (or `DPAD_CENTER`, `BACK` or `SEARCH`) presses a remote's keys.

## How it works

`MainActivity.kt` holds one WebView, and the WebView opens only the gateway and its subdomains (the relay hosts and their previews). The app:

- turns on cookies, including third-party ones for a framed preview's host;
- turns on the wide viewport, which the gateway's TV pages ask for;
- keeps the TV's font size from changing either page.

**Back.** Android 13 and later send Back to an `OnBackInvokedCallback`; older versions send it as a key. Either way the app calls the page's `window.wheelhouseTv.back()`. It returns false when nothing is left to go back from, and the app then closes. A remote's search or voice key calls `window.wheelhouseTv.mic()`.

**Talk to Firstmate.** WebView has no `SpeechRecognition`, so `/tv` asks the app to listen (`src/routes/tv/+page.svelte`). It posts `{"type": "listen", "lang": …}` or `{"type": "stop"}` to `WheelhouseAndroid`, an androidx.webkit `WebMessageListener` that only the top page can use, never a preview framed in it. `Voice.kt` runs Android's `SpeechRecognizer` and sends what it hears back through `window.wheelhouseTv`:

- `hearing(text)` as the words come;
- `transcript(text)` when it is done;
- `unheard()` when there is no recogniser, no mic permission, or no speech. The page then offers typing.
