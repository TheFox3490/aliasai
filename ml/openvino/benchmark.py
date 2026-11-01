"""Audio-only replay on copied WAVs. Results stay outside the production SQLite."""
import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path
import time

PROCESS_START = time.perf_counter()
from experiment_common import ROOT, MODEL, PROMPT, waveform, memory_mb
import numpy as np
import openvino as ov


def verify_assets():
    manifests = [Path(__file__).with_name("model-lock.json"), Path(__file__).with_name("audio-export-lock.json")]
    for file in manifests:
        manifest = json.loads(file.read_text("utf-8"))
        for name, expected in manifest["files"].items():
            asset = MODEL / name
            if Path(name).name != name or asset.is_symlink() or asset.stat().st_size != expected["bytes"]:
                raise ValueError("Invalid asset " + name)
            with asset.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != expected["sha256"]:
                    raise ValueError("Asset SHA mismatch " + name)
    return {p.name: hashlib.sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
            for p in [*manifests, Path(__file__).with_name("uv.lock")]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--device", choices=["CPU", "GPU"], required=True)
    parser.add_argument("--indices", default="15,3,9,17")
    parser.add_argument("--repeat", type=int, choices=[1, 2, 3], default=1)
    args = parser.parse_args()
    fixture_file = Path((ROOT / "artifacts/openvino-fixture-path.txt").read_text("utf-8"))
    fixture = json.loads(fixture_file.read_text("utf-8"))
    indices = list(range(len(fixture["items"]))) if args.indices == "all" else [int(s) for s in args.indices.split(",")]
    if not indices or len(set(indices)) != len(indices) or any(i < 0 or i >= len(fixture["items"]) for i in indices):
        raise ValueError("Invalid source selection")
    import torch
    from transformers import AutoProcessor
    from optimum.intel.openvino import OVModelForVisualCausalLM
    torch.set_num_threads(8)
    torch.set_num_interop_threads(1)
    locks = verify_assets()
    core = ov.Core()
    if args.device not in core.available_devices:
        raise ValueError("Requested device is not available")
    cache = ROOT / (".runtime/openvino-cache-" + args.device.lower())
    cache.mkdir(parents=True, exist_ok=True)
    properties = {"PERFORMANCE_HINT": "LATENCY", "CACHE_DIR": str(cache)}
    if args.device == "CPU":
        properties.update({"INFERENCE_NUM_THREADS": 8, "NUM_STREAMS": 1, "INFERENCE_PRECISION_HINT": "f32"})
    result = {"device": args.device, "deviceName": core.get_property(args.device, "FULL_DEVICE_NAME"),
              "backend": "optimum", "locks": locks, "fixture": str(fixture_file), "prompt": PROMPT,
              "versions": {p: importlib.metadata.version(p) for p in ["openvino", "openvino-genai", "optimum-intel", "transformers", "torch", "av"]},
              "settings": {"enableThinking": False, "temperature": 1., "topP": .95, "topK": 64, "minP": .05,
                           "seed": 42, "maxNewTokens": 4096, "maxInputPlusOutputTokens": 65536,
                           "kvCache": "dynamic; no fixed 65536-slot allocation", "properties": properties}, "phase": "loading", "items": []}
    output = Path(fixture["directory"]) / f"optimum-{args.device.lower()}-{time.time_ns()}.json"
    def save():
        output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", "utf-8")
    save()
    print(json.dumps({"output": str(output), "phase": "loading", "device": args.device}), flush=True)
    load_start = time.perf_counter()
    try:
        processor = AutoProcessor.from_pretrained(MODEL, local_files_only=True, trust_remote_code=False)
        model = OVModelForVisualCausalLM.from_pretrained(MODEL, device=args.device, ov_config=properties, local_files_only=True, export=False)
        eos = model.generation_config.eos_token_id
        eos = [eos] if isinstance(eos, int) else list(eos)
    except Exception as error:
        result.update({"phase": "load-failed", "error": str(error)})
        save()
        raise
    # Observe the official adapter's actual forward calls without changing its outputs.
    audio_calls = []
    original_forward = model.audio_embeddings.forward
    def observed_audio_forward(inputs):
        embeddings, mask = original_forward(inputs)
        audio_calls.append({"inputShape": list(inputs["input_features"].shape),
                            "outputShape": list(embeddings.shape), "validAudioTokens": int(np.asarray(mask).sum())})
        return embeddings, mask
    model.audio_embeddings.forward = observed_audio_forward
    result["modelLoadMs"] = (time.perf_counter() - load_start) * 1000
    result["setupMs"] = (time.perf_counter() - PROCESS_START) * 1000
    result["phase"] = "ready"
    save()
    print(json.dumps({"phase": "ready", "loadMs": result["modelLoadMs"], "memory": memory_mb()}), flush=True)
    for cycle in range(args.repeat):
        for index in indices:
            source = fixture["items"][index]
            item = {"index": index, "sourceId": source["id"], "sourceSha256": source["sha256"], "cycle": cycle, "status": "running"}
            result["items"].append(item)
            save()
            begin = time.perf_counter()
            try:
                audio = waveform(source)
                conversation = [{"role": "user", "content": [{"type": "text", "text": PROMPT}, {"type": "audio"}]}]
                prompt = processor.apply_chat_template(conversation, tokenize=False, add_generation_prompt=True, enable_thinking=False)
                if "<|think|>" in prompt:
                    raise ValueError("Thinking was not disabled in the actual prompt")
                inputs = processor(text=prompt, audio=[audio], audio_kwargs={"sampling_rate": 16000}, return_tensors="pt")
                input_tokens = inputs["input_ids"].shape[-1]
                if input_tokens + 4096 > 65536:
                    raise ValueError("Context budget exceeded")
                audio_tokens = int((inputs["input_ids"] == model.config.audio_token_id).sum())
                bos_tokens = int((inputs["input_ids"] == processor.tokenizer.bos_token_id).sum())
                if bos_tokens != 1 or audio_tokens == 0:
                    raise ValueError("Invalid BOS/audio placeholders in processor output")
                item.update({"inputTokens": input_tokens, "audioTokens": audio_tokens, "bosTokens": bos_tokens})
                item["preprocessingMs"] = (time.perf_counter() - begin) * 1000
                audio_calls.clear()
                torch.manual_seed(42)
                inference = time.perf_counter()
                with torch.no_grad():
                    generated = model.generate(**inputs, do_sample=True, temperature=1., top_p=.95, top_k=64, min_p=.05,
                                               repetition_penalty=1., max_new_tokens=4096, max_time=180)
                elapsed = (time.perf_counter() - inference) * 1000
                item["audioForwardCalls"] = list(audio_calls)
                if len(audio_calls) != 1 or audio_calls[0]["validAudioTokens"] != audio_tokens:
                    raise ValueError("Audio forward/placeholder count mismatch")
                tail = generated[0, input_tokens:]
                if not len(tail) or int(tail[-1]) not in eos:
                    raise ValueError("Generation did not finish with EOS; partial answer rejected")
                text = processor.decode(tail, skip_special_tokens=True)
                item["generatedTokens"] = len(tail)
                if any(marker in text for marker in ["<|channel>", "<channel|>", "<think>", "</think>"]):
                    raise ValueError("Unparsed reasoning marker in transcript")
                item.update({"status": "succeeded", "text": text.strip(), "inferenceMs": elapsed,
                             "totalMs": (time.perf_counter() - begin) * 1000, "memoryMiB": memory_mb()})
            except Exception as error:
                item.update({"status": "failed", "error": str(error), "totalMs": (time.perf_counter() - begin) * 1000})
            save()
            print(json.dumps(item, ensure_ascii=False), flush=True)
    result["finished"] = True
    result["phase"] = "finished"
    save()
    if any(item["status"] != "succeeded" for item in result["items"]):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
