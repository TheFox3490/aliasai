"""Source/manifest boundary checks without model downloads or PyTorch."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import wave
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ml"))
from worker_common import read_audio, verify_model


class WorkerBoundaries(unittest.TestCase):
    def test_audio_hash_and_pcm_constraints(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.wav"
            for channels, seconds in [(1, 1), (2, 1), (1, 21), (1, 0)]:
                with wave.open(str(path), "wb") as wav:
                    wav.setparams((channels, 2, 8000, 0, "NONE", "not compressed"))
                    wav.writeframes(b"\0\0" * 8000 * seconds * channels)
                request = {"audioPath": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "threads": 8}
                if channels == 1 and seconds == 1:
                    self.assertEqual(read_audio(request), path.read_bytes())
                    with self.assertRaisesRegex(ValueError, "checksum"):
                        read_audio({**request, "sha256": "0" * 64})
                    with self.assertRaisesRegex(ValueError, "thread"):
                        read_audio({**request, "threads": True})
                else:
                    with self.assertRaisesRegex(ValueError, "mono PCM16"):
                        read_audio(request)

    def test_manifest_rejects_corruption_and_unexpected_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            model = directory / "model.bin"
            model.write_bytes(b"original")
            lock = directory / "lock.json"
            manifest = {"repository": "expected", "files": {"model.bin": {"bytes": 8, "sha256": hashlib.sha256(b"original").hexdigest()}}}
            lock.write_text(json.dumps(manifest), "utf-8")
            self.assertEqual(verify_model(directory, lock, "expected", ["model.bin"]), manifest)
            model.write_bytes(b"modified")
            with self.assertRaisesRegex(ValueError, "checksum"):
                verify_model(directory, lock, "expected", ["model.bin"])
            with self.assertRaisesRegex(ValueError, "manifest"):
                verify_model(directory, lock, "other", ["model.bin"])


if __name__ == "__main__":
    unittest.main()
