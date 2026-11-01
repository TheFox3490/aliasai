"""Export Google's audio tower with the official pinned Optimum Gemma4 adapter."""
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
import time
import sys

from experiment_common import ROOT, MODEL, AUDIO, waveform
import numpy as np
import torch
import openvino as ov
from safetensors.torch import load_file
from transformers import AutoConfig
from transformers.models.gemma4.modeling_gemma4 import Gemma4AudioModel, Gemma4MultimodalEmbedder
from transformers.models.gemma4.feature_extraction_gemma4 import Gemma4AudioFeatureExtractor
from optimum.exporters.openvino.model_configs import Gemma4OpenVINOConfig, Gemma4ConfigBehavior
from optimum.exporters.openvino.convert import export
from optimum.intel.openvino.configuration import OVConfig


def main():
    torch.set_num_threads(8)
    torch.set_num_interop_threads(1)
    started = time.perf_counter()
    structure_only = "--structure-only" in sys.argv
    lock = {"sha256": "untrained-structure-test"}
    if not structure_only:
        lock = json.loads(Path(__file__).with_name("audio-source-lock.json").read_text("utf-8"))
        with (AUDIO / "audio.safetensors").open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != lock["sha256"]:
                raise ValueError("Changed audio weights")
    config = AutoConfig.from_pretrained(AUDIO, local_files_only=True, trust_remote_code=False)
    config.audio_config._attn_implementation = "eager"
    tower = Gemma4AudioModel(config.audio_config).eval()
    embed = Gemma4MultimodalEmbedder(config.audio_config, config.text_config).eval()
    if not structure_only:
        tensors = load_file(AUDIO / "audio.safetensors")
        tower.load_state_dict({k.removeprefix("model.audio_tower."): v for k, v in tensors.items() if k.startswith("model.audio_tower.")}, strict=True, assign=True)
        embed.load_state_dict({k.removeprefix("model.embed_audio."): v for k, v in tensors.items() if k.startswith("model.embed_audio.")}, strict=True, assign=True)
        del tensors
    # Only these two modules are instantiated; no 8B language model allocation/export.
    tower.float()
    embed.float()
    adapter = Gemma4OpenVINOConfig(config, task="image-text-to-text", behavior=Gemma4ConfigBehavior.AUDIO_EMBEDDINGS)
    container = SimpleNamespace(model=SimpleNamespace(audio_tower=tower, embed_audio=embed), config=config)
    module = adapter.get_model_for_behavior(container, Gemma4ConfigBehavior.AUDIO_EMBEDDINGS).eval()
    destination = ROOT / "artifacts/ov-audio-structure" if structure_only else MODEL
    destination.mkdir(parents=True, exist_ok=True)
    output = destination / "openvino_audio_embeddings_model.xml"
    print("Exporting the official audio adapter; structure-only=" + str(structure_only), flush=True)
    export(module, adapter, output, stateful=False, ov_config=OVConfig(dtype="fp32"), library_name="transformers")
    compiled = ov.Core().compile_model(output, "CPU", {"INFERENCE_PRECISION_HINT": "f32", "INFERENCE_NUM_THREADS": 8, "NUM_STREAMS": 1})
    fixture = json.loads(Path((ROOT / "artifacts/openvino-fixture-path.txt").read_text("utf-8")).read_text("utf-8"))
    settings = json.loads((AUDIO / "processor_config.json").read_text("utf-8"))["feature_extractor"]
    extractor = Gemma4AudioFeatureExtractor(**settings)
    checks = []
    for index in (15, 17):  # 9.35s API and 16.73s Git: validate different real input shapes.
        item = fixture["items"][index]
        features = extractor([waveform(item)], sampling_rate=16000, return_tensors="pt")
        inputs = {k: features[k] for k in ("input_features", "input_features_mask")}
        with torch.no_grad():
            expected, mask = module(**inputs)
        actual = compiled({k: v.numpy() for k, v in inputs.items()})
        actual_features = actual[compiled.output("last_hidden_state")]
        actual_mask = actual[compiled.output("attention_mask")]
        np.testing.assert_array_equal(actual_mask, mask.numpy())
        np.testing.assert_allclose(actual_features, expected.numpy(), atol=.03, rtol=.02)
        delta = actual_features - expected.numpy()
        check = {"sourceSha256": item["sha256"], "samples": len(waveform(item)), "inputShape": list(inputs["input_features"].shape),
                 "outputShape": list(actual_features.shape), "maxAbs": float(np.max(np.abs(delta))), "meanAbs": float(np.mean(np.abs(delta)))}
        checks.append(check)
        print(json.dumps(check), flush=True)
    manifest = {"sourceSha256": lock["sha256"], "optimumCommit": "0100bb36ea09fe8613008ee74cb796dc5e1c379d",
                "openvinoVersion": ov.__version__, "transformersVersion": "5.5.4",
                "exportPrecision": "FP32 untrained structure only" if structure_only else "FP32 from original BF16",
                "validation": checks, "files": {}}
    for file in (output, output.with_suffix(".bin")):
        with file.open("rb") as stream:
            manifest["files"][file.name] = {"bytes": file.stat().st_size, "sha256": hashlib.file_digest(stream, "sha256").hexdigest()}
    target_lock = destination / "structure-check.json" if structure_only else Path(__file__).with_name("audio-export-lock.json")
    target_lock.write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")
    print(json.dumps({"exportAndValidationSeconds": time.perf_counter() - started, "validated": True}), flush=True)


if __name__ == "__main__":
    main()
