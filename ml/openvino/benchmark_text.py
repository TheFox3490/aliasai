"""Fixed-length text-only latency/throughput probe; one backend/device per process."""
import argparse
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import re
import secrets
import socket
import statistics
import subprocess
import time
import urllib.error
import urllib.request

from experiment_common import ROOT, MODEL, memory_mb


def sha_file(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_manifest(file, directory):
    manifest = json.loads(file.read_text("utf-8"))
    for name, expected in manifest["files"].items():
        asset = directory / name
        if Path(name).name != name or asset.is_symlink() or asset.stat().st_size != expected["bytes"] or sha_file(asset) != expected["sha256"]:
            raise ValueError("Asset check failed: " + name)
    return {"repository": manifest["repository"], "revision": manifest.get("revision", manifest.get("version")),
            "lockSha256": hashlib.sha256(file.read_bytes().replace(b"\r\n", b"\n")).hexdigest()}


class LlamaText:
    def __init__(self, result, directory, device="CPU"):
        self.child = None
        self.log = None
        result["model"] = verify_manifest(ROOT / "ml/gemma-model-lock.json", ROOT / ".models/gemma-4-e4b-qat")
        vulkan = device == "VULKAN"
        runtime_directory = ROOT / (".runtime/llama-b12032-vulkan" if vulkan else ".runtime/llama-b12032")
        result["runtime"] = verify_manifest(ROOT / ("ml/llama-vulkan-runtime-lock.json" if vulkan else "ml/llama-runtime-lock.json"), runtime_directory)
        executable = runtime_directory / "llama-server.exe"
        selected = None
        if vulkan:
            devices = subprocess.run([str(executable), "--list-devices"], check=True, capture_output=True,
                                     text=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
            result["availableDevices"] = devices.stdout + devices.stderr
            matches = re.findall(r"^\s*(Vulkan\d+):\s*(.*Iris.*Xe.*)$", result["availableDevices"], re.MULTILINE | re.IGNORECASE)
            if len(matches) != 1:
                raise ValueError("Expected one Intel Iris Xe Vulkan device")
            selected, name = matches[0]
            result.update({"deviceName": name.strip(), "selectedDevice": selected})
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        self.base, self.key = f"http://127.0.0.1:{port}", secrets.token_hex(24)
        args = [str(executable), "-m",
                str(ROOT / ".models/gemma-4-e4b-qat/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf"),
                "-c", "4096", "--threads", "8", "--threads-batch", "8", "--parallel", "1",
                "-b", "2048", "-ub", "512", "-ngl", "all" if vulkan else "0", "--host", "127.0.0.1", "--port", str(port),
                "--api-key", self.key, "--no-ui", "--no-cache-prompt", "--jinja",
                "--chat-template-kwargs", '{"enable_thinking":false}']
        if vulkan:
            args += ["--device", selected, "--log-verbosity", "4"]
        result["serverArgs"] = ["<private>" if arg == self.key else arg for arg in args]
        log_file = directory / ("llama-server-vulkan.log" if vulkan else "llama-server.log")
        self.log = log_file.open("w", encoding="utf-8")
        start = time.perf_counter()
        self.child = subprocess.Popen(args, cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT,
                                      stdin=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            while True:
                if self.child.poll() is not None:
                    raise RuntimeError("llama-server exited; see its experiment log")
                try:
                    self.request("/health", timeout=1)
                    break
                except (urllib.error.URLError, TimeoutError):
                    if time.perf_counter() - start > (300 if vulkan else 180):
                        raise TimeoutError("llama-server load deadline")
                    time.sleep(.2)
            result["loadMs"] = (time.perf_counter() - start) * 1000
            props = self.request("/props")
            result["serverProps"] = props
            assert props["default_generation_settings"]["n_ctx"] == 4096
            if vulkan:
                self.log.flush()
                log_text = log_file.read_text("utf-8", errors="replace")
                offload = re.findall(r"offloaded\s+(\d+)/(\d+)\s+layers to GPU", log_text)
                if not offload or int(offload[-1][0]) == 0 or offload[-1][0] != offload[-1][1]:
                    raise ValueError("Full GPU layer offload was not confirmed in the server log")
                result["offload"] = {"layers": int(offload[-1][0]), "total": int(offload[-1][1]),
                                     "evidence": [line for line in log_text.splitlines()
                                                  if "offload" in line.lower() or "Vulkan0" in line]}
        except BaseException:
            self.close()
            raise

    def request(self, endpoint, body=None, timeout=240):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.base + endpoint, data=data,
            headers={"Authorization": "Bearer " + self.key, "Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)

    def validate(self, case):
        actual = self.request("/tokenize", {"content": case["prompt"], "add_special": False, "parse_special": True})["tokens"]
        if actual != case["tokenIds"]:
            raise ValueError("HF/GGUF token IDs differ; do not compare these prompts")

    def run(self, case, tokens):
        body = {"prompt": case["tokenIds"], "n_predict": tokens, "temperature": 0, "top_k": 1,
                "top_p": 1., "min_p": 0., "repeat_penalty": 1., "seed": 42, "ignore_eos": True,
                "stop": [], "cache_prompt": False, "stream": True, "return_tokens": True}
        request = urllib.request.Request(self.base + "/completion", data=json.dumps(body).encode(),
            headers={"Authorization": "Bearer " + self.key, "Content-Type": "application/json"})
        start = time.perf_counter()
        first, last, final, chunks, output_ids = None, None, None, [], []
        with urllib.request.urlopen(request, timeout=240) as response:
            for line in response:
                if not line.startswith(b"data:"):
                    continue
                event = json.loads(line[5:].strip())
                if "error" in event:
                    raise RuntimeError(str(event["error"]))
                if event.get("tokens"):
                    last = time.perf_counter()
                    first = first or last
                    output_ids.extend(event["tokens"])
                chunks.append(event.get("content", ""))
                if event.get("stop"):
                    final = event
        total_ms = (time.perf_counter() - start) * 1000
        if final is None or first is None or last is None:
            raise ValueError("Missing completion timing/token events")
        timing = final["timings"]
        if timing["cache_n"] != 0 or timing["prompt_n"] != case["inputTokens"] or timing["predicted_n"] != tokens or len(output_ids) != tokens:
            raise ValueError("Cache/input/output token count mismatch")
        ttft_ms = (first - start) * 1000
        return {"inputTokens": timing["prompt_n"], "generatedTokens": tokens, "ttftMs": ttft_ms,
                "prefillEffectiveTps": case["inputTokens"] * 1000 / ttft_ms,
                "decodeTps": (tokens - 1) / (last - first), "totalMs": total_ms,
                "engineTimings": timing, "outputTokenIds": output_ids, "text": "".join(chunks)}

    def close(self):
        if self.child is not None and self.child.poll() is None:
            self.child.terminate()
            self.child.wait(timeout=15)
        if self.log is not None:
            self.log.close()


class OpenVinoText:
    def __init__(self, result, device):
        import openvino as ov
        import openvino_genai as genai
        result["model"] = verify_manifest(Path(__file__).with_name("model-lock.json"), MODEL)
        core = ov.Core()
        if device not in core.available_devices:
            raise ValueError("Device unavailable: " + device)
        cache = ROOT / (".runtime/openvino-text-cache-" + device.lower())
        cache.mkdir(parents=True, exist_ok=True)
        properties = {"PERFORMANCE_HINT": "LATENCY", "CACHE_DIR": str(cache)}
        if device == "CPU":
            properties.update({"INFERENCE_NUM_THREADS": 8, "NUM_STREAMS": 1, "INFERENCE_PRECISION_HINT": "f32"})
        scheduler = genai.SchedulerConfig()
        scheduler.enable_prefix_caching = False
        scheduler.max_num_seqs = 1
        scheduler.max_num_batched_tokens = 2048
        scheduler.cache_size = 1
        scheduler.dynamic_split_fuse = False
        result.update({"deviceName": core.get_property(device, "FULL_DEVICE_NAME"), "properties": properties,
                       "scheduler": scheduler.to_string(), "runtime": genai.__version__, "openvino": ov.__version__})
        start = time.perf_counter()
        self.pipe = genai.VLMPipeline(str(MODEL), device, scheduler_config=scheduler, **properties)
        result["loadMs"] = (time.perf_counter() - start) * 1000

    def validate(self, case):
        actual = self.pipe.get_tokenizer().encode(case["genaiPrompt"], add_special_tokens=True).input_ids.data.reshape(-1).tolist()
        if actual != case["tokenIds"]:
            raise ValueError("HF/OpenVINO token IDs differ; do not compare these prompts")

    def run(self, case, tokens):
        start = time.perf_counter()
        answer = self.pipe.generate(case["genaiPrompt"], apply_chat_template=False, do_sample=False,
                                    max_new_tokens=tokens, ignore_eos=True, repetition_penalty=1.)
        total_ms = (time.perf_counter() - start) * 1000
        metrics = answer.perf_metrics
        n_input, n_output = metrics.get_num_input_tokens(), metrics.get_num_generated_tokens()
        if n_input != case["inputTokens"] or n_output != tokens:
            raise ValueError(f"Input/output token count mismatch: {n_input}/{n_output}")
        ttft_ms = metrics.get_ttft().mean
        raw = metrics.raw_metrics
        times = list(raw.m_new_token_times)
        if len(times) != tokens:
            raise ValueError("Missing per-token timestamps")
        decode_tps = (tokens - 1) * 1000 / (times[-1] - times[0])
        if not math.isclose(decode_tps, metrics.get_throughput().mean, rel_tol=.0005):
            raise ValueError("Raw timestamp units do not match native throughput")
        duration_to_ms = ttft_ms / statistics.mean(raw.m_times_to_first_token)
        if not any(math.isclose(duration_to_ms, scale, rel_tol=.0005) for scale in [.001, 1.]):
            raise ValueError("Unknown raw duration units")
        return {"inputTokens": n_input, "generatedTokens": n_output, "ttftMs": ttft_ms,
                "prefillEffectiveTps": n_input * 1000 / ttft_ms,
                "decodeTps": decode_tps, "totalMs": total_ms,
                "rawDurationToMs": duration_to_ms, "rawTimestampToMs": 1.,
                "engineMetrics": {name: getattr(metrics, "get_" + name)().mean for name in
                                  ["tpot", "ipot", "throughput", "inference_duration", "generate_duration", "tokenization_duration"]},
                "rawMetrics": {name: list(getattr(raw, name)) for name in
                                 ["token_infer_durations", "m_new_token_times", "m_times_to_first_token", "m_durations", "inference_durations"]},
                "text": answer.texts[0]}

    def close(self):
        self.pipe = None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--backend", choices=["llama", "openvino"], required=True)
    parser.add_argument("--device", choices=["CPU", "GPU", "VULKAN"], default="CPU")
    parser.add_argument("--repeats", type=int, choices=[1, 2, 3], default=3)
    parser.add_argument("--tokens", type=int, choices=[32, 128], default=128)
    args = parser.parse_args()
    if (args.backend == "llama" and args.device not in ("CPU", "VULKAN")) or (args.backend == "openvino" and args.device == "VULKAN"):
        raise ValueError("Use CPU/VULKAN with llama and CPU/GPU with OpenVINO")
    fixture_file = Path((ROOT / "artifacts/gemma-text-fixture-path.txt").read_text("utf-8"))
    fixture = json.loads(fixture_file.read_text("utf-8"))
    directory = Path(fixture["directory"])
    result = {"backend": args.backend, "device": args.device, "scope": "text only, not ASR",
              "memoryScope": "benchmark Python process; excludes native llama-server child",
              "fixtureSha256": sha_file(fixture_file), "fixture": str(fixture_file), "phase": "loading", "items": [],
              "settings": {"thinking": False, "decoding": "greedy", "ignoreEos": True, "outputTokens": args.tokens,
                           "batch": 1, "cpuThreads": 8 if args.backend == "llama" or args.device == "CPU" else None, "prefixCaching": False, "repeats": args.repeats,
                           "contextBudget": 4096, "maxBatchTokens": 2048},
              "environmentLockSha256": hashlib.sha256(Path(__file__).with_name("uv.lock").read_bytes().replace(b"\r\n", b"\n")).hexdigest()}
    output = directory / f"text-{args.backend}-{args.device.lower()}-{time.time_ns()}.json"
    def save():
        output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", "utf-8")
    save()
    print(json.dumps({"phase": "loading", "output": str(output)}), flush=True)
    engine = None
    try:
        engine = LlamaText(result, directory, args.device) if args.backend == "llama" else OpenVinoText(result, args.device)
        for case in fixture["cases"]:
            if case["inputTokens"] + args.tokens > 4096:
                raise ValueError("Benchmark context budget exceeded")
            engine.validate(case)
        result["tokenizerIdsIdentical"] = True
        result["phase"] = "running"
        save()
        for cycle in range(-1, args.repeats):
            cases = fixture["cases"] if cycle < 0 or cycle % 2 == 0 else list(reversed(fixture["cases"]))
            for case in cases:
                value = {"case": case["label"], "cycle": cycle, "warmup": cycle == -1, "status": "running"}
                result["items"].append(value)
                save()
                try:
                    value.update(engine.run(case, args.tokens))
                    value.update({"status": "succeeded", "memoryMiB": memory_mb()})
                except Exception as error:
                    value.update({"status": "failed", "error": str(error)})
                    raise
                finally:
                    save()
                print(json.dumps({k: v for k, v in value.items() if k not in ["text", "rawMetrics", "rawMetricsMs", "outputTokenIds", "engineMetrics", "engineTimings"]}), flush=True)
        result["phase"] = "finished"
    except BaseException as error:
        result.update({"phase": "failed", "error": str(error)})
        raise
    finally:
        if engine is not None:
            engine.close()
        save()


if __name__ == "__main__":
    main()
