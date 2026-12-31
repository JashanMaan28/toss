# Changelog

All notable changes to Toss are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.1] - 2026-12-30

### Fixed

- The portable Windows app updates itself. Version 1.1.0 can't, so download this one by hand.
- Uninstalling the Windows app removes its file types and a leftover copy of the installer.
- The progress bar moves while Toss checks an app for malware.

## [1.1.0] - 2026-12-30

First public release. Version 1.0 can't update itself, so install this one by hand. After that, Toss stays up to date.

### Added

- Updates install by themselves. Every update is checked against a signature first. You can turn this off in settings.
- A setup guide for the first run, with the right steps for Fire TV, Google TV and Android TV.
- A help page that finds which step between you and your TV is broken, and says how to fix it.
- The Mac app downloads ADB from Google if you don't have it.

### Fixed

- Malware scanning finishes setting up on Windows.
- A TV you added by its address stays selected when Toss finds its name.

### Security

- The scan covers exactly the files that go to your TV. An app that hides parts of itself from the scan no longer counts as clean.
- Toss asks before it connects when your TV shows up at another address.
- Broken or hostile apps, TVs and updates can no longer fill the disk, use up memory or keep Toss waiting forever.
- An app that changes after you approved its scan is scanned again before it installs.
- Parts of an app that can't be scanned, because they claim to be encrypted, no longer count as clean.
- On Android, every part of an app is looked up, including its data, not only the main one.

## 1.0.0 - 2026-12-30

Never published here.

### Added

- Apps for Mac, Windows and Android that install APK, XAPK, APKS and APKM files on a TV.
- A list of the apps on your TV, to open or remove them.
- Optional malware scanning, with ClamAV on computers and VirusTotal on Android.

[Unreleased]: https://github.com/JashanMaan28/toss/compare/v1.1.1...HEAD
[1.1.1]: https://github.com/JashanMaan28/toss/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/JashanMaan28/toss/releases/tag/v1.1.0
