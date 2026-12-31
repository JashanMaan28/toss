#!/bin/bash
# Builds dist/Toss.apk. Needs JDK 17 or newer and the Android SDK (ANDROID_HOME, or install Android Studio).
set -euo pipefail
cd "$(dirname "$0")/../apps/android"

# Android only updates an app signed with the same key, so keep release.jks and signing.properties safe.
if [ ! -f signing.properties ]; then
    password=$(openssl rand -hex 24)
    keytool -genkeypair -keystore release.jks -storepass "$password" -alias toss -keyalg RSA -keysize 3072 -validity 20000 -dname CN=Toss
    (umask 077; printf 'storeFile=release.jks\npassword=%s\n' "$password" > signing.properties)
fi

./gradlew assembleRelease
mkdir -p ../../dist
cp app/build/outputs/apk/release/app-release.apk ../../dist/Toss.apk
echo "dist/Toss.apk"
