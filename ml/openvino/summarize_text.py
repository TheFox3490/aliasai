"""Summarize completed, equally sized text runs; preserve all failed attempts separately."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import statistics
import subprocess

from experiment_common import ROOT


def stats(values):
    return {"median": statistics.median(values), "min": min(values), "max": max(values)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--export", type=Path, help="Write portable completed measurements and frozen synthetic cases")
    args = parser.parse_args()
    fixture_file = Path((ROOT / "artifacts/gemma-text-fixture-path.txt").read_text("utf-8"))
    fixture = json.loads(fixture_file.read_text("utf-8"))
    directory = Path(fixture["directory"])
    summary = {"directory": str(directory), "rows": [], "unfinishedAttempts": []}
    used = set()
    configurations = {}
    for file in sorted(directory.glob("text-*.json")):
        result = json.loads(file.read_text("utf-8"))
        if result.get("phase") != "finished":
            summary["unfinishedAttempts"].append({"file": file.name, "phase": result.get("phase"), "error": result.get("error")})
            continue
        if result["settings"]["outputTokens"] != 128 or result["settings"]["repeats"] != 3:
            continue
        key = result["backend"], result["device"]
        if key in used:
            raise ValueError("Multiple completed runs for one backend; choose explicitly")
        used.add(key)
        configuration = {field: result[field] for field in
                         ["model", "runtime", "settings", "environmentLockSha256", "tokenizerIdsIdentical", "loadMs"]}
        for field in ["deviceName", "scheduler", "openvino"]:
            if field in result:
                configuration[field] = result[field]
        if "properties" in result:
            configuration["properties"] = {k: v for k, v in result["properties"].items() if k != "CACHE_DIR"}
        if key[0] == "llama":
            argv = result["serverArgs"]
            configuration["batching"] = {"logicalTokens": int(argv[argv.index("-b") + 1]),
                                         "microbatchTokens": int(argv[argv.index("-ub") + 1])}
        configurations["-".join(key).lower()] = configuration
        for case in fixture["cases"]:
            items = [i for i in result["items"] if i["case"] == case["label"] and not i["warmup"]]
            if len(items) != 3 or any(i["status"] != "succeeded" or i["generatedTokens"] != 128 or i["inputTokens"] != case["inputTokens"] for i in items):
                raise ValueError("Incomplete or inconsistent measured samples")
            row = {"backend": key[0], "device": key[1], "case": case["label"], "inputTokens": case["inputTokens"],
                   "outputTokens": 128, "n": 3, "file": file.name, "loadMs": result["loadMs"]}
            for metric in ["ttftMs", "prefillEffectiveTps", "decodeTps", "totalMs"]:
                row[metric] = stats([item[metric] for item in items])
            if key[0] == "llama":
                row["enginePromptTps"] = stats([i["engineTimings"]["prompt_per_second"] for i in items])
                row["enginePredictedTps"] = stats([i["engineTimings"]["predicted_per_second"] for i in items])
            else:
                row["engineThroughputTps"] = stats([i["engineMetrics"]["throughput"] for i in items])
                first_infer = []
                for item in items:
                    # The first CPU capture used a misleading field name; preserve its raw values.
                    raw = item.get("rawMetrics", item.get("rawMetricsMs"))
                    to_ms = item["ttftMs"] / statistics.mean(raw["m_times_to_first_token"])
                    first_infer.append(raw["token_infer_durations"][0] * to_ms)
                row["firstInferMs"] = stats(first_infer)
                row["firstInferInputTps"] = stats([case["inputTokens"] * 1000 / duration for duration in first_infer])
            summary["rows"].append(row)
    output = directory / "summary.json"
    output.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", "utf-8")
    for row in summary["rows"]:
        print(json.dumps({"backend": row["backend"], "device": row["device"], "input": row["inputTokens"],
                          "ttftSeconds": round(row["ttftMs"]["median"] / 1000, 3),
                          "prefillEffectiveTps": round(row["prefillEffectiveTps"]["median"], 2),
                          "decodeTps": round(row["decodeTps"]["median"], 2),
                          "decodeRange": [round(row["decodeTps"][v], 2) for v in ["min", "max"]]}))
    print(json.dumps({"output": str(output), "unfinishedAttempts": summary["unfinishedAttempts"]}))
    if args.export:
        if used != {("llama", "CPU"), ("openvino", "CPU"), ("openvino", "GPU")}:
            raise ValueError("Portable export requires all three completed configurations")
        import psutil
        memory = {}
        for key, log in [("llama-cpu", "gemma-text-llama"), ("openvino-cpu", "gemma-text-openvino-cpu"),
                         ("openvino-gpu", "gemma-text-openvino-gpu")]:
            guard = json.loads((ROOT / f"artifacts/{log}.guard.json").read_text("utf-8"))
            if guard["reason"] is not None or guard["childExitCode"] != 0:
                raise ValueError("Controller did not complete successfully")
            memory[key] = {"peakTreeRssGiB": guard["peakTreeRssBytes"] / 1024**3,
                           "minimumAvailableRamGiB": guard["minimumAvailableRamBytes"] / 1024**3,
                           "elapsedSecondsIncludingWarmupAndSetup": guard["elapsedSeconds"]}
        first_capture_ns = min(int(Path(row["file"]).stem.rsplit("-", 1)[1]) for row in summary["rows"])
        hardware = {"cpu": configurations["openvino-cpu"]["deviceName"],
                    "gpu": configurations["openvino-gpu"]["deviceName"], "os": "Windows",
                    "physicalRamGiB": psutil.virtual_memory().total / 1024**3}
        try:
            driver = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress"],
                check=True, capture_output=True, text=True, timeout=15, creationflags=subprocess.CREATE_NO_WINDOW)
            hardware["displayDriversAtExport"] = json.loads(driver.stdout)
        except (OSError, subprocess.SubprocessError, ValueError):
            hardware["displayDriversAtExport"] = None
        exported = {"schema": "aliasai-gemma4-text-benchmark-v1",
                    "date": datetime.fromtimestamp(first_capture_ns / 1e9).astimezone().date().isoformat(),
                    "hardware": hardware,
                    "definitions": {"prefillEffectiveTps": "inputTokens / TTFT seconds; includes embeddings and first token",
                                    "decodeTps": "(128-1) / (last token timestamp - first token timestamp), seconds",
                                    "samples": "3 measured after one full warmup per prompt size; no prefix caching",
                                    "weights": "Unsloth QAT UD-Q4_K_XL GGUF versus published OpenVINO AWQ INT4; not identical quants",
                                    "memory": "sampled sum of experiment process-tree RSS, not model-only allocation"},
                    "cases": fixture["cases"], "configurations": configurations, "rows": summary["rows"], "processMemory": memory}
        args.export.write_text(json.dumps(exported, ensure_ascii=False, indent=2) + "\n", "utf-8")
        print(json.dumps({"portableExport": str(args.export)}))


if __name__ == "__main__":
    main()
