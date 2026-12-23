#!/usr/bin/env bash
set -euo pipefail
APK="android/app/build/outputs/apk/debug/app-debug.apk"
EVIDENCE="evidence"
PACKAGE="${MYFIN_ANDROID_PACKAGE_ID:-com.myfin.app}"
ACTIVITY="${MYFIN_ANDROID_ACTIVITY:-$PACKAGE/.MainActivity}"
mkdir -p "$EVIDENCE"
test -s "$APK"
test -s "$EVIDENCE/myfin-candidate.apk"
cmp --silent "$APK" "$EVIDENCE/myfin-candidate.apk"
APK_SHA="$(sha256sum "$APK" | awk '{print $1}')"
printf 'MYFIN_APK_SHA256=%s\nMYFIN_SOURCE_SHA=%s\n' "$APK_SHA" "$MYFIN_TARGET_SHA" | tee "$EVIDENCE/emulator-acceptance.txt"

echo "Waiting for hardware-accelerated emulator boot..."
timeout 180s adb wait-for-device
BOOTED=0
for attempt in $(seq 1 180); do
  if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then BOOTED=1; break; fi
  sleep 5
done
if [ "$BOOTED" -ne 1 ]; then
  echo "FAIL: emulator did not finish booting within 900 seconds."
  adb devices -l > "$EVIDENCE/boot-failure-devices.txt" 2>&1 || true
  adb shell getprop > "$EVIDENCE/boot-failure-getprop.txt" 2>&1 || true
  exit 1
fi
{
  echo "ANDROID_RELEASE=$(adb shell getprop ro.build.version.release | tr -d '\r')"
  echo "ANDROID_API=$(adb shell getprop ro.build.version.sdk | tr -d '\r')"
  echo "BUILD_FINGERPRINT=$(adb shell getprop ro.build.fingerprint | tr -d '\r')"
  echo "BOOT_COMPLETED=$(adb shell getprop sys.boot_completed | tr -d '\r')"
} | tee -a "$EVIDENCE/emulator-acceptance.txt"
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0

# Enforce a genuine clean install on this newly booted emulator.
adb shell am force-stop "$PACKAGE" >/dev/null 2>&1 || true
adb uninstall "$PACKAGE" >/dev/null 2>&1 || true
if adb shell pm path "$PACKAGE" 2>/dev/null | grep -q '^package:'; then
  echo "FAIL: previous package remains installed; refusing to call this a first install."
  exit 1
fi
adb install "$APK" | tee "$EVIDENCE/install-first.txt"
adb logcat -c
adb logcat -b main -v threadtime -s MYFIN_ANDROID_SMOKE:I > "$EVIDENCE/first-install.log" 2>&1 &
LOGCAT_PID=$!
stop_logcat() {
  if [ -n "${LOGCAT_PID:-}" ]; then
    kill "$LOGCAT_PID" 2>/dev/null || true
    wait "$LOGCAT_PID" 2>/dev/null || true
    LOGCAT_PID=""
  fi
}
trap stop_logcat EXIT

timeout 120s adb shell am start -W -n "$ACTIVITY" | tee "$EVIDENCE/first-launch.txt"
wait_marker() {
  local marker="$1"
  local logfile="$2"
  for attempt in $(seq 1 180); do
    if grep -Fq "$marker" "$logfile"; then
      grep -F "$marker" "$logfile" | tail -n 1
      return 0
    fi
    if grep -Fq "MYFIN_FULL_APP_ACCEPTANCE:FAIL" "$logfile"; then
      echo "FAIL: app emitted its acceptance failure marker."
      return 1
    fi
    if [ "$attempt" -gt 30 ] && ! timeout 8s adb shell pidof "$PACKAGE" >/dev/null 2>&1; then
      echo "FAIL: app process exited before emitting $marker."
      return 1
    fi
    sleep 2
  done
  echo "FAIL: timed out waiting for $marker."
  return 1
}
wait_marker "MYFIN_FULL_APP_ACCEPTANCE:FIRST_INSTALL_PASS" "$EVIDENCE/first-install.log"
stop_logcat
grep -F "MYFIN_FULL_APP_ACCEPTANCE:FIRST_INSTALL_PASS" "$EVIDENCE/first-install.log" | tail -n 1 | tee -a "$EVIDENCE/emulator-acceptance.txt"

# Force-stop (not clear-data/uninstall), then prove SQLCipher and app state reopen.
adb shell am force-stop "$PACKAGE"
for attempt in $(seq 1 30); do
  if ! adb shell pidof "$PACKAGE" >/dev/null 2>&1; then break; fi
  sleep 1
done
adb logcat -c
adb logcat -b main -v threadtime -s MYFIN_ANDROID_SMOKE:I > "$EVIDENCE/process-restart.log" 2>&1 &
LOGCAT_PID=$!
timeout 120s adb shell am start -W -n "$ACTIVITY" | tee "$EVIDENCE/restart-launch.txt"
wait_marker "MYFIN_FULL_APP_ACCEPTANCE:PROCESS_RESTART_PASS" "$EVIDENCE/process-restart.log"
stop_logcat
grep -F "MYFIN_FULL_APP_ACCEPTANCE:PROCESS_RESTART_PASS" "$EVIDENCE/process-restart.log" | tail -n 1 | tee -a "$EVIDENCE/emulator-acceptance.txt"
if grep -Fq "MYFIN_FULL_APP_ACCEPTANCE:FAIL" "$EVIDENCE/first-install.log" "$EVIDENCE/process-restart.log"; then
  echo "FAIL: acceptance failure marker found."
  exit 1
fi

adb devices -l > "$EVIDENCE/adb-devices.txt" 2>&1 || true
{
  echo "FIRST_INSTALL=PASS"
  echo "PROCESS_RESTART=PASS"
  echo "APK_SHA256=$APK_SHA"
  echo "SOURCE_SHA=$MYFIN_TARGET_SHA"
} | tee -a "$EVIDENCE/emulator-acceptance.txt"
echo "PASS: exact packaged MYFIN APK passed clean first install and encrypted process restart."
