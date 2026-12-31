"""Advance the single image in the private deployment manifest, never a stale build."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.error
import urllib.request

PACKAGE = "ghcr.io/sgorman71/weather-dashboard"
API = "https://api.github.com/repos/sgorman71/weather-dashboard-environment/contents/compose.yaml"
SHA = r"[a-f0-9]{40}"
DIGEST = r"sha256:[a-f0-9]{64}"
IMAGE = re.compile(r"(?m)^    image: " + re.escape(PACKAGE) + "@(" + DIGEST + r")$")
MARK = re.compile(r"(?m)^# Last promoted commit: (" + SHA + r")$")


def updated(text, revision, digest, positions):
    if not re.fullmatch(SHA, revision) or not re.fullmatch(DIGEST, digest):
        raise ValueError("Invalid candidate identity")
    if len(MARK.findall(text)) != 1 or len(IMAGE.findall(text)) != 1:
        raise ValueError("Unexpected manifest format")
    previous = MARK.search(text)[1]
    if revision not in positions or previous not in positions:
        raise ValueError("Unrecognized source history")
    if positions[revision] <= positions[previous]:
        return None
    text = MARK.sub("# Last promoted commit: " + revision, text)
    return IMAGE.sub("    image: " + PACKAGE + "@" + digest, text)


def validate(text):
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp, "compose.yaml")
        path.write_text(text)
        result = subprocess.run(
            ["docker", "compose", "-f", str(path), "config", "--quiet"],
            cwd=temp, env={"PATH": os.environ["PATH"], "HOME": temp},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        if result.returncode:
            raise ValueError("Private Compose validation failed")


def request(branch, data=None):
    req = urllib.request.Request(
        API + ("?ref=" + branch if data is None else ""),
        method="GET" if data is None else "PUT",
        data=None if data is None else json.dumps(data).encode(),
        headers={"Content-Type": "application/json"},
    )
    req.add_unredirected_header("Authorization", "Bearer " + os.environ["DEPLOYMENT_TOKEN"])
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)


def promote(branch, revision, digest, positions):
    if branch not in ("pilot", "main"):
        raise ValueError("Unexpected deployment branch")
    for attempt in range(2):
        current = request(branch)
        text = base64.b64decode(current["content"]).decode()
        result = updated(text, revision, digest, positions)
        if result is None:
            print("Already promoted or superseded")
            return
        validate(result)
        try:
            reply = request(branch, {
                "branch": branch,
                "message": "deploy: weather-dashboard " + revision,
                "sha": current["sha"],
                "content": base64.b64encode(result.encode()).decode(),
            })
        except urllib.error.HTTPError as error:
            if error.code != 409 or attempt:
                raise
        else:
            print("Environment commit", reply["commit"]["sha"])
            return


if __name__ == "__main__":
    history = subprocess.check_output(
        ["git", "rev-list", "--first-parent", "--reverse", "origin/main"], text=True
    ).splitlines()
    promote(os.environ["TARGET_BRANCH"], os.environ["REVISION"], os.environ["DIGEST"],
            {rev: i for i, rev in enumerate(history)})
