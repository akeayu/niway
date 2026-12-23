#!/usr/bin/env bash
set -Eeuo pipefail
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
  # Keep the remote shell program quoted as one adb-shell argument. Without
  # this outer quoting, Android's /system/bin/sh sees "then" as a top-level token.
  adb shell "run-as com.myfin.app sh -c 'if [ -d databases ]; then for f in databases/*; do [ -f \"\$f\" ] && sha256sum \"\$f\"; done | sort; fi'" | tee "$ARTIFACTS/protected-app-databases-$1.txt"
  adb shell "run-as com.myfin.app sh -c 'if [ -d databases ]; then ls -1 databases | sort; fi'" | tee "$ARTIFACTS/protected-app-database-names-$1.txt"
}
trap 'status=$?; if [[ -s "$ARTIFACTS/protected-app-package-before.txt" ]]; then capture_protected_app_inventory after || true; fi; echo "workflow_exit_code=$status" >> "$REPORT"; adb logcat -d > "$ARTIFACTS/logcat-full.txt" 2>/dev/null || true; adb logcat -d -s MYFIN_OWNER_ACCEPTANCE:I '*:S' | grep -F 'NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS' > "$ARTIFACTS/owner-unlock-acceptance.log" || true; adb shell pm list packages | grep -E "package:(com\\.myfin\\.app|com\\.niway\\.app)" > "$ARTIFACTS/installed-packages-final.txt" || true; exit "$status"' EXIT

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

# Install a synthetic CI-only protected application debug build. Never uninstall, clear, or import
# production protected application data; all commands are scoped to this disposable GitHub emulator.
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

# Keep the synthetic MYFIN package and its data installed for the final
# byte-for-byte comparison, but stop its WebView/render process before NIWAY
# starts. Running both WebViews concurrently on the constrained emulator caused
# system-wide input-dispatch ANRs before DocumentsUI could enumerate Downloads.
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
  coords="$(dump_ui | python3 -c 'import sys,xml.etree.ElementTree as E,re
needle=sys.argv[1].lower()
try: root=E.fromstring(sys.stdin.read())
except Exception: sys.exit(1)
for n in root.iter("node"):
 text=n.attrib.get("text","").strip().lower()
 desc=n.attrib.get("content-desc","").strip().lower()
 if text == needle or desc == needle:
  m=re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",n.attrib.get("bounds",""))
  if m:
   x1,y1,x2,y2=map(int,m.groups()); print((x1+x2)//2,(y1+y2)//2); sys.exit(0)
sys.exit(1)' "$needle" 2>/dev/null || true)"
  if [ -z "$coords" ]; then return 1; fi
  adb shell input tap $coords
  sleep 2
  return 0
}
long_press_fixture(){
  local filename="$1" coords=""
  coords="$(dump_ui | python3 -c 'import sys,xml.etree.ElementTree as E,re
name=sys.argv[1]
try: root=E.fromstring(sys.stdin.read())
except Exception: sys.exit(1)
def visit(node, ancestors):
 if node.attrib.get("text","")==name:
  chain=ancestors+[node]
  for item in reversed(chain):
   if item.attrib.get("resource-id","")=="com.android.documentsui:id/item_root":
    m=re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",item.attrib.get("bounds",""))
    if m:
     x1,y1,x2,y2=map(int,m.groups()); print((x1+x2)//2,(y1+y2)//2); return True
  b=node.attrib.get("bounds","")
  m=re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]",b)
  if m:
   x1,y1,x2,y2=map(int,m.groups()); print((x1+x2)//2,(y1+y2)//2); return True
 for child in node:
  if visit(child,ancestors+[node]): return True
 return False
if not visit(root,[]): sys.exit(1)' "$filename" 2>/dev/null || true)"
  if [ -z "$coords" ]; then return 1; fi
  # A long press enters DocumentsUI's explicit selection mode. A normal tap
  # on the grid card opens the JSON preview (ACTION_VIEW), not the SAF result.
  read -r x y <<< "$coords"
  adb shell input swipe "$x" "$y" "$x" "$y" 1100
  sleep 2
  return 0
}
wait_for_text(){
  local needle="$1" timeout="${2:-20}" snapshot=""
  for attempt in $(seq 1 "$timeout"); do
    snapshot="$(dump_ui)"
    if grep -Fq "$needle" <<< "$snapshot"; then return 0; fi
    sleep 1
  done
  return 1
}
wait_for_documentsui(){
  # DocumentsUI may launch after the app's fixture-ready marker on a fresh install.
  local timeout="${1:-30}"
  for attempt in $(seq 1 "$timeout"); do
    if adb shell dumpsys activity activities | grep -Fq "com.android.documentsui/.picker.PickActivity" &&
       wait_for_text "Show roots" 2; then
      return 0
    fi
    sleep 1
  done
  return 1
}
select_fixture(){
  local filename="$1" attempt ui=""
  # Wait for the actual OPEN_DOCUMENT activity before interacting. The second
  # fresh install can launch DocumentsUI later than the fixture-ready marker.
  if ! wait_for_documentsui 30; then
    dump_ui > "$ARTIFACTS/saf-picker-documentsui-not-ready.xml"
    adb shell dumpsys activity activities > "$ARTIFACTS/saf-picker-documentsui-not-ready-activity.txt" 2>&1 || true
    fail "DocumentsUI did not become ready for $filename"
    return 1
  fi

  ui="$(dump_ui)"
  if ! grep -Fq "$filename" <<< "$ui"; then
    for attempt in $(seq 1 3); do
      ui="$(dump_ui)"
      if grep -Fq "$filename" <<< "$ui"; then break; fi

      # From Recent, open the roots drawer, then wait for the Downloads root.
      if ! grep -Fq "Files in Downloads" <<< "$ui" &&
         ! grep -Fq "NIWAY-Acceptance" <<< "$ui" &&
         ! grep -Fq "Downloads" <<< "$ui"; then
        tap_text_once "Show roots" || tap_text_once "Hide roots" || adb shell input tap 73 191
        wait_for_text "Downloads" 10 || true
        dump_ui > "$ARTIFACTS/saf-picker-roots-$attempt.xml"
        ui="$(dump_ui)"
      fi

      # If we are in the roots drawer, select Downloads. If already in the
      # Downloads directory, its header is "Files in Downloads".
      if ! grep -Fq "Files in Downloads" <<< "$ui" &&
         ! grep -Fq "NIWAY-Acceptance" <<< "$ui"; then
        tap_text_once "Downloads" || true
        wait_for_text "Files in Downloads" 15 || wait_for_text "NIWAY-Acceptance" 15 || true
        dump_ui > "$ARTIFACTS/saf-picker-downloads-$attempt.xml"
        ui="$(dump_ui)"
      fi

      # Open the acceptance folder only after the Downloads root is visible.
      if ! grep -Fq "Files in NIWAY-Acceptance" <<< "$ui" &&
         grep -Fq "NIWAY-Acceptance" <<< "$ui" &&
         ! grep -Fq "$filename" <<< "$ui"; then
        tap_text_once "NIWAY-Acceptance" || true
        wait_for_text "$filename" 30 || true
        dump_ui > "$ARTIFACTS/saf-picker-folder-$attempt.xml"
        ui="$(dump_ui)"
      fi

      if grep -Fq "$filename" <<< "$ui"; then break; fi
    done
  fi

  if ! dump_ui | grep -Fq "$filename"; then
    dump_ui > "$ARTIFACTS/saf-picker-navigation-failed.xml"
    adb shell dumpsys activity activities > "$ARTIFACTS/saf-picker-navigation-failed-activity.txt" 2>&1 || true
    fail "Fixture $filename was not visible in DocumentsUI after bounded navigation"
    return 1
  fi

  if ! long_press_fixture "$filename"; then
    dump_ui > "$ARTIFACTS/saf-picker-row-not-found.xml"
    fail "Could not locate the DocumentsUI row for $filename"
    return 1
  fi
  dump_ui > "$ARTIFACTS/saf-picker-selection-mode.xml"

  # Depending on DocumentsUI version, the confirmation control is labelled
  # Open or Select. Tap it once only after long-press has entered selection
  # mode; then require the app's native ACTION_OPEN_DOCUMENT result marker.
  if ! tap_text_once "Open"; then
    tap_text_once "Select" || true
  fi
  for attempt in $(seq 1 20); do
    if adb logcat -d -s NIWAY_MIGRATION_ACCEPTANCE:I '*:S' | grep -q "NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS"; then
      scenario_log "scenario-saf-selection"
      return 0
    fi
    sleep 1
  done

  adb shell input keyevent 66
  sleep 2
  if adb logcat -d -s NIWAY_MIGRATION_ACCEPTANCE:I '*:S' | grep -q "NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS"; then
    scenario_log "scenario-saf-selection"
    return 0
  fi
  dump_ui > "$ARTIFACTS/saf-picker-final-ui.xml"
  adb shell dumpsys activity activities > "$ARTIFACTS/saf-picker-final-activity.txt" 2>&1 || true
  adb logcat -d -s ActivityTaskManager:I DocumentsUI:D '*:S' > "$ARTIFACTS/saf-picker-final-log.txt" 2>&1 || true
  fail "Long-press selection did not return $filename through ACTION_OPEN_DOCUMENT"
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

# Scenario 1/4/5: real V1 SAF selection and encrypted restore through the app's
# production button, native ACTION_OPEN_DOCUMENT callback, and migration service.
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
adb shell "run-as com.niway.app sh -c 'test -d databases && ls -la databases'" | tee "$ARTIFACTS/v1-restored-database-inventory.txt"
adb shell "run-as com.niway.app sh -c 'test -d databases && for f in databases/*; do [ -f \"\$f\" ] && sha256sum \"\$f\"; done | sort'" | tee "$ARTIFACTS/v1-restored-database-checksums.txt"

# Scenario 2/3/5: fresh NIWAY debug install for V2. The app intentionally stops
# after its first real database has been imported, verified, and journaled.
adb shell am force-stop com.niway.app
adb uninstall com.niway.app
adb install "$V2_APK"
adb logcat -c
adb shell monkey -p com.niway.app 1 >/dev/null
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

# Scenario 6: prove the separate protected application debug installation and deterministic
# database/data baseline remain byte-for-byte unchanged after both restore paths.
capture_protected_app_inventory after
diff -u "$ARTIFACTS/protected-app-package-before.txt" "$ARTIFACTS/protected-app-package-after.txt"
diff -u "$ARTIFACTS/protected-app-sentinel-before.sha256" "$ARTIFACTS/protected-app-sentinel-after.sha256"
diff -u "$ARTIFACTS/protected-app-databases-before.txt" "$ARTIFACTS/protected-app-databases-after.txt"
diff -u "$ARTIFACTS/protected-app-database-names-before.txt" "$ARTIFACTS/protected-app-database-names-after.txt"
adb shell pm list packages | grep -E 'package:(com\\.myfin\\.app|com\\.niway\\.app)' | tee "$ARTIFACTS/installed-packages-after.txt"
pass "protected application package path, sentinel bytes, and SQLite database inventory unchanged after V1 and V2 restores"

pass "ACCEPTANCE COMPLETE: SAF selection; durable multi-database journal; interrupted restore/restart/resume; no premature empty DB; V1 restore; V2 multi-DB restore; protected application preservation"
echo "candidate_apk_sha256=$(cut -d' ' -f1 niway-migration-apk-sha256.txt)" | tee -a "$REPORT"
echo "v1_apk_sha256=$(cut -d' ' -f1 "$ARTIFACTS/niway-v1-apk-sha256.txt")" | tee -a "$REPORT"
echo "all_six_scenarios=PASS" | tee -a "$REPORT"
