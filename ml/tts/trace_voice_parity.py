"""Capture full-EOS codec/prompt traces or decode captured IDs with official TTS.

Research only: no changes to the resident worker, environment, or app databases.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import time
import threading

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", CUDA_VISIBLE_DEVICES="", TOKENIZERS_PARALLELISM="false")
sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / ".models/qwen3-tts-0.6b-customvoice"
FOLDER = ROOT / "audio-examples/qwen3-tts-voice-parity"
TEXT = "Это компас? Он помогает определить стороны света."


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def exclusive(path, data):
    with path.open("xb") as stream:
        stream.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--id", required=True)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--decode", type=Path)
    parser.add_argument("--prefill-input", type=Path)
    parser.add_argument("--text-file", type=Path)
    parser.add_argument("--max-new-tokens", type=int, choices=(512, 1024), default=512)
    args = parser.parse_args()
    if args.decode:
        args.decode = args.decode.resolve()
    text = args.text_file.read_bytes().decode("utf-8-sig") if args.text_file else TEXT
    if not args.id.replace("-", "").replace("_", "").isalnum():
        parser.error("ID must contain letters/digits/hyphen/underscore")
    FOLDER.mkdir(parents=True, exist_ok=True)
    prefix = FOLDER / args.id
    report_path = prefix.with_suffix(".json")
    if report_path.exists() or prefix.with_suffix(".wav").exists():
        raise FileExistsError(prefix)
    lock = json.loads((ROOT / "ml/tts/model-lock.json").read_text(encoding="utf-8"))
    for name, item in lock["files"].items():
        path = MODEL / name
        if path.stat().st_size != item["bytes"] or sha(path) != item["sha256"]:
            raise ValueError("Original checkpoint changed: " + name)
    import numpy as np
    import torch
    import soundfile as sf
    torch.set_num_threads(8)
    torch.set_num_interop_threads(1)
    torch.manual_seed(args.seed)
    report = {"id": args.id, "text": text, "textUtf8Sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(), "seed": args.seed, "mode": "decode" if args.decode else "prefill" if args.prefill_input else "generate", "modelRevision": lock["revision"], "dtype": "float32", "threads": 8, "effectiveMaxNewTokens": args.max_new_tokens, "processTimeoutSeconds": 600, "scriptSha256": sha(Path(__file__))}
    started = time.perf_counter()
    if args.decode:
        from qwen_tts import Qwen3TTSTokenizer
        source_metadata = args.decode.with_name(args.decode.name.removesuffix(".codes.i32le") + ".json")
        provenance = json.loads(source_metadata.read_text(encoding="utf-8"))
        if not provenance.get("eos") or provenance["codecSha256"] != sha(args.decode):
            raise ValueError("Codec trace has no verified full-EOS provenance")
        tokenizer = Qwen3TTSTokenizer.from_pretrained(str(MODEL / "speech_tokenizer"), device_map="cpu", dtype=torch.float32, local_files_only=True)
        codes = np.fromfile(args.decode, dtype="<i4").reshape(-1, 16)
        if len(codes) < 1 or len(codes) > 512 or np.min(codes) < 0 or np.max(codes) >= 2048:
            raise ValueError("Invalid codec IDs")
        with torch.inference_mode():
            wavs, rate = tokenizer.decode([{"audio_codes": torch.from_numpy(codes.copy()).long()}])
        report.update(codecSource=str(args.decode.relative_to(ROOT)), codecSha256=sha(args.decode), frames=len(codes))
    else:
        from qwen_tts import Qwen3TTSModel
        # Match the worker: module imports precede the request's seed reset.
        torch.manual_seed(args.seed)
        model = Qwen3TTSModel.from_pretrained(str(MODEL), device_map="cpu", dtype=torch.float32, attn_implementation="sdpa", local_files_only=True)
        model.model.eval()
        if args.prefill_input:
            prompt = np.fromfile(args.prefill_input, dtype="<f4").reshape(1, -1, 1024)
            with torch.inference_mode():
                result = model.model.talker(inputs_embeds=torch.from_numpy(prompt),
                    attention_mask=torch.ones(prompt.shape[:2], dtype=torch.long),
                    use_cache=False, output_hidden_states=True)
            logits = result.logits[0, -1].float().cpu().numpy().astype("<f4")
            hidden = result.past_hidden[0, -1].float().cpu().numpy().astype("<f4")
            exclusive(prefix.with_suffix(".prefill-logits.f32le"), logits.tobytes())
            exclusive(prefix.with_suffix(".prefill-hidden.f32le"), hidden.tobytes())
            report.update(promptSource=str(args.prefill_input), promptSha256=sha(args.prefill_input),
                elapsedSeconds=time.perf_counter() - started, promptShape=list(prompt.shape))
            exclusive(report_path, (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return
        original_talker = model.model.talker.generate
        original_generate = model.model.generate
        capture = {}

        def talker_generate(*positional, **kwargs):
            for name in ("inputs_embeds", "tts_pad_embed", "trailing_text_hidden"):
                value = kwargs[name].detach().float().cpu().numpy()
                exclusive(FOLDER / (args.id + "." + name + ".f32le"), value.astype("<f4").tobytes())
                capture[name + "Shape"] = list(value.shape)
            result = original_talker(*positional, **kwargs)
            capture["lastToken"] = int(result.sequences[0, -1])
            capture["eos"] = capture["lastToken"] == model.model.config.talker_config.codec_eos_token_id
            if not capture["eos"]:
                raise ValueError("No codec EOS; refusing partial sample")
            return result

        def generate(*positional, **kwargs):
            result = original_generate(*positional, **kwargs)
            codes = result[0][0].detach().cpu().numpy().astype("<i4")
            hidden = result[1][0].detach().float().cpu().numpy().astype("<f4")
            exclusive(prefix.with_suffix(".codes.i32le"), codes.tobytes())
            exclusive(prefix.with_suffix(".hidden.f32le"), hidden.tobytes())
            capture.update(frames=int(codes.shape[0]), codeShape=list(codes.shape), hiddenShape=list(hidden.shape))
            return result

        model.model.talker.generate = talker_generate
        model.model.generate = generate
        rng_state = torch.get_rng_state().cpu().numpy().tobytes()
        exclusive(prefix.with_suffix(".rng-before-generation.bin"), rng_state)
        report["rngBeforeGenerationSha256"] = hashlib.sha256(rng_state).hexdigest()
        report["seedResetPoint"] = "after module imports, before model construction (same as worker)"
        with torch.inference_mode():
            wavs, rate = model.generate_custom_voice(text=text, language="Russian", speaker="aiden", non_streaming_mode=True, max_new_tokens=args.max_new_tokens)
        report.update(capture)
        report["generationDefaults"] = model.model.generate_config
    audio = np.asarray(wavs[0], dtype="<f4")
    if not np.isfinite(audio).all() or len(audio) == 0:
        raise ValueError("Invalid audio")
    exclusive(prefix.with_suffix(".audio.f32le"), audio.tobytes())
    with prefix.with_suffix(".wav").open("xb") as stream:
        sf.write(stream, audio, rate, format="WAV", subtype="PCM_16")
    report.update(elapsedSeconds=time.perf_counter() - started, sampleRate=int(rate), samples=len(audio), durationSeconds=len(audio) / rate,
        audioSha256=sha(prefix.with_suffix(".audio.f32le")), wavSha256=sha(prefix.with_suffix(".wav")))
    if not args.decode:
        report["codecSha256"] = sha(prefix.with_suffix(".codes.i32le"))
    exclusive(report_path, (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    watchdog = threading.Timer(600, lambda: os._exit(124))
    watchdog.daemon = True
    watchdog.start()
    try:
        main()
    finally:
        watchdog.cancel()
