# Changelog

All notable changes to Toss are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-30

First public release. Version 1.0 can't update itself, so install this one by hand. After that, Toss stays up to date.

### Added

- Updates install by themselves. Every update is checked against a signature first. You can turn this off in settings.
- A setup guide for the first run, with the right steps for Fire TV, Google TV and Android TV.
- A help page that finds which step between you and your TV is broken, and says how to fix it.
- The Mac app downloads ADB from Google if you don't have it.

### Security

- An app that changes after you approved its scan is scanned again before it installs.
- Parts of an app that can't be scanned, because they claim to be encrypted, no longer count as clean.
- On Android, every part of an app is looked up, including its data, not only the main one.

## 1.0.0 - 2026-12-30

Never published here.

### Added

- Apps for Mac, Windows and Android that install APK, XAPK, APKS and APKM files on a TV.
- A list of the apps on your TV, to open or remove them.
- Optional malware scanning, with ClamAV on computers and VirusTotal on Android.

[Unreleased]: https://github.com/JashanMaan28/toss/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/JashanMaan28/toss/releases/tag/v1.1.0
