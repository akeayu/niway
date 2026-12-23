#!/usr/bin/env bash
set -euo pipefail

APK="android/app/build/outputs/apk/debug/app-debug.apk"
LOG="/tmp/myfin-finance-persistence-logcat.txt"
test -s "$APK"
timeout 180s adb wait-for-device
timeout 180s adb shell 'until [ "$(getprop sys.boot_completed)" = "1" ]; do sleep 2; done'
timeout 240s adb install -r "$APK"
: > "$LOG"
adb logcat -b main -c
adb logcat -b main -s MYFIN_ANDROID_SMOKE:I > "$LOG" 2>&1 &
LOGCAT_PID=$!
trap 'kill "$LOGCAT_PID" 2>/dev/null || true; wait "$LOGCAT_PID" 2>/dev/null || true' EXIT

wait_marker(){
  local marker="$1"
  for attempt in $(seq 1 120); do
    if grep -Fq "$marker" "$LOG"; then
      echo "PASS: observed $marker"
      return 0
    fi
    if grep -Fq "MYFIN_FINANCE_PERSISTENCE:FAIL" "$LOG"; then
      echo "FAIL: Android finance persistence smoke reported an error"
      cat "$LOG"
      return 1
    fi
    if [ "$attempt" -gt 15 ] && ! timeout 10s adb shell pidof com.myfin.app >/dev/null 2>&1; then
      echo "FAIL: MYFIN Android app process exited before $marker"
      cat "$LOG"
      return 1
    fi
    sleep 2
  done
  echo "FAIL: timed out waiting for $marker"
  cat "$LOG"
  return 1
}

timeout 120s adb shell am start -W -n com.myfin.app/.MainActivity
wait_marker "MYFIN_FINANCE_PERSISTENCE:FIRST_INSTALL_PASS"
timeout 60s adb shell am force-stop com.myfin.app
adb logcat -b main -c
: > "$LOG"
timeout 120s adb shell am start -W -n com.myfin.app/.MainActivity
wait_marker "MYFIN_FINANCE_PERSISTENCE:PROCESS_RESTART_PASS"
echo "PASS: SQLCipher-backed finance command survived process termination and replayed exactly once."
