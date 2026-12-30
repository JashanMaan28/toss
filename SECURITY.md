# Security

## Report a problem

Please [report it privately](https://github.com/JashanMaan28/toss/security/advisories/new), not in a public issue. Expect an answer within a week.

Only the latest version gets fixes. Toss updates itself, so most people already have it.

## What Toss promises

- **Updates are signed.** Each release has an `update.json` with the SHA-256 of every file, signed with ECDSA P-256. The public key is built into the apps. Files that don't match are never installed, even if this GitHub account were taken over.
- **You install what was scanned.** With scanning on, an app that changes after you approve it is scanned again.
- **Your TV's approval stays with you.** The key that lets Toss talk to your TV never leaves your device.

## What it can't

- A scan that finds nothing doesn't prove an app is safe.
- While ADB debugging is on, devices your TV has approved can control it. Turn debugging off when you don't need it.

## Check a download

```sh
gh release download --repo JashanMaan28/toss --pattern 'update.json*' --pattern Toss-Setup.exe
echo 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQb8DdaTuz3DQJx4DCZw9P2JmM0IvEOqxwlAm8oHa6eo/GeRwYt8DbgD3lNOlcn4hsqg/3/343kSrMWZ0CNzyPA==' | base64 -d | openssl pkey -pubin -inform DER -out toss.pem
openssl dgst -sha256 -verify toss.pem -signature update.json.sig update.json
```

`update.json` then has the right SHA-256 for each file. `Toss-mac.zip` holds the same Mac app as the disk image.
