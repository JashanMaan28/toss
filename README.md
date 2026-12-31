<div align="center">

<img src="assets/icon.png" width="112" height="112" alt="">

# Toss

Drop an app. It's on your TV.

[Website](https://jashanmaan28.github.io/toss/)

[![CI](https://github.com/JashanMaan28/toss/actions/workflows/ci.yml/badge.svg)](https://github.com/JashanMaan28/toss/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/JashanMaan28/toss)](https://github.com/JashanMaan28/toss/releases/latest)
[![MIT license](https://img.shields.io/github/license/JashanMaan28/toss)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mac-dark.png">
  <img src="docs/mac.png" width="800" alt="Toss sending an app to a TV">
</picture>

</div>

Toss installs Android apps on your Android TV from a Mac, a Windows PC or an Android phone. There's nothing to install on the TV.

It works with TVs, boxes and sticks that run Android TV, Google TV or Fire OS.

## Download

| | | Needs |
| --- | --- | --- |
| **Mac** | [Toss.dmg](https://github.com/JashanMaan28/toss/releases/latest/download/Toss.dmg) | macOS 26, Apple silicon |
| **Windows** | [Toss-Setup.exe](https://github.com/JashanMaan28/toss/releases/latest/download/Toss-Setup.exe) or [portable](https://github.com/JashanMaan28/toss/releases/latest/download/Toss-Portable.exe) | Windows 10 or 11, 64-bit |
| **Android** | [Toss.apk](https://github.com/JashanMaan28/toss/releases/latest/download/Toss.apk) | Android 8 |

Toss isn't in a store, so your device asks once before it opens:

- **Mac:** open Toss, then choose **Open Anyway** in System Settings, Privacy & Security.
- **Windows:** choose **More info**, then **Run anyway**.
- **Android:** let your browser or file app install unknown apps.

After that, Toss updates itself. See [what's new](CHANGELOG.md).

## Use

1. Pick your kind of TV. Toss shows you how to turn on debugging.
2. Choose your TV, then tick **Always allow** on it.
3. Drop an APK, XAPK, APKS or APKM on the window. On a phone, flick an app up to the TV.

<table>
  <tr>
    <td><img src="docs/setup.png" alt="The setup guide, with four steps to turn on debugging"></td>
    <td><img src="docs/help.png" alt="The help page, showing that debugging is off"></td>
    <td width="21%"><img src="docs/phone.png" alt="Toss on a phone, with apps ready to flick up to the TV"></td>
  </tr>
</table>

## If something's wrong

Choose **Not working?** in the app, or **Help** in settings. Toss finds the broken step and tells you the fix.

- **Your TV isn't listed.** Use the same Wi-Fi, turn off any VPN, or enter the TV's IP address.
- **Your TV never asks for approval.** Restart it, then try again.
- **Your TV runs something else,** such as Vega OS on newer Fire TV Sticks. It can't run Android apps.
- **Your TV only offers wireless debugging with a code.** Use the Mac app.

Still stuck? [Report a problem](https://github.com/JashanMaan28/toss/issues/new?template=bug.yml).

## Malware scanning

Off until you turn it on in settings. Toss then checks each app and asks before it installs.

- **Mac and Windows** download [ClamAV](https://www.clamav.net), about 250 MB on a Mac and 330 MB on Windows. Files never leave your computer. Turning scanning off deletes it.
- **Android** looks apps up on [VirusTotal](https://www.virustotal.com) with your own free key. It sends a fingerprint, never the app.

No scanner catches everything. Only install apps you trust and have the right to use.

## Privacy

No accounts, ads or tracking. Toss talks to your TV, and to GitHub for updates. It contacts Google only to download ADB for the Mac app, and the scanners above only if you turn scanning on.

## Contribute

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and release Toss. Report security problems [privately](SECURITY.md).

## License

[MIT](LICENSE). The Windows and Android apps include [Mona Sans](https://github.com/github/mona-sans) under the [SIL Open Font License](apps/windows/ui/MonaSans-OFL.txt).

Toss isn't affiliated with Amazon or Google. Fire TV is a trademark of Amazon. Android TV and Google TV are trademarks of Google.
