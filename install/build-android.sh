#!/usr/bin/env bash
# Baut die signierte Handy-App (android/) und installiert sie auf Wunsch per USB.
#
#   install/build-android.sh            baut android/app/build/outputs/apk/release/app-release.apk
#   install/build-android.sh --install  und installiert sie auf dem angeschlossenen Handy
#
# Braucht: JDK 17 oder neuer, Android SDK (ANDROID_HOME) mit NDK, git, unter Windows Git Bash.
# Der Signierschlüssel liegt außerhalb des Repos (EDDIE_SIGNING, sonst ~/.eddie-signing) und wird beim
# ersten Lauf angelegt. Ohne ihn lässt sich eine installierte App nicht mehr aktualisieren: sichern!
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
sdk="${ANDROID_HOME:-$HOME/android-sdk}"
[ -d "$sdk/platforms" ] || { echo "Kein Android SDK unter $sdk (ANDROID_HOME setzen)"; exit 1; }
export ANDROID_HOME="$sdk"

if [ ! -f "$root/android/app/src/main/jniLibs/arm64-v8a/libproot.so" ]; then
  echo "== Native Teile bauen (nur beim ersten Mal)"
  ndk="${ANDROID_NDK_HOME:-$(ls -d "$sdk"/ndk/* 2>/dev/null | sort -V | tail -1)}"
  [ -d "$ndk" ] || { echo "Kein NDK unter $sdk/ndk (ANDROID_NDK_HOME setzen)"; exit 1; }
  git -C "$root" submodule update --init
  ANDROID_NDK_HOME="$ndk" bash "$root/android/native/build.sh" </dev/null
fi

signing="${EDDIE_SIGNING:-$HOME/.eddie-signing}"
if [ ! -f "$signing/eddie.jks" ]; then
  echo "== Neuen Signierschlüssel anlegen in $signing"
  mkdir -p "$signing"
  chmod 700 "$signing" 2>/dev/null || true
  (umask 077 && head -c 30 /dev/urandom | base64 | tr -d '/+=\n' >"$signing/password")
  EDDIE_KEYSTORE_PASSWORD="$(cat "$signing/password")" keytool -genkeypair -keystore "$signing/eddie.jks" \
    -storetype PKCS12 -alias eddie -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Eddie Assistant" \
    -storepass:env EDDIE_KEYSTORE_PASSWORD
fi
export EDDIE_KEYSTORE="$signing/eddie.jks"
command -v cygpath >/dev/null && EDDIE_KEYSTORE="$(cygpath -m "$EDDIE_KEYSTORE")"
EDDIE_KEYSTORE_PASSWORD="$(cat "$signing/password")"
export EDDIE_KEYSTORE_PASSWORD

echo "== Oberfläche für das Handy bauen"
[ -d "$root/node_modules/esbuild" ] || (cd "$root" && npm ci --no-audit --no-fund)
node "$root/desktop/build-phone.mjs"

echo "== APK bauen"
(cd "$root/android" && ./gradlew assembleRelease --no-daemon -q)
apk="$root/android/app/build/outputs/apk/release/app-release.apk"
echo "Fertig: $apk"

if [ "${1:-}" = "--install" ]; then
  "$sdk/platform-tools/adb" -d install -r "$apk"
fi
