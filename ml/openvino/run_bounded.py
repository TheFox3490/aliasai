"""Bound only our experiment child tree; preserve 2 GiB available RAM on this laptop."""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time

import psutil
from experiment_common import ROOT


def kill_owned_tree(owned):
    try:
        descendants = owned.children(recursive=True)
    except psutil.NoSuchProcess:
        descendants = []
    for process in [*reversed(descendants), owned]:
        try:
            process.kill()
        except psutil.NoSuchProcess:
            pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--log", required=True)
    parser.add_argument("--seconds", type=int, default=900)
    parser.add_argument("--executor", choices=["python", "node"], default="python")
    parser.add_argument("script")
    parser.add_argument("args", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    script = (ROOT / options.script).resolve()
    log = (ROOT / options.log).resolve()
    if not script.is_relative_to(ROOT) or not log.is_relative_to(ROOT) or options.seconds <= 0:
        raise ValueError("Use workspace paths and a positive time bound")
    command = [sys.executable, "-u"] if options.executor == "python" else [shutil.which("node")]
    if not command[0]:
        raise ValueError("Node executable is not available")
    report = {"command": [*command, str(script), *options.args], "timeLimitSeconds": options.seconds,
              "availableRamFloorBytes": 2 * 1024**3, "reason": None, "peakTreeRssBytes": 0,
              "minimumAvailableRamBytes": psutil.virtual_memory().available}
    started = time.monotonic()
    with log.open("w", encoding="utf-8") as output:
        child = subprocess.Popen(report["command"], cwd=ROOT, stdout=output, stderr=subprocess.STDOUT,
                                 env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"})
        owned = psutil.Process(child.pid)
        try:
            while child.poll() is None:
                available = psutil.virtual_memory().available
                report["minimumAvailableRamBytes"] = min(report["minimumAvailableRamBytes"], available)
                try:
                    rss = sum(p.memory_info().rss for p in [owned, *owned.children(recursive=True)] if p.is_running())
                    report["peakTreeRssBytes"] = max(report["peakTreeRssBytes"], rss)
                except psutil.NoSuchProcess:
                    pass
                if time.monotonic() - started > options.seconds:
                    report["reason"] = "Experiment time bound exceeded"
                if available < report["availableRamFloorBytes"]:
                    report["reason"] = "Experiment stopped to keep at least 2 GiB available RAM"
                if report["reason"]:
                    break
                time.sleep(.5)
        except BaseException:
            report["reason"] = "Experiment controller interrupted"
            raise
        finally:
            if child.poll() is None:
                kill_owned_tree(owned)
            child.wait()
            report.update({"childExitCode": child.returncode, "elapsedSeconds": time.monotonic() - started})
            log.with_suffix(".guard.json").write_text(json.dumps(report, indent=2) + "\n", "utf-8")
    if report["reason"]:
        print(report["reason"])
        return 2
    return child.returncode


if __name__ == "__main__":
    sys.exit(main())
