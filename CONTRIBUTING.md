# Contributing

Bug reports and pull requests are welcome. For anything bigger than a fix, open an issue first so nobody's work is wasted.

## Where things are

| Folder | What's in it |
| --- | --- |
| `Sources/TossCore` | Mac: ADB, app files, scanning and updates. No interface. |
| `Sources/Toss` | Mac: the SwiftUI app |
| `windows` | Windows: an Electron app that speaks ADB itself |
| `android` | Android: a Compose app that speaks ADB itself |
| `scripts` | Building, signing and releasing |

The three apps share no code, but they share their behavior and wording. If you change one, change the others too.

## Build

```sh
scripts/build.sh                                       # Mac: Xcode 26 or newer
cd windows && npm ci && npm start                      # Windows: Node 22 or newer, also starts on a Mac
cd android && ./gradlew installDebug                   # Android: JDK 17 or newer and the Android SDK
```

Releases of the Windows app are built with `npm run dist`, on Windows.

## Test

```sh
swift test
cd windows && npm test
cd android && ./gradlew testDebugUnitTest
```

Some tests need more, and are skipped without it. Use a throwaway TV emulator, because they install and remove apps.

<details>
<summary>Tests that need a TV or a scanner</summary>

- **Mac:** `TOSS_TEST_SERIAL` (an ADB serial), `TOSS_TEST_FIXTURES`, `TOSS_TEST_APK`, `TOSS_TEST_SCANNER`, `TOSS_TEST_SCAN_FILES`, and `TOSS_TEST_ADB=1` to download ADB
- **Windows:** `TOSS_TEST_TV` (an address), `TOSS_TEST_KEY`, `TOSS_TEST_FIXTURES`, `TOSS_TEST_CLAMAV`, `TOSS_TEST_SCANNER`, `TOSS_TEST_WINDOWS_ZIP`
- **Android:** `./gradlew connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.tv=10.0.2.2:15555`

The files the TV tests install are in `android/app/src/androidTest/assets`.

</details>

## Wording

Keep it short. Say what to do, not what went wrong inside. Use sentence case and no exclamation marks.

## Release

Only the maintainer can release, because the keys never leave their computer:

- `keys/update.pem` signs the list of files that the apps trust for updates.
- `android/release.jks` and `android/signing.properties` sign the Android app.

If any of them is lost, installed copies of Toss can't be updated anymore.

1. Move the entries under **Unreleased** in `CHANGELOG.md` to a new version, and commit.
2. Run `scripts/release.sh 1.2.0`.

The script sets the version, waits for CI to build the Windows app, builds the others, signs everything and publishes it. The **Updates** workflow then checks that an older Windows version updates to it.
