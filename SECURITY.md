# Security

## Report a problem

Please [report it privately](https://github.com/JashanMaan28/toss/security/advisories/new), not in a public issue. Expect an answer within a week.

Only the latest version gets fixes. Toss updates itself, so most people already have it.

## What Toss promises

- **Updates are signed.** Each release has an `update.json` with the SHA-256 of every file, signed with ECDSA P-256. The public key is built into the apps. Files that don't match are never installed, and neither are older versions. The key is kept off GitHub.
- **You install what was scanned.** With scanning on, Toss unpacks an app, scans the files it will send to your TV, and sends those same files. On computers, the scanner has to prove it looked inside each one. An app that changes after you approve it is scanned again.
- **Toss asks when a TV moves.** If your TV shows up at another address, Toss doesn't connect until you confirm it.
- **Your TV's approval stays with you.** The key that lets Toss talk to your TV never leaves your device.

## What it can't

- A scan that finds nothing doesn't prove an app is safe.
- The Mac and Android apps are built on the maintainer's computer. The Windows app is built by GitHub Actions and then signed, so it also relies on GitHub.
- Someone who blocks your connection to GitHub can keep you on the version you have.
- ADB doesn't let a TV prove who it is. On a network you don't trust, another device could take over your TV's address.
- While ADB debugging is on, devices your TV has approved can control it. Turn debugging off when you don't need it.

## Check a download

```sh
gh release download --repo JashanMaan28/toss --pattern 'update.json*' --pattern Toss-Setup.exe
echo 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQb8DdaTuz3DQJx4DCZw9P2JmM0IvEOqxwlAm8oHa6eo/GeRwYt8DbgD3lNOlcn4hsqg/3/343kSrMWZ0CNzyPA==' | base64 -d | openssl pkey -pubin -inform DER -out toss.pem
openssl dgst -sha256 -verify toss.pem -signature update.json.sig update.json
```

`update.json` then has the right SHA-256 for each file. `Toss-mac.zip` holds the same Mac app as the disk image.
