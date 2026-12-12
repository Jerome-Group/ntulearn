"""Bounded admission checks against an isolated copy of the checked-out driver."""

import json
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[4]


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def check_commands(checkout):
    def cli(*args, code=0):
        result = subprocess.run(["node", "src/cli.mjs", *args], cwd=checkout, capture_output=True)
        require(result.returncode == code, result.stdout + result.stderr)
        return json.loads(result.stdout)

    package = checkout / "package.json"
    original = package.read_bytes()
    owners = {"login", "discover", "sync", "verify", "renumber", "watchdog"}
    commands = cli("capabilities")["commands"]
    for effect in ("ownerOnly", "browser", "network"):
        actual = {c["script"] for c in commands if c["effects"][effect]}
        require(actual == owners, f"Incorrect {effect} classification: {actual ^ owners}")
    cli("check", "contracts")
    for control, script, route in [
        ("unindexed-npm-command", "extra", "node --version"),
        ("offline-runs-live", "status", "node src/cli.mjs sync"),
    ]:
        value = json.loads(original)
        value["scripts"][script] = route
        package.write_text(json.dumps(value))
        checks = cli("check", "contracts", code=1)["checks"]
        failed = [c["code"] for c in checks if c["status"] == "failed"]
        require(failed == ["COMMAND_SCRIPT_PARITY"], failed)
        print("CONTROL", control)
    package.write_bytes(original)


def check_schema(checkout):
    entry = checkout / "bin/ntulearn-agent"
    path = checkout / "repo-schema.json"
    admitted = json.loads(subprocess.check_output([entry, "schema"], cwd=checkout))
    require(admitted == json.loads(path.read_text()), "Driver returned a different schema")
    areas = admitted["subsystems"]
    validate = runpy.run_path(str(entry))["profile"]
    require(validate() == admitted, "Admission differs between CLI and module")

    def refuse(obj, key, value, reason):
        original = obj[key]
        obj[key] = value
        path.write_text(json.dumps(admitted))
        obj[key] = original
        try:
            validate()
        except ValueError as error:
            require(reason in str(error), str(error))
        else:
            raise RuntimeError(f"Admitted invalid {key} = {value}")

    refuse(admitted["capabilities"], "cli", "README.md", "Point capabilities")
    print("CONTROL decoy-cli")
    cases = 0
    for name, area in areas.items():
        other = next(item for key, item in areas.items() if key != name)
        formal = area["formal"]
        refuse(area, "behavior", ["true"], "Wrong feature or driver")
        refuse(area, "behavior", other["behavior"], "Wrong feature or driver")
        refuse(area, "journey", other["journey"], "Wrong feature or driver")
        refuse(formal, "command", ["true"], "registered formal suite")
        for key in ("bindings", "controls", "skill"):
            refuse(formal, key, other["formal"][key], "own skill")
        cases += 7
        if "charts" in formal:
            refuse(formal, "chart", "README.md", "important flows")
            cases += 1
            for flow in formal["charts"]:
                subset = {k: v for k, v in formal["charts"].items() if k != flow}
                refuse(formal, "charts", subset, "important flows")
                cases += 1
    print(f"Checked {cases} invalid subsystem variants across {len(areas)} owners.")
    print("CONTROL substituted-journey")
    print("CONTROL substituted-formal-suite")
    print("CONTROL substituted-skill-inputs")
    binding = checkout / areas["session-discovery"]["formal"]["bindings"]
    original = binding.read_text()
    path.write_text(json.dumps(admitted))
    for source in ("src/ntulearn/session.mjs", "src/ntulearn/collections.mjs"):
        binding.write_text("".join(line for line in original.splitlines(True) if not line.endswith(f"  {source}\n")))
        try:
            validate()
        except ValueError as error:
            require("Bind each session-discovery" in str(error) and source in str(error), str(error))
        else:
            raise RuntimeError(f"Custody coverage cannot replace a missing session binding for {source}")
    binding.write_text(original)
    print("CONTROL missing-owned-binding")
    del areas["custody"]["formal"]["charts"]["renumber"]
    path.write_text(json.dumps(admitted))
    result = subprocess.run([entry, "schema"], cwd=checkout, text=True, capture_output=True)
    require(result.returncode == 2 and "important flows for custody" in result.stderr, result.stderr)
    print("CONTROL missing-important-flow-chart")


with tempfile.TemporaryDirectory(prefix="ntulearn-schema-") as scratch:
    checkout = Path(scratch)
    files = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")
    for name in filter(None, files):
        if (ROOT / name).is_file():
            (checkout / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, checkout / name, follow_symlinks=False)
    check_commands(checkout)
    check_schema(checkout)
