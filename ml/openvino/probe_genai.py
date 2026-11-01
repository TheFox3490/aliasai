"""Native GenAI compatibility checks only: these are not transcription benchmarks."""
import json
from pathlib import Path

from experiment_common import ROOT, MODEL, waveform
import openvino as ov
import openvino_genai as genai


def main():
    fixture = json.loads(Path((ROOT / "artifacts/openvino-fixture-path.txt").read_text("utf-8")).read_text("utf-8"))
    result = {"scope": "API/template capability only, not ASR quality or latency", "runtime": genai.__version__, "device": "CPU"}
    output = Path(fixture["directory"], "genai-capability.json")
    def save():
        output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", "utf-8")
    try:
        pipe = genai.VLMPipeline(str(MODEL), "CPU", CACHE_DIR=str(ROOT / ".runtime/openvino-cache-cpu"), INFERENCE_NUM_THREADS=8)
        template = "{% set enable_thinking = false %}" + (MODEL / "chat_template.jinja").read_text("utf-8")
        try:
            rendered = pipe.get_tokenizer().apply_chat_template([{"role": "user", "content": "Тест"}], True, chat_template=template)
            result["template"] = {"accepted": True, "thinkingPrefixPresent": "<|think|>" in rendered}
        except Exception as error:
            result["template"] = {"accepted": False, "error": str(error)}
        save()
        try:
            answer = pipe.generate("Тест", audios=[ov.Tensor(waveform(fixture["items"][15]))],
                                   apply_chat_template=False, max_new_tokens=1, do_sample=False)
            result["audioArgument"] = {"accepted": True, "inputTokens": answer.perf_metrics.get_num_input_tokens(),
                                       "note": "Accepting an argument/returning one token does not validate audio consumption or ASR"}
            durations = getattr(answer.perf_metrics.raw_metrics, "audio_encoding_durations", None)
            result["audioArgument"]["audioEncodingDurations"] = list(durations) if durations is not None else None
            control = pipe.generate("Тест", apply_chat_template=False, max_new_tokens=1, do_sample=False)
            result["withoutAudioArgument"] = {"inputTokens": control.perf_metrics.get_num_input_tokens(),
                                              "sameFirstTokenText": answer.texts == control.texts}
        except Exception as error:
            result["audioArgument"] = {"accepted": False, "error": str(error)}
    except Exception as error:
        result["loadError"] = str(error)
    save()
    print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
