"""Bounded native trace/cross-decoder experiment with explicit provenance."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / "audio-examples/qwen3-tts-voice-parity"


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("generate", "decode", "prefill"), required=True)
    parser.add_argument("--id", required=True)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--source")
    parser.add_argument("--build", default="llama-qwen-tts-parity-cpu")
    parser.add_argument("--talker", type=Path)
    parser.add_argument("--mmproj", type=Path)
    parser.add_argument("--float32-cache", action="store_true")
    args = parser.parse_args()
    if any(not value.replace("-", "").replace("_", "").isalnum() for value in (args.id, args.build)):
        parser.error("Invalid ID/build name")
    FOLDER.mkdir(parents=True, exist_ok=True)
    prefix = FOLDER / args.id
    output = prefix.with_suffix(".wav" if args.mode == "generate" else ".audio.f32le")
    if any(path.exists() for path in FOLDER.glob(args.id + ".*")):
        raise FileExistsError(prefix)
    previous = json.loads((ROOT / "audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/03-aiden.json").read_text(encoding="utf-8"))
    command = list(previous["command"])
    build = ROOT / ".runtime" / args.build
    metadata = json.loads((build / "build-result.json").read_text(encoding="utf-8-sig"))
    binary = build / metadata["binary"]
    assert sha(binary) == metadata["binarySha256"], "Native EXE changed"
    command[0] = str(binary)
    command[command.index("--seed") + 1] = str(args.seed)
    command[command.index("--output") + 1] = str(output)
    if args.talker:
        command[command.index("-m") + 1] = str(args.talker.resolve())
    if args.mmproj:
        command[command.index("--mmproj") + 1] = str(args.mmproj.resolve())
    if args.float32_cache:
        command.extend(["-ctk", "f32", "-ctv", "f32"])
    env = dict(os.environ)
    env.pop("ALIASAI_TTS_TRACE_PREFIX", None)
    env.pop("ALIASAI_TTS_DECODE_INPUT", None)
    env.pop("ALIASAI_TTS_PREFILL_ONLY", None)
    source = None
    if args.mode in ("generate", "prefill"):
        env["ALIASAI_TTS_TRACE_PREFIX"] = str(prefix)
        if args.mode == "prefill":
            env["ALIASAI_TTS_PREFILL_ONLY"] = "1"
    else:
        if not args.source:
            parser.error("--source ID is required for decode")
        source = json.loads((FOLDER / (args.source + ".json")).read_text(encoding="utf-8"))
        if not source.get("eos"):
            raise ValueError("Source codec trace has no confirmed full EOS")
        codes = FOLDER / (args.source + ".codes.i32le")
        if sha(codes) != source["codecSha256"]:
            raise ValueError("Codec trace changed")
        env["ALIASAI_TTS_DECODE_INPUT"] = str(codes)
    log = prefix.with_suffix(".log")
    started = time.perf_counter()
    with log.open("xb") as stream:
        child = subprocess.run(command, cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT, timeout=600)
    logs = log.read_text(encoding="utf-8", errors="replace")
    report = {"id": args.id, "mode": args.mode, "command": command, "seed": args.seed,
        "exitCode": child.returncode, "elapsedSeconds": time.perf_counter() - started,
        "binarySha256": sha(binary), "patchSha256": metadata["patchSha256"], "logSha256": sha(log),
        "talkerSha256": sha(Path(command[command.index("-m") + 1])),
        "mmprojSha256": sha(Path(command[command.index("--mmproj") + 1]))}
    if child.returncode:
        print("\n".join(logs.splitlines()[-25:]))
        raise RuntimeError("Native experiment failed")
    import numpy as np
    import soundfile as sf
    if args.mode == "prefill":
        report["arrays"] = {name: {"sha256": sha(FOLDER / (args.id + "." + name + ".f32le")), "bytes": (FOLDER / (args.id + "." + name + ".f32le")).stat().st_size} for name in ("prompt", "prefill-hidden", "prefill-logits")}
        with prefix.with_suffix(".json").open("x", encoding="utf-8") as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return
    if args.mode == "generate":
        report["eos"] = "Qwen codec EOS reached: token 154086" in logs
        report["speaker"] = "built-in Qwen voice 'aiden', token 154797" in logs
        if not report["eos"] or not report["speaker"]:
            raise ValueError("Missing speaker/EOS confirmation")
        codes = np.fromfile(prefix.with_suffix(".codes.i32le"), dtype="<i4").reshape(-1, 16)
        report.update(frames=len(codes), codeShape=list(codes.shape), codecSha256=sha(prefix.with_suffix(".codes.i32le")))
        audio, rate = sf.read(output, dtype="float32")
    else:
        audio = np.fromfile(output, dtype="<f4")
        rate = 24000
        if len(audio) != source["frames"] * 1920:
            raise ValueError("Unexpected decoded length")
        with prefix.with_suffix(".wav").open("xb") as stream:
            sf.write(stream, audio, rate, format="WAV", subtype="PCM_16")
        report.update(codecSource=args.source, codecSha256=source["codecSha256"], sourceEOS=True, frames=source["frames"], audioSha256=sha(output))
    if not np.isfinite(audio).all() or len(audio) == 0:
        raise ValueError("Invalid waveform")
    report.update(sampleRate=int(rate), samples=len(audio), durationSeconds=len(audio) / rate, wavSha256=sha(prefix.with_suffix(".wav")))
    with prefix.with_suffix(".json").open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
