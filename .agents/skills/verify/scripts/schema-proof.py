"""Exercise the normal checked-out schema command on two first-adoption fixtures."""

import json
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[4]
with tempfile.TemporaryDirectory(prefix="ntulearn-schema-") as scratch:
    checkout = Path(scratch)
    archive = subprocess.run(["git", "archive", "HEAD"], cwd=root, check=True, capture_output=True)
    subprocess.run(["tar", "-x", "-C", scratch], input=archive.stdout, check=True)
    command = [checkout / "bin/ntulearn-agent", "schema"]
    admitted = json.loads(subprocess.check_output(command, cwd=checkout))
    stateless = admitted["subsystems"]["local-health-status"]["formal"]
    assert stateless["controls"] and "charts" not in stateless
    del admitted["subsystems"]["custody"]["formal"]["charts"]["renumber"]
    (checkout / "repo-schema.json").write_text(json.dumps(admitted))
    refusal = subprocess.run(command, cwd=checkout, text=True, capture_output=True, check=False)
    assert refusal.returncode == 2 and "Missing chart for important flow: renumber" in refusal.stderr
    print("Chartless status suite admitted. Missing renumber chart refused for that flow.")
