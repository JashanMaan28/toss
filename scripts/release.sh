#!/bin/zsh
# Publishes a version: scripts/release.sh 1.2.0
# Needs keys/update.pem, the Android signing key, a section for the version in CHANGELOG.md, and `gh auth login`.
set -euo pipefail
cd "${0:A:h}/.."
version=${1:?Usage: scripts/release.sh 1.2.0}
fail() { print -u2 "$1"; exit 1 }

[[ $version =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || fail "Versions look like 1.2.0."
[[ -f keys/update.pem ]] || fail "keys/update.pem is missing. Without it, the apps won't trust the update."
[[ -f apps/android/signing.properties ]] || fail "apps/android/signing.properties is missing. Without it, the Android app can't update."
[[ $(git branch --show-current) == main ]] || fail "Switch to main first."
[[ -z $(git status --porcelain) ]] || fail "Commit your changes first."
notes=$(awk -v start="## [$version]" 'index($0, start) == 1 { on = 1; next } /^## |^\[[^]]+\]: / { on = 0 } on' CHANGELOG.md)
[[ -n ${notes//[[:space:]]/} ]] || fail "Add $version to CHANGELOG.md first."
! gh release view "v$version" >/dev/null 2>&1 || fail "$version is already out."

print $version > VERSION
(cd apps/windows && npm version $version --no-git-tag-version --allow-same-version >/dev/null)
[[ -z $(git status --porcelain) ]] || git commit -qam "Release $version"
git push -q origin main
commit=$(git rev-parse HEAD)

print "Waiting for CI"
until run=$(gh run list --workflow ci.yml --commit $commit --event push --limit 1 --json databaseId --jq '.[0].databaseId // empty') && [[ -n $run ]]; do sleep 3; done
gh run watch $run --exit-status --interval 10 >/dev/null || fail "CI failed: gh run view $run"
# The Windows app is built there and signed here, so it must come from GitHub's own computers.
runner=$(gh api "repos/{owner}/{repo}/actions/runs/$run/jobs" --jq '.jobs[] | select(.name == "Windows") | "\(.runner_group_id) \(.runner_group_name)"')
[[ $runner == "0 GitHub Actions" ]] || fail "The Windows app wasn't built by GitHub: ${runner:-no runner}"

out=dist/release/$version
[[ ! -e $out ]] || fail "$out is left over from an earlier try. Move it away first."
mkdir -p $out
gh run download $run --name windows --dir $out
scripts/mac.sh
scripts/android.sh
cp dist/Toss.dmg dist/Toss.apk $out/
ditto -c -k --norsrc --noextattr --keepParent dist/Toss.app $out/Toss-mac.zip
scripts/sign.sh $out $version

print -r -- "$notes" > $out/notes.md
gh release create "v$version" --target $commit --title "Toss $version" --notes-file $out/notes.md \
  $out/{Toss.dmg,Toss-Setup.exe,Toss-Portable.exe,Toss.apk,Toss-mac.zip,update.json,update.json.sig}
