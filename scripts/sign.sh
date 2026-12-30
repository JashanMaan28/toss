#!/bin/bash
# Lists the files of a release and signs the list, so the apps only accept updates made with keys/update.pem.
# Usage: scripts/sign.sh <folder> <version>
set -euo pipefail
folder=$1 version=$2 key=${UPDATE_KEY:-$(dirname "$0")/../keys/update.pem}
entry() { printf '"%s":{"file":"%s","size":%s,"sha256":"%s"}' "$1" "$2" "$(wc -c < "$folder/$2" | tr -d ' ')" "$(shasum -a 256 "$folder/$2" | cut -d' ' -f1)"; }
{
    printf '{"version":"%s"' "$version"
    for pair in mac:Toss-mac.zip windows:Toss-Setup.exe portable:Toss-Portable.exe android:Toss.apk; do
        printf ','; entry "${pair%%:*}" "${pair#*:}"
    done
    printf '}\n'
} > "$folder/update.json"
openssl dgst -sha256 -sign "$key" -out "$folder/update.json.sig" "$folder/update.json"
