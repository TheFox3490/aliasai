"""Real process-boundary checks; no models, microphone, or user catalog."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import psutil

ROOT = Path(__file__).resolve().parents[1]
CONTROLLER = ROOT / "ml/openvino/run_bounded.py"


class ExperimentBoundTests(unittest.TestCase):
    def test_child_exit_status_and_utf8_are_preserved(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "artifacts", prefix="openvino-bound-") as directory:
            base = Path(directory)
            script, log = base / "exit.py", base / "exit.log"
            script.write_text("print('Проверка UTF-8')\nraise SystemExit(7)\n", "utf-8")
            run = subprocess.run([sys.executable, str(CONTROLLER), "--log", str(log), "--seconds", "20", str(script)],
                                 cwd=ROOT, capture_output=True, timeout=30)
            self.assertEqual(run.returncode, 7, run.stderr)
            self.assertEqual(log.read_text("utf-8").strip(), "Проверка UTF-8")
            guard = json.loads(log.with_suffix(".guard.json").read_text("utf-8"))
            self.assertIsNone(guard["reason"])
            self.assertEqual(guard["childExitCode"], 7)

    def test_timeout_stops_descendants_and_preserves_unrelated_process(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "artifacts", prefix="openvino-bound-") as directory:
            base = Path(directory)
            script, log, pid_file = base / "tree.py", base / "tree.log", base / "child.pid"
            script.write_text("import pathlib, subprocess, sys, time\n"
                              "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\n"
                              "pathlib.Path(sys.argv[1]).write_text(str(child.pid))\n"
                              "time.sleep(30)\n", "utf-8")
            unrelated = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
            try:
                run = subprocess.run([sys.executable, str(CONTROLLER), "--log", str(log), "--seconds", "2",
                                      str(script), str(pid_file)], cwd=ROOT, capture_output=True, timeout=15)
                self.assertEqual(run.returncode, 2, run.stderr)
                self.assertTrue(pid_file.exists())
                self.assertFalse(psutil.pid_exists(int(pid_file.read_text())))
                self.assertIsNone(unrelated.poll())
                guard = json.loads(log.with_suffix(".guard.json").read_text("utf-8"))
                self.assertEqual(guard["reason"], "Experiment time bound exceeded")
            finally:
                unrelated.kill()
                unrelated.wait()


if __name__ == "__main__":
    unittest.main()
