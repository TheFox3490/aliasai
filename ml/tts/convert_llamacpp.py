"""Research conversion for the pinned CustomVoice checkpoint, NOT an app backend.

llama.cpp b12032 assumes that every Qwen TTS mmproj has a Base speaker encoder.
CustomVoice instead uses built-in speaker rows in the talker's codec embedding.
Export its actual predictor/decoder without advertising a nonexistent encoder.
This does not add built-in speaker selection to llama-tts itself.
"""

import argparse
import contextlib
import ctypes
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
REVISION = "dde879bc4f954b809892fd0d660515f42536394a"


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def peak_memory():
    if os.name != "nt":
        return None

    class Counters(ctypes.Structure):
        _fields_ = [("cb", ctypes.c_ulong), ("page_faults", ctypes.c_ulong)] + [
            (name, ctypes.c_size_t) for name in (
                "peak_working_set", "working_set", "peak_paged_pool", "paged_pool",
                "peak_nonpaged_pool", "nonpaged_pool", "pagefile", "peak_pagefile",
            )
        ]

    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    # The current-process pseudo-handle needs pointer-sized representation.
    handle = ctypes.c_void_p(-1)
    if not ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
        raise ctypes.WinError()
    return counters.peak_working_set


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--part", choices=("talker", "mmproj"), required=True)
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--outtype", choices=("f32", "f16", "q8_0"))
    parser.add_argument("--float32-text-projection", action="store_true")
    args = parser.parse_args()
    if args.float32_text_projection and args.part != "talker":
        parser.error("--float32-text-projection applies only to the talker")
    source = ROOT / ".runtime/llama-source-b12032"
    model = ROOT / ".models/qwen3-tts-0.6b-customvoice"
    output = args.output_dir.resolve() if args.output_dir else ROOT / ".models/qwen3-tts-0.6b-customvoice-llamacpp"
    if not output.is_relative_to(ROOT):
        raise ValueError("Conversion output must stay inside the project")
    outtype = args.outtype or ("q8_0" if args.part == "talker" else "f16")
    actual_revision = subprocess.check_output(
        ["git", "-C", str(source), "rev-parse", "HEAD"], text=True
    ).strip()
    if actual_revision != REVISION:
        raise RuntimeError(f"Unexpected converter revision: {actual_revision}")
    if subprocess.check_output(["git", "-C", str(source), "diff", "HEAD", "--name-only"], text=True).strip():
        raise RuntimeError("Converter source has local modifications")
    config = json.loads((model / "config.json").read_text(encoding="utf-8"))
    if config["tts_model_type"] != "custom_voice" or config["tts_model_size"] != "0b6":
        raise RuntimeError("This experiment is pinned to 0.6B CustomVoice")
    # Verify all original files against the already established baseline lock.
    lock = json.loads((ROOT / "ml/tts/model-lock.json").read_text(encoding="utf-8"))
    for relative_path, item in lock["files"].items():
        path = model / relative_path
        if path.stat().st_size != item["bytes"] or sha256(path) != item["sha256"]:
            raise RuntimeError(f"Original checkpoint hash mismatch: {path.name}")
    output.mkdir(parents=True, exist_ok=True)
    name = ("talker-" + outtype.upper() + ("-fp32-fold" if args.float32_text_projection else "") + ".gguf") if args.part == "talker" else "mmproj-customvoice-" + outtype.upper() + ".gguf"
    destination = output / name
    if destination.exists():
        raise FileExistsError(destination)
    report_path = output / f"{args.part}-conversion.json"
    log_path = output / f"{args.part}-adapter.log"
    if report_path.exists() or log_path.exists():
        raise FileExistsError("Previous experiment results already exist")
    sys.path[:0] = [str(source), str(source / "gguf-py"), str(ROOT / ".runtime/llama-conversion-deps")]
    started = time.perf_counter()
    report = {
        "sourceRevision": REVISION,
        "scriptSha256": sha256(Path(__file__)),
        "modelLockSha256": sha256(ROOT / "ml/tts/model-lock.json"),
        "part": args.part,
        "float32TextProjection": args.float32_text_projection,
        "customVoiceAdapter": args.part == "mmproj",
        "packages": {name: importlib.metadata.version(name) for name in ("torch", "numpy", "transformers", "sentencepiece")},
    }
    result = 1
    with log_path.open("x", encoding="utf-8") as log, contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
        from conversion.qwen3tts import Qwen3TTSSpeakerEncoderModel, Qwen3TTSTalkerModel
        if args.float32_text_projection:
            original_modify = Qwen3TTSTalkerModel.modify_tensors

            def modify_fp32(self, data_torch, name, bid):
                if name in self._TEXT_PROJ_KEYS:
                    data_torch = data_torch.float()
                yield from original_modify(self, data_torch, name, bid)

            Qwen3TTSTalkerModel.modify_tensors = modify_fp32

        original_get_config = Qwen3TTSSpeakerEncoderModel.get_audio_config
        original_set_parameters = Qwen3TTSSpeakerEncoderModel.set_gguf_parameters

        def get_config(self):
            # MmprojModel requires component block-count metadata during init.
            # Use the actual code predictor config when there is no input encoder.
            return original_get_config(self) or self.global_config["talker_config"]["code_predictor_config"]

        def set_parameters(self):
            if self.global_config.get("speaker_encoder_config"):
                return original_set_parameters(self)
            writer = self.gguf_writer
            writer.add_file_type(self.ftype)
            writer.add_clip_has_audio_encoder(False)
            writer.add_clip_has_gen_audio_encoder(True)
            from conversion.base import gguf
            writer.add_clip_gen_audio_projector_type(gguf.VisionProjectorType.QWEN3TTS_GEN)
            cfg = self.global_config["talker_config"]["code_predictor_config"]
            writer.add_gen_audio_projection_dim(self.n_embd_text)
            writer.add_gen_audio_embedding_length(cfg["hidden_size"])
            writer.add_gen_audio_feed_forward_length(cfg["intermediate_size"])
            writer.add_gen_audio_block_count(cfg["num_hidden_layers"])
            writer.add_gen_audio_head_count(cfg["num_attention_heads"])
            writer.add_gen_audio_head_count_kv(cfg["num_key_value_heads"])
            writer.add_gen_audio_attention_layernorm_eps(cfg["rms_norm_eps"])

        Qwen3TTSSpeakerEncoderModel.get_audio_config = get_config
        Qwen3TTSSpeakerEncoderModel.set_gguf_parameters = set_parameters
        sys.argv = [str(source / "convert_hf_to_gguf.py"), str(model), "--outfile", str(destination), "--outtype", outtype]
        if args.part == "mmproj":
            sys.argv.append("--mmproj")
        report["argv"] = sys.argv
        try:
            runpy.run_path(sys.argv[0], run_name="__main__")
            result = 0
        except SystemExit as error:
            result = int(error.code or 0)
        except Exception as error:
            import traceback
            traceback.print_exc()
            report["error"] = repr(error)
    report.update(exitCode=result, elapsedSeconds=time.perf_counter() - started, peakWorkingSetBytes=peak_memory())
    if result == 0:
        report["output"] = {"path": str(destination.relative_to(ROOT)), "bytes": destination.stat().st_size, "sha256": sha256(destination)}
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return result


if __name__ == "__main__":
    sys.exit(main())
