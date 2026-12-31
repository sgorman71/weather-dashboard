"""Enumerate new commits and designate only first-parent snapshots for promotion."""
import json
import re
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", *args], text=True).splitlines()


def candidates(before, after):
    for ref in (before, after):
        if not re.fullmatch(r"[0-9a-f]{40}", ref) or ref == "0" * 40:
            raise ValueError("Missing push boundary")
    if before not in git("rev-list", "--first-parent", after):
        raise ValueError("Branch history requires review")
    span = before + ".." + after
    mainline = set(git("rev-list", "--first-parent", span))
    commits = git("rev-list", "--reverse", "--topo-order", span)
    if not 1 <= len(commits) <= 256:
        raise ValueError("Push outside matrix limits")
    return [{"sha": sha, "promote": sha in mainline} for sha in commits]


if __name__ == "__main__":
    print("items=" + json.dumps(candidates(*sys.argv[1:])))
