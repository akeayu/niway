#!/usr/bin/env python3
"""Build acceptance results only from device/runtime evidence and measured inventories."""
import argparse, json, pathlib, re, sys, tempfile

SCENARIOS = [
    ("scenario_1_v1_saf_restore", ["NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS", "NIWAY_MIGRATION_V1_IMPORT_ACCEPTANCE:PASS"]),
    ("scenario_2_v2_saf_selection", ["NIWAY_MIGRATION_GATE_ACCEPTANCE:PASS", "NIWAY_MIGRATION_FIXTURES_READY:PASS"]),
    ("scenario_3_v2_multidatabase_restore", ["NIWAY_MIGRATION_DATABASE_KEYS_DISTINCT:PASS", "NIWAY_MIGRATION_V2_IMPORT_ACCEPTANCE:PASS", "NIWAY_MIGRATION_PROMOTED_IDEMPOTENCE_ACCEPTANCE:PASS"]),
    ("scenario_4_interrupted_import", ["NIWAY_MIGRATION_INTERRUPTED_AFTER_DATABASE:PASS"]),
    ("scenario_5_restart_resume", ["NIWAY_MIGRATION_RESTART_ACCEPTANCE:PASS", "NIWAY_MIGRATION_OWNER_REUNLOCK_ACCEPTANCE:PASS"]),
]

def read(path):
    return path.read_text(errors="replace") if path.is_file() else ""

def valid_inventory(p, phase):
    names = p / f"protected-app-database-names-{phase}.txt"
    hashes = p / f"protected-app-databases-{phase}.txt"
    sentinel = p / f"protected-app-sentinel-{phase}.sha256"
    package = p / f"protected-app-package-{phase}.txt"
    return (all(x.is_file() and x.stat().st_size for x in (names, hashes, sentinel, package))
            and re.search(r"\b[0-9a-fA-F]{64}\b", read(sentinel)) is not None
            and "com.myfin.app" in read(package)
            and any(line.strip() for line in read(names).splitlines())
            and any(re.search(r"\b[0-9a-fA-F]{64}\b", line) for line in read(hashes).splitlines()))

def build(p):
    p.mkdir(parents=True, exist_ok=True)
    v1_log = read(p / "logcat-v1-full.txt")
    v2_log = read(p / "logcat-v2-full.txt")
    owner_log = read(p / "owner-unlock-acceptance.log")
    results=[]
    for scenario, markers in SCENARIOS:
        evidence_log = v1_log if scenario == "scenario_1_v1_saf_restore" else v2_log
        missing=[m for m in markers if m not in evidence_log]
        if scenario == "scenario_1_v1_saf_restore":
            if "VERIFY_DATABASE_KEY_CIPHER_INTEGRITY_COMPLETE" not in read(p / "sqlcipher-v1.log"):
                missing.append("SQLCipher integrity verification completion")
            if "NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS" not in owner_log:
                missing.append("native owner-unlock acceptance evidence")
        if scenario == "scenario_2_v2_saf_selection":
            gate = read(p / "v2-fresh-install-database-check.txt")
            if "PERSONAL_DATABASE_ABSENT=PASS" not in gate:
                missing.append("fresh-install database absence evidence")
        if scenario == "scenario_3_v2_multidatabase_restore":
            inv = read(p / "v2-restored-database-inventory.txt")
            hashes = read(p / "v2-restored-database-checksums.txt")
            inventory_names = set(re.findall(r"([A-Za-z0-9_.-]+SQLite\.db)\s*$", inv, re.M))
            checksum_rows = re.findall(r"\b([0-9a-fA-F]{64})\s+(.+?)\s*$", hashes, re.M)
            checksum_names = {pathlib.Path(name).name for _, name in checksum_rows}
            if len(inventory_names) < 2:
                missing.append("two distinct restored database inventory entries")
            if len(checksum_rows) < 2 or len({digest.lower() for digest, _ in checksum_rows}) < 2:
                missing.append("two distinct restored database SHA-256 records")
            if len(inventory_names) < 2 or not inventory_names.issubset(checksum_names):
                missing.append("a matching SHA-256 record for each restored database inventory entry")
            integrity_count = len(re.findall(r"VERIFY_DATABASE_KEY_CIPHER_INTEGRITY_COMPLETE", v2_log))
            if integrity_count < 2:
                missing.append("two successful SQLCipher integrity-verification completions")
            if "VERIFY_DATABASE_KEY_ERROR" in v2_log:
                missing.append("SQLCipher verification error-free V2 log")
        results.append({"id":scenario,"status":"PASS" if not missing else "NOT_PROVEN",
                         "evidence":{"required_markers":markers,"missing":missing}})
    before=valid_inventory(p,"before")
    after=valid_inventory(p,"after")
    unchanged=False
    if before and after:
        pairs=[("protected-app-package-before.txt","protected-app-package-after.txt"),
               ("protected-app-sentinel-before.sha256","protected-app-sentinel-after.sha256"),
               ("protected-app-databases-before.txt","protected-app-databases-after.txt"),
               ("protected-app-database-names-before.txt","protected-app-database-names-after.txt")]
        unchanged=all(read(p/a)==read(p/b) for a,b in pairs)
    results.append({"id":"scenario_6_protected_app_preservation","status":"PASS" if before and after and unchanged else "NOT_PROVEN",
                    "evidence":{"before_inventory_valid":before,"after_inventory_valid":after,"inventories_identical":unchanged}})
    payload={"report_type":"NIWAY_ANDROID_DEVICE_ACCEPTANCE","scenario_count":6,"scenarios":results,
             "acceptance":"PASS" if all(x["status"]=="PASS" for x in results) else "BLOCKED"}
    (p/"six-scenario-report.json").write_text(json.dumps(payload,indent=2)+"\n")
    return payload

def validate(p):
    payload=build(p)
    failures=[]
    log=read(p/"logcat-full.txt")
    v1_log=read(p/"logcat-v1-full.txt")
    v2_log=read(p/"logcat-v2-full.txt")
    if not v1_log or "NIWAY_MIGRATION" not in v1_log:
        failures.append("missing V1-phase real device migration logcat")
    if not v2_log or "NIWAY_MIGRATION" not in v2_log:
        failures.append("missing V2-phase real device migration logcat")
    if "VERIFY_DATABASE_KEY_ERROR" in log or "VERIFY_DATABASE_KEY_ERROR" in read(p / "sqlcipher-v1.log"):
        failures.append("SQLCipher verification recorded an error")
    if re.search(r"ANR in com\.niway\.app|Application Not Responding", log, re.I):
        failures.append("Android reported an NIWAY application ANR")
    if re.search(r'V Capacitor:.*"(?:passphrase|secret|oldSecret|newSecret)"\s*:', log, re.I):
        failures.append("Capacitor bridge logs contain a sensitive credential/key payload")
    if not (p/"owner-unlock-acceptance.log").is_file() or "NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS" not in read(p/"owner-unlock-acceptance.log"):
        failures.append("owner unlock was not proven before SQLCipher verification")
    for x in payload["scenarios"]:
        if x["status"]!="PASS": failures.append(x["id"]+": "+", ".join(x["evidence"].get("missing",[])))
    if failures:
        print("EVIDENCE_GATE=FAIL")
        print("\n".join("- "+x for x in failures))
        return 1
    print("EVIDENCE_GATE=PASS: six device-evidenced scenarios and unchanged protected-app inventories")
    return 0

def self_test():
    with tempfile.TemporaryDirectory() as td:
        p=pathlib.Path(td)
        (p/"acceptance-report.txt").write_text("PASS: all six scenarios passed\n")
        v1_markers = SCENARIOS[0][1]
        v2_markers = [marker for _, markers in SCENARIOS[1:] for marker in markers]
        (p/"logcat-v1-full.txt").write_text("\n".join(v1_markers)+"\nVERIFY_DATABASE_KEY_CIPHER_INTEGRITY_COMPLETE\n")
        (p/"logcat-v2-full.txt").write_text("\n".join(v2_markers)+"\n"+"VERIFY_DATABASE_KEY_CIPHER_INTEGRITY_COMPLETE\n"*2)
        (p/"logcat-full.txt").write_text(read(p/"logcat-v1-full.txt")+read(p/"logcat-v2-full.txt"))
        (p/"sqlcipher-v1.log").write_text("VERIFY_DATABASE_KEY_CIPHER_INTEGRITY_COMPLETE\n")
        (p/"owner-unlock-acceptance.log").write_text("NIWAY_OWNER_UNLOCK_ACCEPTANCE_PASS\n")
        (p/"v2-fresh-install-database-check.txt").write_text("PERSONAL_DATABASE_ABSENT=PASS\n")
        (p/"v2-restored-database-inventory.txt").write_text("-rw------- 1 u0_a142 u0_a142 4096 personalSQLite.db\n-rw------- 1 u0_a142 u0_a142 4096 businessSQLite.db\n")
        (p/"v2-restored-database-checksums.txt").write_text("a"*64+"  personalSQLite.db\n"+"b"*64+"  businessSQLite.db\n")
        for phase in ("before","after"):
            (p/f"protected-app-package-{phase}.txt").write_text("package:/data/app/com.myfin.app/base.apk\n")
            (p/f"protected-app-sentinel-{phase}.sha256").write_text("c"*64+"  sentinel.json\n")
            (p/f"protected-app-databases-{phase}.txt").write_text("d"*64+"  fixture.sqlite\n")
            (p/f"protected-app-database-names-{phase}.txt").write_text("fixture.sqlite\n")
        payload=build(p)
        assert all(x["status"]=="PASS" for x in payload["scenarios"]), payload
        # A combined log cannot let V1 markers prove V2 scenarios.
        (p/"logcat-v2-full.txt").write_text("NO_V2_MARKERS\n")
        payload=build(p)
        assert all(x["status"]!="PASS" for x in payload["scenarios"][1:5]), payload
        # Absent runtime markers must block acceptance regardless of prose reports.
        (p/"logcat-v1-full.txt").write_text("NO_DEVICE_MARKERS\n")
        (p/"logcat-v2-full.txt").write_text("NO_DEVICE_MARKERS\n")
        (p/"logcat-full.txt").write_text("NO_DEVICE_MARKERS\n")
        payload=build(p)
        assert all(x["status"]!="PASS" for x in payload["scenarios"][:5]), payload
        assert re.search(r"ANR in com\.niway\.app|Application Not Responding","ANR in com.niway.app",re.I)
        assert re.search(r'V Capacitor:.*"(?:passphrase|secret)"\s*:', 'V Capacitor: callback {"secret":"redacted"}', re.I)
    print("NIWAY_ACCEPTANCE_REPORT_SELF_TEST=PASS")
    return 0

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--self-test",action="store_true")
    parser.add_argument("--validate",action="store_true")
    parser.add_argument("--artifacts",default="acceptance-artifacts")
    args=parser.parse_args()
    if args.self_test: sys.exit(self_test())
    p=pathlib.Path(args.artifacts)
    if args.validate: sys.exit(validate(p))
    build(p)
