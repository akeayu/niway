#!/usr/bin/env bash
set -euo pipefail
set -x

APK="android/app/build/outputs/apk/debug/app-debug.apk"
CONTROL_APK="build/webview-control/app/build/outputs/apk/debug/app-debug.apk"
CONTROL_PACKAGE="org.myfin.webviewcontrol"
BACKUP="/tmp/myfin-separate-install-backup.json"

# Hosted Android emulators can take several minutes to service package-manager
# operations after a cold boot. Keep explicit bounds, but do not mistake slow
# emulator startup/install for a native SQLCipher failure.
timeout 180s adb wait-for-device
timeout 180s adb shell 'until [ "$(getprop sys.boot_completed)" = "1" ]; do sleep 2; done'

diagnostic_snapshot() {
  local reason="\${1:-diagnostic}"
  set +x
  echo "===== MYFIN ANDROID DIAGNOSTICS: $reason ====="
  echo "===== DEVICE ====="
  timeout 20s adb get-state 2>&1 || true
  timeout 20s adb shell getprop sys.boot_completed 2>&1 || true
  echo "===== PACKAGE INSTALLATION STATE ====="
  timeout 20s adb shell pm path com.myfin.app 2>&1 || true
  timeout 20s adb shell pm path org.myfin.webviewcontrol 2>&1 || true
  timeout 20s adb shell dumpsys package com.myfin.app 2>&1 | grep -E 'Package \[|versionCode=|versionName=|codePath=|userId=|enabled=' | head -n 40 || true
  echo "===== PROCESS PID AND STATE ====="
  timeout 20s adb shell pidof com.myfin.app 2>&1 || true
  timeout 20s adb shell pidof org.myfin.webviewcontrol 2>&1 || true
  timeout 20s adb shell ps -A 2>&1 | grep -E 'com[.]myfin|org[.]myfin[.]webviewcontrol|webview|sandboxed_process' | tail -n 80 || true
  echo "===== ACTIVITY / FOREGROUND ====="
  timeout 20s adb shell dumpsys activity activities 2>&1 | grep -E 'mResumedActivity|topResumedActivity|com[.]myfin' | tail -n 100 || true
  timeout 20s adb shell dumpsys window windows 2>&1 | grep -E 'mCurrentFocus|mFocusedApp|com[.]myfin' | tail -n 80 || true
  echo "===== PROCESS EXIT HISTORY ====="
  timeout 20s adb shell dumpsys activity exit-info com.myfin.app 2>&1 | tail -n 100 || true
  echo "===== WEBVIEW PROVIDER ====="
  timeout 20s adb shell dumpsys webviewupdate 2>&1 | tail -n 100 || true
  echo "===== SAFE ACCEPTANCE MARKERS ====="
  timeout 30s adb logcat -b main -d -v threadtime -s MYFIN_ANDROID_SMOKE:I MYFIN_SQLCIPHER_VERIFY:I MYFIN_STARTUP_TIMING:I MYFIN_KEYVAULT_TRACE:I 2>&1 | tail -n 700 || true
  echo "===== END DIAGNOSTICS ====="
  set -x
}

# First run a native Activity that uses android.webkit.WebView directly.
# It does not instantiate Capacitor's BridgeActivity or load MYFIN modules.
test -s "$CONTROL_APK"
timeout 240s adb install -r "$CONTROL_APK"
timeout 60s adb logcat -c
timeout 120s adb shell am start -W -n org.myfin.webviewcontrol/.MainActivity
control_seen=0
for attempt in $(seq 1 60); do
  control_log="$(timeout 20s adb logcat -b main -d -v brief -s WEBVIEW_CONTROL:I -t 1000 2>/dev/null || true)"
  if grep -Fq "MYFIN_WEBVIEW_CONTROL_JS_EXECUTED" <<<"$control_log"; then
    control_seen=1
    break
  fi
  if [ "$attempt" -ge 5 ] && ! timeout 10s adb shell pidof "$CONTROL_PACKAGE" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
if [ "$control_seen" -eq 1 ]; then
  echo "PASS: independent native WebView control JavaScript executed."
  sleep 10
  if timeout 10s adb shell pidof "$CONTROL_PACKAGE" >/dev/null 2>&1; then
    echo "PASS: control page renderer remained alive for 10 seconds."
  else
    echo "FAIL: control page process exited after JavaScript execution."
    diagnostic_snapshot "independent native WebView control exited after JS execution"
    exit 1
  fi
else
  echo "FAIL: independent native WebView control did not execute JavaScript."
  diagnostic_snapshot "independent native WebView control failed before JS marker"
  exit 1
fi
timeout 60s adb shell am force-stop "$CONTROL_PACKAGE"
timeout 180s adb uninstall "$CONTROL_PACKAGE"
echo "===== CONTROL PAGE COMPLETE; STARTING MYFIN SMOKE APK ====="

LOGCAT_CAPTURE="/tmp/myfin-android-logcat.txt"
LOGCAT_CAPTURE_PID=""
start_logcat_capture() {
  : > "$LOGCAT_CAPTURE"
  # Keep a continuous host-side copy. The emulator's main buffer can roll over
  # quickly under Google Play Services noise, losing lifecycle markers before
  # a polling command reads them.
  # Capture only MYFIN and platform failure tags. The unfiltered all-buffer
  # stream is dominated by emulator/Play Services traffic and can starve the
  # marker poller on hosted runners.
  adb logcat -b main -v threadtime \
    -s MYFIN_ANDROID_SMOKE:I MYFIN_SQLCIPHER_VERIFY:I MYFIN_STARTUP_TIMING:I MYFIN_KEYVAULT_TRACE:I \
    > "$LOGCAT_CAPTURE" 2>&1 &
  LOGCAT_CAPTURE_PID=$!
  sleep 1
  if ! kill -0 "$LOGCAT_CAPTURE_PID" 2>/dev/null; then
    echo "FAIL: filtered Android logcat capture exited during startup."
    cat "$LOGCAT_CAPTURE" || true
    return 1
  fi
}
stop_logcat_capture() {
  if [ -n "$LOGCAT_CAPTURE_PID" ]; then
    kill "$LOGCAT_CAPTURE_PID" 2>/dev/null || true
    wait "$LOGCAT_CAPTURE_PID" 2>/dev/null || true
    LOGCAT_CAPTURE_PID=""
  fi
}
trap stop_logcat_capture EXIT

wait_for_marker() {
  local marker="$1"
  local dependency_retry=0
  set +x
  for attempt in $(seq 1 180); do
    if ! kill -0 "$LOGCAT_CAPTURE_PID" 2>/dev/null; then
      diagnostic_snapshot "continuous logcat capture exited while waiting for $marker"
      set -x
      echo "Android logcat capture stopped before marker: $marker" >&2
      cat "$LOGCAT_CAPTURE" 2>/dev/null || true
      return 1
    fi
    local log
    log="$(cat "$LOGCAT_CAPTURE" 2>/dev/null || true)"
    local logcat_marker="${marker/:/: }"
    if grep -Fq "$marker" <<<"$log" || grep -Fq "$logcat_marker" <<<"$log"; then set -x; return 0; fi
    if grep -Fq "MYFIN_ANDROID_SMOKE: FAIL" <<<"$log"; then
      diagnostic_snapshot "application failure while waiting for $marker"
      set -x
      printf '%s\n' "$log" | tail -n 350
      return 1
    fi
    if [ "$attempt" -ge 20 ] && ! timeout 10s adb shell pidof com.myfin.app >/dev/null 2>&1; then
      local exit_info
      exit_info="$(timeout 20s adb shell dumpsys activity exit-info com.myfin.app 2>/dev/null || true)"
      # Android 14 recorded the observed PR-run exit as DEPENDENCY DIED:
      # Google Play Services' downloadable-fonts provider died before the
      # fresh-install restore began. Retry only this exact pre-restore case,
      # once; never retry an app exit after restoreBackup() has started.
      local pre_restore_exit=""
      if grep -Fq "reason=10 (USER REQUESTED) subreason=22 (REMOVE TASK)" <<<"$exit_info"; then
        pre_restore_exit="Android removed the freshly installed app task before JS startup"
      elif grep -Fq "reason=12 (DEPENDENCY DIED)" <<<"$exit_info" &&
           grep -Fq "com.google.android.gms/.fonts.provider/FontsProvider" <<<"$exit_info"; then
        pre_restore_exit="Google Play Services fonts provider died before fresh-install restore"
      fi
      if [ "$dependency_retry" -eq 0 ] &&
         [ "$marker" = "MYFIN_ANDROID_SMOKE:SIDECAR_READY" ] &&
         [ -n "$pre_restore_exit" ] &&
         ! grep -Fq "MYFIN_ANDROID_SMOKE:CHECKPOINT FRESH_INSTALL_RESTORE_BEGIN" <<<"$log"; then
        echo "RETRY: $pre_restore_exit; retrying fresh-install launch once before restore starts."
        dependency_retry=1
        timeout 120s adb shell am start -n com.myfin.app/.MainActivity
        continue
      fi
      diagnostic_snapshot "application process exited while waiting for $marker"
      set -x
      printf '%s\n' "$log" | tail -n 350
      echo "Application process exited before marker: $marker" >&2
      return 1
    fi
    sleep 2
  done
  local log
  log="$(cat "$LOGCAT_CAPTURE" 2>/dev/null || true)"
  diagnostic_snapshot "timeout waiting for $marker"
  set -x
  printf '%s\n' "$log" | tail -n 350
  echo "Timed out waiting for $marker" >&2
  return 1
}

set +e
install_output="$(timeout 240s adb install -r "$APK" 2>&1)"
install_rc=$?
set -e
printf '%s\n' "$install_output"
echo "MYFIN_ADB_INSTALL_EXIT_CODE=$install_rc"
echo "===== PACKAGE STATE AFTER INSTALL ====="
timeout 30s adb shell pm path com.myfin.app 2>&1 || true
timeout 30s adb shell dumpsys package com.myfin.app 2>&1 | grep -E 'Package \[|versionCode=|versionName=|codePath=|userId=|enabled=' | head -n 40 || true
if [ "$install_rc" -ne 0 ]; then
  diagnostic_snapshot "adb install exit code $install_rc"
  exit "$install_rc"
fi

timeout 60s adb logcat -c
start_logcat_capture
set +e
start_output="$(timeout 120s adb shell am start -W -n com.myfin.app/.MainActivity 2>&1)"
start_rc=$?
set -e
printf '%s\n' "$start_output"
echo "MYFIN_AM_START_EXIT_CODE=$start_rc"
echo "===== IMMEDIATE POST-LAUNCH SNAPSHOT ====="
diagnostic_snapshot "immediately after am start"
if [ "$start_rc" -ne 0 ]; then
  diagnostic_snapshot "am start exit code $start_rc"
  exit "$start_rc"
fi
wait_for_marker "MYFIN_ANDROID_SMOKE:NATIVE_ACTIVITY_ONCREATE"
wait_for_marker "MYFIN_ANDROID_SMOKE:NATIVE_ACTIVITY_ONRESUME"
wait_for_console_marker() {
  local marker="$1"
  set +x
  for attempt in $(seq 1 180); do
    local log
    log="$(cat "$LOGCAT_CAPTURE" 2>/dev/null || true)"
    if grep -Fq "$marker" <<<"$log"; then set -x; return 0; fi
    if [ "$attempt" -ge 20 ] && ! timeout 10s adb shell pidof com.myfin.app >/dev/null 2>&1; then
      diagnostic_snapshot "application process exited before JavaScript bootstrap marker"
      set -x
      echo "Application process exited before console marker: $marker" >&2
      return 1
    fi
    sleep 2
  done
  diagnostic_snapshot "timeout waiting for JavaScript bootstrap console marker"
  printf '%s\n' "$(cat "$LOGCAT_CAPTURE" 2>/dev/null || true)" | tail -n 350
  set -x
  echo "Timed out waiting for console marker: $marker" >&2
  return 1
}
wait_for_marker "MYFIN_ANDROID_SMOKE:JS_BOOTSTRAP_EXECUTED"
wait_for_marker "MYFIN_ANDROID_SMOKE:JS_ENTRY_EXECUTED"
wait_for_marker "MYFIN_ANDROID_SMOKE:CHECKPOINT WEBVIEW_CAPACITOR_READY"
wait_for_marker "MYFIN_ANDROID_SMOKE:NATIVE_PLUGIN_BRIDGE_READY"
wait_for_marker "MYFIN_ANDROID_SMOKE:CHECKPOINT RUN_ENTERED"
# First installation creates an encrypted, portable backup in app-private files.
wait_for_marker "MYFIN_ANDROID_SMOKE:ROTATION_PENDING"
timeout 120s adb shell am force-stop com.myfin.app
timeout 60s adb logcat -c
timeout 120s adb shell am start -n com.myfin.app/.MainActivity
wait_for_marker "MYFIN_ANDROID_SMOKE:BACKUP_READY"
wait_for_marker "MYFIN_ANDROID_SMOKE:KEYSTORE_ALIAS_LOSS_FAIL_CLOSED"
timeout 120s adb exec-out run-as com.myfin.app cat files/myfin-smoke-backup.json > "$BACKUP"
python3 - <<'PY'
from pathlib import Path
data = Path("/tmp/myfin-separate-install-backup.json").read_text()
assert "MYFIN-ENCRYPTED-BACKUP" in data, "backup envelope header missing"
assert "MYFIN_ANDROID_SMOKE_SENTINEL" not in data, "plaintext marker leaked into backup file"
print(f"PASS: portable backup staged ({len(data)} characters); synthetic plaintext absent")
PY

# Uninstall removes the original app data and Android Keystore namespace.
timeout 180s adb uninstall com.myfin.app
timeout 240s adb install "$APK"
# Stage the encrypted envelope in this package's app-specific external
# files directory. Android grants the owning app access without broad storage
# permissions; unlike /data/local/tmp, the app sandbox can traverse this path.
RECOVERY_STAGE_DIR="/storage/emulated/0/Android/data/com.myfin.app/files"
RECOVERY_STAGE_FILE="$RECOVERY_STAGE_DIR/myfin-smoke-backup.json"
timeout 30s adb shell mkdir -p "$RECOVERY_STAGE_DIR"
timeout 30s adb shell rm -f "$RECOVERY_STAGE_FILE"
timeout 120s adb push "$BACKUP" "$RECOVERY_STAGE_FILE"
# Verify the exact same absolute path that Context.getExternalFilesDir(null)
# resolves for the package before starting the app; fail here with a useful
# staging diagnostic instead of silently continuing into a missing backup.
timeout 30s adb shell ls -ld "$RECOVERY_STAGE_DIR"
timeout 30s adb shell ls -l "$RECOVERY_STAGE_FILE"
timeout 30s adb shell test -s "$RECOVERY_STAGE_FILE"
echo "PASS: recovery envelope staged at $RECOVERY_STAGE_FILE"
# Isolate the fresh-install phase from first-install logcat output so
# stale BACKUP_READY/checkpoint markers cannot authorize a retry.
stop_logcat_capture
timeout 60s adb logcat -c
start_logcat_capture
timeout 120s adb shell am start -n com.myfin.app/.MainActivity

# The second installation must restore the SQLCipher DB and wrap its key with
# the new installation's Android Keystore key, using only the encrypted backup.
# Snapshot app-private files while WAL, rollback-journal and TEMP probes are live.
wait_for_marker "MYFIN_ANDROID_SMOKE:SIDECAR_READY"
echo "===== LIVE APP-PRIVATE SIDECAR INVENTORY ====="
APP_PID="$(timeout 20s adb shell pidof com.myfin.app 2>/dev/null | tr -d '\\r' || true)"
echo "MYFIN_APP_PID=$APP_PID"
timeout 30s adb shell run-as com.myfin.app sh -c 'cd /data/user/0/com.myfin.app && ls -la databases && find . -type f | grep -E "(\\.db(-wal|-shm|-journal)?$|etilqs_)" | sort' || true
: > /tmp/myfin-app-fds.txt
if [ -n "$APP_PID" ]; then
  timeout 30s adb shell run-as com.myfin.app ls -l "/proc/$APP_PID/fd" > /tmp/myfin-app-fds.txt 2>&1 || true
fi
echo "===== OPEN APP FILE DESCRIPTORS ====="
cat /tmp/myfin-app-fds.txt
timeout 120s adb exec-out run-as com.myfin.app sh -c 'cd /data/user/0/com.myfin.app && toybox tar -cf - .' > /tmp/myfin-app-private.tar
python3 - <<'PY'
from pathlib import Path
import tarfile

archive_path = Path("/tmp/myfin-app-private.tar")
assert archive_path.stat().st_size > 4096, "app-private snapshot is unexpectedly small"
with tarfile.open(archive_path, "r:") as archive:
    members = [item for item in archive.getmembers() if item.isfile()]
    names = [item.name for item in members]
    print("APP_PRIVATE_FILES: " + ", ".join(names))
    print("SIDECAR_CANDIDATES: " + ", ".join(name for name in names if name.endswith(("-wal", "-shm", "-journal")) or "etilqs_" in name.lower()))
    required = [
        "databases/myfin_android_smokeSQLite.db-wal",
        "databases/myfin_android_smokeSQLite.db-shm",
        "databases/myfin_journal_smokeSQLite.db-journal",
    ]
    for suffix in required:
        assert any(name.endswith(suffix) for name in names), f"expected live sidecar missing: {suffix}"
    temp_files = [name for name in names if "etilqs_" in name.lower()]
    fd_dump = Path("/tmp/myfin-app-fds.txt").read_text(errors="replace") if Path("/tmp/myfin-app-fds.txt").exists() else ""
    temp_fd_files = [line for line in fd_dump.splitlines() if "etilqs_" in line.lower()]
    assert temp_files or temp_fd_files, "SQLite file-backed TEMP database file was not found in app-private storage or open file descriptors"
    sentinels = (b"MYFIN_WAL_SENTINEL", b"MYFIN_JOURNAL_SENTINEL", b"MYFIN_TEMP_SENTINEL_")
    leaks = []
    for member in members:
        stream = archive.extractfile(member)
        if stream is None:
            continue
        payload = stream.read()
        for sentinel in sentinels:
            if sentinel in payload:
                leaks.append((member.name, sentinel.decode("ascii")))
    assert not leaks, f"plaintext sentinel leaked into app-private file(s): {leaks}"
    print(f"PASS: inspected {len(members)} app-private files; WAL, SHM, rollback journal and TEMP file present; no sentinel plaintext found")
    print("TEMP files in archive: " + ", ".join(temp_files[:10]))
    print("TEMP open descriptors: " + ", ".join(temp_fd_files[:10]))
PY
wait_for_marker "MYFIN_ANDROID_SMOKE:SIDECAR_PASS"
wait_for_marker "MYFIN_ANDROID_SMOKE:RESTORE_PASS"
integrity_count="$(grep -F 'MYFIN_SQLCIPHER_VERIFY database=myfin_android_smoke cipherIntegrityErrorRows=0 sqliteIntegrityResult=ok valid=true' "$LOGCAT_CAPTURE" | wc -l | tr -d ' ')"
if [ "${integrity_count:-0}" -lt 2 ]; then
  echo "FAIL: expected at least two exact per-database SQLCipher/SQLite integrity results from restore and reopen; found ${integrity_count:-0}."
  grep -F 'MYFIN_SQLCIPHER_VERIFY' "$LOGCAT_CAPTURE" || true
  exit 1
fi
echo "PASS: independently captured ${integrity_count} exact SQLCipher cipher_integrity_check errorRows=0 and SQLite integrity_check=ok results."
timeout 120s adb shell run-as com.myfin.app ls -l databases
timeout 120s adb exec-out run-as com.myfin.app cat databases/myfin_android_smokeSQLite.db > /tmp/myfin-android-smoke.db
python3 - <<'PY'
from pathlib import Path
data = Path("/tmp/myfin-android-smoke.db").read_bytes()
assert len(data) > 4096, f"database unexpectedly small: {len(data)} bytes"
assert data[:16] != (b"SQLite format 3" + bytes([0])), "database has a plaintext SQLite header"
assert b"MYFIN_ANDROID_SMOKE_SENTINEL" not in data, "synthetic plaintext marker found in database file"
print(f"PASS: separate-install restored database is encrypted ({len(data)} bytes); plaintext SQLite header and sentinel absent")
PY
