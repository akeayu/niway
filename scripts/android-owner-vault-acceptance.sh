#!/usr/bin/env bash
set -euo pipefail
mkdir -p artifacts

# Never dump unrestricted Logcat: Capacitor bridge diagnostics can contain plugin
# responses. Capture only explicit non-secret MYFIN tags and redact key-shaped
# Base64 values before writing CI output or artifacts.
safe_logcat() {
  local destination="${1:-}"
  local output
  output="$(adb logcat -d -v brief -s MYFIN_OWNER_ACCEPTANCE:I MYFIN_OWNER_KDF_TIMING:I MYFIN_SQLCIPHER_VERIFY:I MYFIN_STARTUP_TIMING:I '*:S' 2>/dev/null | sed -E 's/[A-Za-z0-9+\/]{40,}={0,2}/[REDACTED_BASE64_SECRET]/g')"
  if [ -n "$destination" ]; then
    printf '%s\n' "$output" > "$destination"
  else
    printf '%s\n' "$output"
  fi
}

# TCG emulators can report boot-complete before PackageManager is ready.
adb wait-for-device
boot_ready=0
for attempt in $(seq 1 90); do
  if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] &&
     adb shell cmd package list packages >/dev/null 2>&1; then
    boot_ready=1
    break
  fi
  sleep 2
done
if [ "$boot_ready" -ne 1 ]; then
  safe_logcat artifacts/diagnostics-safe.log
  cat artifacts/diagnostics-safe.log
  echo "Android package service did not become ready after emulator boot."
  exit 1
fi

install_ok=0
for attempt in $(seq 1 5); do
  if adb install artifacts/app-debug.apk; then
    install_ok=1
    break
  fi
  echo "APK install attempt $attempt failed; waiting for PackageManager recovery."
  sleep 5
  adb wait-for-device
done
if [ "$install_ok" -ne 1 ]; then
  adb shell getprop
  safe_logcat artifacts/diagnostics-safe.log
  cat artifacts/diagnostics-safe.log
  echo "APK installation failed after five attempts."
  exit 1
fi

adb shell pm clear com.myfin.app.ciacceptance
adb logcat -c
adb shell monkey -p com.myfin.app.ciacceptance 1

first_pass=0
for attempt in $(seq 1 90); do
  if safe_logcat | grep -q FIRST_INSTALL_WRONG_CREDENTIAL_AND_LOCK_PASS; then
    first_pass=1
    break
  fi
  if safe_logcat | grep -q FAIL; then
    safe_logcat artifacts/owner-vault-first-install-failure.log
    cat artifacts/owner-vault-first-install-failure.log
    safe_logcat artifacts/diagnostics-safe.log
  cat artifacts/diagnostics-safe.log
    exit 1
  fi
  sleep 2
done

if [ "$first_pass" -ne 1 ]; then
  safe_logcat artifacts/owner-vault-first-install-timeout.log
  cat artifacts/owner-vault-first-install-timeout.log
  safe_logcat artifacts/diagnostics-safe.log
  cat artifacts/diagnostics-safe.log
  echo "First-install owner acceptance marker was not observed."
  exit 1
fi

# Preserve the first-install evidence before clearing Logcat for restart checks.
mkdir -p artifacts
safe_logcat artifacts/owner-vault-first-install.log
grep -q PIN_WRONG_CREDENTIAL_REJECTED_AND_CORRECT_PIN_UNLOCK_PASS artifacts/owner-vault-first-install.log || {
  echo "PIN wrong-credential rejection and correct unlock evidence is missing."
  exit 1
}
grep -q BUSINESS_REGISTRATION_ISOLATED_LEDGER_PASS artifacts/owner-vault-first-install.log || {
  echo "Business registration and isolated-ledger acceptance evidence is missing."
  exit 1
}

adb shell am force-stop com.myfin.app.ciacceptance
adb logcat -c
adb shell monkey -p com.myfin.app.ciacceptance 1

restart_pass=0
for attempt in $(seq 1 60); do
  if safe_logcat | grep -q PROCESS_RESTART_LOCKED_AND_SQLCIPHER_REOPEN_PASS; then
    restart_pass=1
    break
  fi
  if safe_logcat | grep -q FAIL; then
    safe_logcat artifacts/owner-vault-process-restart-failure.log
    cat artifacts/owner-vault-process-restart-failure.log
    safe_logcat artifacts/diagnostics-safe.log
  cat artifacts/diagnostics-safe.log
    exit 1
  fi
  sleep 2
done

if [ "$restart_pass" -ne 1 ]; then
  safe_logcat artifacts/owner-vault-process-restart-timeout.log
  cat artifacts/owner-vault-process-restart-timeout.log
  safe_logcat artifacts/diagnostics-safe.log
  cat artifacts/diagnostics-safe.log
  echo "Process-restart lock marker was not observed."
  exit 1
fi

safe_logcat artifacts/owner-vault-process-restart.log
grep -q BUSINESS_PASSWORD_LOCKED_AFTER_OWNER_RESTART_PASS artifacts/owner-vault-process-restart.log || {
  echo "Business-specific password lock and restart evidence is missing."
  exit 1
}
