#!/usr/bin/env bash
set -Eeuo pipefail
# Device evidence remains mandatory; this harness only repairs adb-shell invocation.
ARTIFACTS="acceptance-artifacts"
mkdir -p "$ARTIFACTS"
REPORT="$ARTIFACTS/acceptance-report.txt"
: > "$REPORT"
exec > >(tee -a "$ARTIFACTS/emulator-acceptance.log") 2>&1
pass(){ echo "PASS: $*" | tee -a "$REPORT"; }
fail(){ echo "FAIL: $*" | tee -a "$REPORT"; }
scenario_log(){ adb logcat -d -s NIWAY_MIGRATION_ACCEPTANCE:I '*:S' > "$ARTIFACTS/$1.log" 2>&1 || true; }
capture_protected_app_inventory(){
  adb shell pm path com.myfin.app | tee "$ARTIFACTS/protected-app-package-$1.txt"
  adb shell run-as com.myfin.app sha256sum files/niway-acceptance/baseline.json | tee "$ARTIFACTS/protected-app-sentinel-$1.sha256"
  adb shell "run-as com.myfin.app sh -c 'if [ -d databases ]; then for f in databases/*; do [ -f \"\$f\" ] && sha256sum \"\$f\"; done | sort; fi'" | tee "$ARTIFACTS/protected-app-databases-$1.txt"
  adb shell "run-as com.myfin.app sh -c 'if [ -d databases ]; then ls -1 databases | sort; fi'" | tee "$ARTIFACTS/protected-app-database-names-$1.txt"
}
finalize_acceptance_artifacts() {
  local status=$?
  if [[ -s "$ARTIFACTS/protected-app-package-before.txt" ]]; then
    capture_protected_app_inventory after || true
  fi
  echo "workflow_exit_code=$status" >> "$REPORT"
  adb logcat -d > "$ARTIFACTS/logcat-v2-full.txt" 2>/dev/null || true
  if [[ -s "$ARTIFACTS/logcat-v1-full.txt" ]]; then
    cat "$ARTIFACTS/logcat-v1-full.txt" "$ARTIFACTS/logcat-v2-full.txt" > "$ARTIFACTS/logcat-full.txt"
  else
    cp "$ARTIFACTS/logcat-v2-full.txt" "$ARTIFACTS/logcat-full.txt" 2>/dev/null || true
  fi
  if [[ ! -s "$ARTIFACTS/owner-unlock-acceptance.log" ]]; then
    adb logcat -d -s MYFIN_OWNER_ACCEPTANCE:I '*:S' | grep -F "NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS" > "$ARTIFACTS/owner-unlock-acceptance.log" || true
  fi
  adb shell pm list packages | grep -E "package:(com\\.myfin\\.app|com\\.niway\\.app)" > "$ARTIFACTS/installed-packages-final.txt" || true
  exit "$status"
}
trap finalize_acceptance_artifacts EXIT

V1_APK="$ARTIFACTS/niway-v1-acceptance.apk"
V2_APK="$ARTIFACTS/niway-migration-candidate.apk"
BASELINE="$ARTIFACTS/protected-app-debug-baseline.apk"
test -s "$V1_APK" && test -s "$V2_APK" && test -s "$BASELINE"
AAPT="$(find "${ANDROID_SDK_ROOT:-${ANDROID_HOME}}/build-tools" -type f -name aapt -perm -111 | sort -V | tail -n 1)"
test -x "$AAPT"
"$AAPT" dump badging "$BASELINE" | grep -F "package: name='com.myfin.app'"
"$AAPT" dump badging "$V1_APK" | grep -F "package: name='com.niway.app'"
"$AAPT" dump badging "$V2_APK" | grep -F "package: name='com.niway.app'"
pass "APK identity check: isolated protected application baseline and NIWAY acceptance candidates have distinct package IDs"

# Install only a synthetic CI fixture in this disposable GitHub emulator.
adb install "$BASELINE"
adb shell monkey -p com.myfin.app 1 >/dev/null
sleep 3
adb shell run-as com.myfin.app mkdir -p files/niway-acceptance databases
SENTINEL='{"fixtureId":"niway-myfin-debug-preservation-v1","ownerId":"niway-ci-owner-0001","balanceMinor":1234567,"currency":"ETB"}'
printf '%s' "$SENTINEL" | adb exec-in run-as com.myfin.app sh -c 'cat > files/niway-acceptance/baseline.json'
python3 - <<'PY'
import sqlite3
path = "acceptance-artifacts/protected-app-baseline-fixture.sqlite"
db = sqlite3.connect(path)
db.execute("PRAGMA journal_mode=DELETE")
db.execute("CREATE TABLE acceptance_accounts (id TEXT PRIMARY KEY, currency TEXT NOT NULL, balance_minor INTEGER NOT NULL)")
db.execute("CREATE TABLE acceptance_transactions (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, amount_minor INTEGER NOT NULL, memo TEXT NOT NULL)")
db.execute("INSERT INTO acceptance_accounts VALUES ('baseline-account-001','ETB',1234567)")
db.execute("INSERT INTO acceptance_transactions VALUES ('baseline-transaction-001','baseline-account-001',2500,'synthetic CI fixture')")
db.commit()
db.execute("VACUUM")
db.close()
PY
adb exec-in run-as com.myfin.app sh -c 'cat > databases/niway_acceptance_fixture.sqlite' < "$ARTIFACTS/protected-app-baseline-fixture.sqlite"
capture_protected_app_inventory before
sha256sum "$BASELINE" | tee "$ARTIFACTS/protected-app-debug-baseline-apk.sha256"
pass "Synthetic protected application debug baseline package, sentinel, and SQLite inventories captured"

adb shell am force-stop com.myfin.app
sleep 2
adb shell pm path com.myfin.app | grep -q 'package:'
if adb shell pidof com.myfin.app 2>/dev/null | grep -q '[0-9]'; then
  fail "Synthetic protected application process remained active after force-stop"
  exit 1
fi
pass "Synthetic protected application package/data retained; background process stopped to protect emulator responsiveness"

wait_marker(){
  local marker="$1" label="$2" timeout="${3:-180}"
  for attempt in $(seq 1 "$timeout"); do
    if adb logcat -d -s NIWAY_MIGRATION_ACCEPTANCE:I '*:S' | grep -q "$marker"; then
      scenario_log "$label"
      echo "$marker" | tee -a "$REPORT"
      return 0
    fi
    sleep 1
  done
  scenario_log "$label-timeout"
  fail "Timed out waiting for $marker"
  return 1
}
dump_ui(){ adb shell uiautomator dump /sdcard/niway-window.xml >/dev/null 2>&1 || true; adb shell cat /sdcard/niway-window.xml 2>/dev/null || true; }
tap_text_once(){
  local needle="$1" coords=""
  # Tap the nearest clickable ancestor of the exact visible label. DocumentsUI
  # exposes several child TextViews inside one clickable row; tapping the child
  # bounds alone is less reliable across emulator/API revisions.
  coords="$(dump_ui | python3 -c 'import sys,xml.etree.ElementTree as E,re
needle=sys.argv[1].strip().lower()
try: root=E.fromstring(sys.stdin.read())
except Exception: sys.exit(1)
parents={child:parent for parent in root.iter() for child in parent}
for target in root.iter("node"):
 text=target.attrib.get("text","").strip().lower()
 desc=target.attrib.get("content-desc","").strip().lower()
 if text != needle and desc != needle: continue
 node=target
 chosen=target
 while node is not None:
  if node.attrib.get("clickable","false").lower()=="true":
   chosen=node
   break
  node=parents.get(node)
 match=re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",chosen.attrib.get("bounds",""))
 if match:
  x1,y1,x2,y2=map(int,match.groups())
  print((x1+x2)//2,(y1+y2)//2)
  sys.exit(0)
sys.exit(1)' "$needle" 2>/dev/null || true)"
  if [ -z "$coords" ]; then return 1; fi
  read -r x y <<< "$coords"
  adb shell input tap "$x" "$y"
  sleep 1
  return 0
}
wait_for_ui_text(){
  local needle="$1" snapshot="$2" timeout="${3:-15}" xml=""
  for attempt in $(seq 1 "$timeout"); do
    xml="$(dump_ui)"
    printf '%s\n' "$xml" > "$snapshot"
    if printf '%s' "$xml" | grep -Fq "$needle"; then return 0; fi
    sleep 1
  done
  return 1
}
long_press_fixture(){
  local filename="$1" coords="" attempt
  # DocumentsUI may expose the directory breadcrumb before the child row has
  # been attached to the accessibility tree after a process restart. Re-dump
  # and retry rather than treating that transient state as a missing fixture.
  for attempt in $(seq 1 20); do
    coords="$(dump_ui | python3 -c 'import sys,xml.etree.ElementTree as E,re
name=sys.argv[1].strip().lower()
try: root=E.fromstring(sys.stdin.read())
except Exception: sys.exit(1)
parents={child:parent for parent in root.iter() for child in parent}
targets=[]
for node in root.iter("node"):
 text=node.attrib.get("text","").strip().lower()
 desc=node.attrib.get("content-desc","").strip().lower()
 if text==name or desc==name or desc=="preview the file "+name:
  targets.append(node)
for target in targets:
 chain=[]
 node=target
 while node is not None:
  chain.append(node)
  node=parents.get(node)
 row=next((item for item in chain if item.attrib.get("resource-id","").endswith("/item_root")),None)
 chosen=row or next((item for item in chain if item.attrib.get("clickable","false").lower()=="true"),target)
 match=re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",chosen.attrib.get("bounds",""))
 if match:
  x1,y1,x2,y2=map(int,match.groups())
  print((x1+x2)//2,(y1+y2)//2)
  sys.exit(0)
sys.exit(1)' "$filename" 2>/dev/null || true)"
    if [[ -n "$coords" ]]; then break; fi
    sleep 1
  done
  if [ -z "$coords" ]; then
    dump_ui > "$ARTIFACTS/saf-picker-row-not-found.xml"
    return 1
  fi
  read -r x y <<< "$coords"
  adb shell input swipe "$x" "$y" "$x" "$y" 1100
  sleep 2
  return 0
}
saf_marker_count(){
  local count
  count="$(adb logcat -d -s NIWAY_MIGRATION_ACCEPTANCE:I '*:S' | grep -F -c "NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS" || true)"
  printf '%s' "${count:-0}"
}
select_fixture(){
  local filename="$1"
  local ui=""
  # The picker can reopen in Recent with no items after a force-stop/reinstall.
  # Navigate the real ACTION_OPEN_DOCUMENT UI deliberately and verify each
  # transition; never substitute a file:// path or bypass SAF selection.
  ui="$(dump_ui)"
  if ! printf '%s' "$ui" | grep -Fq "$filename"; then
    if ! printf '%s' "$ui" | grep -Fq 'text="Downloads"'; then
      # The captured API-34 hierarchy places the Show roots button in the
      # toolbar at [0,128][147,254], with a 32px drawer-edge gesture strip.
      # Retry the accessibility click, then use the documented edge-swipe
      # gesture; verify that the actual roots drawer appears before selecting.
      roots_open=0
      for attempt in $(seq 1 4); do
        ui="$(dump_ui)"
        if printf '%s' "$ui" | grep -Eq 'text="Downloads"|content-desc="Downloads"'; then
          roots_open=1
          break
        fi
        if printf '%s' "$ui" | grep -Fq 'content-desc="Show roots"'; then
          tap_text_once "Show roots" || adb shell input tap 73 191
        else
          adb shell input swipe 8 900 760 900 350
        fi
        sleep 1
        ui="$(dump_ui)"
        if printf '%s' "$ui" | grep -Eq 'text="Downloads"|content-desc="Downloads"'; then
          roots_open=1
          break
        fi
        # Some builds ignore the toolbar click while the picker is settling.
        adb shell input swipe 8 900 760 900 350
        sleep 1
      done
      if [[ "$roots_open" -ne 1 ]] || ! wait_for_ui_text 'text="Downloads"' "$ARTIFACTS/saf-picker-root-list.xml" 5; then
        ui="$(dump_ui)"
        printf '%s\\n' "$ui" > "$ARTIFACTS/saf-picker-root-list-failed.xml"
        adb shell dumpsys activity activities > "$ARTIFACTS/saf-picker-root-list-activity.txt" 2>&1 || true
        fail "DocumentsUI roots drawer did not expose Downloads after toolbar-click and edge-swipe retries"
        return 1
      fi
    fi
    tap_text_once "Downloads" || true
    if ! wait_for_ui_text 'Files in Downloads' "$ARTIFACTS/saf-picker-downloads.xml" 20; then
      # Some DocumentsUI builds omit the header phrase; a Downloads breadcrumb
      # plus a populated directory listing is sufficient.
      ui="$(dump_ui)"
      if ! printf '%s' "$ui" | python3 -c 'import sys,xml.etree.ElementTree as E
try: root=E.fromstring(sys.stdin.read())
except Exception: sys.exit(1)
ok=any(n.attrib.get("resource-id")=="com.android.documentsui:id/breadcrumb_text" and n.attrib.get("text","").strip()=="Downloads" for n in root.iter("node"))
sys.exit(0 if ok else 1)'; then
        dump_ui > "$ARTIFACTS/saf-picker-downloads-failed.xml"
        fail "DocumentsUI did not enter the Downloads directory"
        return 1
      fi
    fi
    if ! wait_for_ui_text "$filename" "$ARTIFACTS/saf-picker-downloads-folder.xml" 10; then
      tap_text_once "NIWAY-Acceptance" || true
      if ! wait_for_ui_text "$filename" "$ARTIFACTS/saf-picker-acceptance-folder.xml" 20; then
        dump_ui > "$ARTIFACTS/saf-picker-navigation-failed.xml"
        adb shell dumpsys activity activities > "$ARTIFACTS/saf-picker-navigation-failed-activity.txt" 2>&1 || true
        fail "Fixture $filename was not visible after verified Downloads/NIWAY-Acceptance navigation"
        return 1
      fi
    fi
  fi
  # ACTION_OPEN_DOCUMENT normally returns the chosen document on a single
  # row tap. The older long-press path is only a fallback because modern
  # DocumentsUI item_root rows are clickable but may not be long-clickable.
  local marker_before marker_after
  marker_before="$(saf_marker_count)"
  if tap_text_once "$filename"; then
    for attempt in $(seq 1 20); do
      marker_after="$(saf_marker_count)"
      if (( marker_after > marker_before )); then
        scenario_log "scenario-saf-selection"
        return 0
      fi
      sleep 1
    done
  fi
  dump_ui > "$ARTIFACTS/saf-picker-single-tap-ui.xml"
  ui="$(dump_ui)"
  if ! printf '%s' "$ui" | grep -Fq "$filename"; then
    # A single tap may have opened a preview; return to the directory before
    # using the compatibility selection gesture.
    adb shell input keyevent 4
    wait_for_ui_text "$filename" "$ARTIFACTS/saf-picker-after-preview-back.xml" 12 || true
  fi
  if ! long_press_fixture "$filename"; then
    dump_ui > "$ARTIFACTS/saf-picker-row-not-found.xml"
    fail "Could not locate the DocumentsUI row for $filename"
    return 1
  fi
  dump_ui > "$ARTIFACTS/saf-picker-selection-mode.xml"
  # A previous V2 selection marker remains in logcat across process restart.
  # Only accept a new marker emitted for this exact ACTION_OPEN_DOCUMENT result.
  if ! tap_text_once "Open"; then tap_text_once "Select" || true; fi
  for attempt in $(seq 1 20); do
    marker_after="$(saf_marker_count)"
    if (( marker_after > marker_before )); then
      scenario_log "scenario-saf-selection"
      return 0
    fi
    sleep 1
  done
  adb shell input keyevent 66
  sleep 2
  marker_after="$(saf_marker_count)"
  if (( marker_after > marker_before )); then
    scenario_log "scenario-saf-selection"
    return 0
  fi
  dump_ui > "$ARTIFACTS/saf-picker-final-ui.xml"
  adb shell dumpsys activity activities > "$ARTIFACTS/saf-picker-final-activity.txt" 2>&1 || true
  adb logcat -d -s ActivityTaskManager:I DocumentsUI:D '*:S' > "$ARTIFACTS/saf-picker-final-log.txt" 2>&1 || true
  fail "Single-tap and compatibility selection did not return $filename through ACTION_OPEN_DOCUMENT"
  return 1
}
assert_no_niway_finance_db(){
  local phase="${1:-}"
  if adb shell "run-as com.niway.app sh -c 'test ! -e databases/myfin_finance_v2SQLite.db && test ! -e databases/myfin_finance_v2'"; then
    if [[ "$phase" == "v2" ]]; then printf 'PERSONAL_DATABASE_ABSENT=PASS\n' | tee "$ARTIFACTS/v2-fresh-install-database-check.txt"; fi
    echo "PASS: personal database is absent before the import decision"
    return 0
  fi
  adb shell "run-as com.niway.app sh -c 'pwd; ls -la databases 2>&1'" || true
  fail "Fresh-install gate found a pre-created personal database or could not verify its absence"
  return 1
}

adb logcat -c
adb install "$V1_APK"
adb shell monkey -p com.niway.app 1 >/dev/null
wait_marker "NIWAY_MIGRATION_GATE_ACCEPTANCE:PASS" "scenario-no-premature-db"
wait_marker "NIWAY_MIGRATION_JOURNAL_ACCEPTANCE:PASS" "scenario-native-journal"
wait_marker "NIWAY_MIGRATION_FIXTURES_READY:PASS" "scenario-fixture-generation" 240
adb logcat -d -s MYFIN_OWNER_ACCEPTANCE:I '*:S' | grep -F "NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS" > "$ARTIFACTS/owner-unlock-acceptance.log"
grep -Fq "NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS" "$ARTIFACTS/owner-unlock-acceptance.log"
assert_no_niway_finance_db
pass "No premature empty personal finance database exists before the user's import decision"
select_fixture "niway-acceptance-v1.json"
wait_marker "NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS" "scenario-saf-v1"
wait_marker "NIWAY_MIGRATION_V1_IMPORT_ACCEPTANCE:PASS" "scenario-v1-restore" 240
adb logcat -d -s MYFIN_KEYVAULT_TRACE:I '*:S' > "$ARTIFACTS/sqlcipher-v1.log"
grep -Fq "VERIFY_DATABASE_KEY_CIPHER_INTEGRITY_COMPLETE" "$ARTIFACTS/sqlcipher-v1.log"
pass "Real V1 personal backup selected through SAF and restored through production service"
# Preserve the V1 device log before clearing logcat for the independent fresh V2 install.
adb logcat -d > "$ARTIFACTS/logcat-v1-full.txt"
adb shell "run-as com.niway.app sh -c 'test -d databases && ls -la databases'" | tee "$ARTIFACTS/v1-restored-database-inventory.txt"
adb shell "run-as com.niway.app sh -c 'test -d databases && for f in databases/*; do [ -f \"\$f\" ] && sha256sum \"\$f\"; done | sort'" | tee "$ARTIFACTS/v1-restored-database-checksums.txt"

# V2 must prove two independently restored encrypted databases and interrupted-import recovery.
adb shell am force-stop com.niway.app
adb uninstall com.niway.app
# Package removal also tears down the old Android activity task asynchronously.
# Do not reinstall/relaunch until both PackageManager and ActivityManager are settled.
cleanup_stable=0
for attempt in $(seq 1 60); do
  package_path="$(adb shell pm path com.niway.app 2>/dev/null | tr -d '\\r' || true)"
  app_pid="$(adb shell pidof com.niway.app 2>/dev/null | tr -d '\\r' || true)"
  # dumpsys retains mLastFocusedRootTask after uninstall; that historical
  # pointer is not a live activity and must not block a safe reinstall.
  foreground_refs="$(adb shell dumpsys activity activities 2>/dev/null | grep -E 'ResumedActivity:|topResumedActivity=|mFocusedApp=' | grep -F 'com.niway.app' || true)"
  if [[ -z "$package_path" && -z "$app_pid" && -z "$foreground_refs" ]]; then
    cleanup_stable=$((cleanup_stable + 1))
    if [[ "$cleanup_stable" -ge 3 ]]; then break; fi
  else
    cleanup_stable=0
  fi
  sleep 1
done
if [[ "$cleanup_stable" -lt 3 ]]; then
  adb shell dumpsys activity activities > "$ARTIFACTS/v2-preinstall-activity-diagnostics.txt" 2>&1 || true
  adb shell dumpsys package com.niway.app > "$ARTIFACTS/v2-preinstall-package-diagnostics.txt" 2>&1 || true
  fail "Android did not settle the previous NIWAY uninstall/activity task before the V2 fresh install"
  exit 1
fi
adb install "$V2_APK"
adb logcat -c
adb shell am start -W -n com.niway.app/.MainActivity
# Require a stable live app process before interpreting absent migration markers as product failures.
stable_pid=""
stable_pid_count=0
for attempt in $(seq 1 30); do
  current_pid="$(adb shell pidof com.niway.app 2>/dev/null | tr -d '\\r' || true)"
  if [[ -n "$current_pid" && "$current_pid" == "$stable_pid" ]]; then
    stable_pid_count=$((stable_pid_count + 1))
    if [[ "$stable_pid_count" -ge 3 ]]; then break; fi
  else
    stable_pid="$current_pid"
    stable_pid_count=0
  fi
  sleep 1
done
if [[ "$stable_pid_count" -lt 3 ]]; then
  adb logcat -d > "$ARTIFACTS/v2-launch-failure-logcat.txt" 2>&1 || true
  adb shell dumpsys activity activities > "$ARTIFACTS/v2-launch-failure-activities.txt" 2>&1 || true
  fail "V2 app process did not remain stable after the fresh install"
  exit 1
fi
wait_marker "NIWAY_MIGRATION_GATE_ACCEPTANCE:PASS" "scenario-v2-first-run"
wait_marker "NIWAY_MIGRATION_FIXTURES_READY:PASS" "scenario-v2-fixture-generation" 240
assert_no_niway_finance_db v2
pass "V2 fresh-install gate has no pre-created personal finance database"
select_fixture "niway-acceptance-v2.json"
wait_marker "NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS" "scenario-saf-v2-first"
wait_marker "NIWAY_MIGRATION_INTERRUPTED_AFTER_DATABASE:PASS" "scenario-v2-interrupted-import" 300
pass "V2 import stopped after a real encrypted database restore, integrity check, and durable journal checkpoint"
adb shell am force-stop com.niway.app
sleep 2
adb shell monkey -p com.niway.app 1 >/dev/null
wait_marker "NIWAY_MIGRATION_RESTART_ACCEPTANCE:PASS" "scenario-process-restart-resume" 180
pass "Process restart recovered the persisted IMPORTING journal with one verified database"
select_fixture "niway-acceptance-v2.json"
wait_marker "NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS" "scenario-saf-v2-resume"
wait_marker "NIWAY_MIGRATION_V2_IMPORT_ACCEPTANCE:PASS" "scenario-v2-restored" 300
pass "V2 personal and business databases restored, individually verified, and promoted after resume"
adb shell "run-as com.niway.app sh -c 'test -d databases && ls -la databases'" | tee "$ARTIFACTS/v2-restored-database-inventory.txt"
adb shell "run-as com.niway.app sh -c 'test -d databases && for f in databases/*; do [ -f \"\$f\" ] && sha256sum \"\$f\"; done | sort'" | tee "$ARTIFACTS/v2-restored-database-checksums.txt"

capture_protected_app_inventory after
diff -u "$ARTIFACTS/protected-app-package-before.txt" "$ARTIFACTS/protected-app-package-after.txt"
diff -u "$ARTIFACTS/protected-app-sentinel-before.sha256" "$ARTIFACTS/protected-app-sentinel-after.sha256"
diff -u "$ARTIFACTS/protected-app-databases-before.txt" "$ARTIFACTS/protected-app-databases-after.txt"
diff -u "$ARTIFACTS/protected-app-database-names-before.txt" "$ARTIFACTS/protected-app-database-names-after.txt"
adb shell pm list packages | grep -E 'package:(com\\.myfin\\.app|com\\.niway\\.app)' | tee "$ARTIFACTS/installed-packages-after.txt"
pass "Protected application package path, sentinel bytes, and SQLite database inventory unchanged after V1 and V2 restores"
pass "ACCEPTANCE COMPLETE: SAF selection; durable multi-database journal; interrupted restore/restart/resume; no premature empty DB; V1 restore; V2 multi-DB restore; protected application preservation"
echo "candidate_apk_sha256=$(cut -d' ' -f1 niway-migration-apk-sha256.txt)" | tee -a "$REPORT"
echo "v1_apk_sha256=$(cut -d' ' -f1 "$ARTIFACTS/niway-v1-apk-sha256.txt")" | tee -a "$REPORT"
echo "all_six_scenarios=PASS" | tee -a "$REPORT"
