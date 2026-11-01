"""Check the real generation input path, stopping before language inference; no ASR score."""
import json
from pathlib import Path

from experiment_common import ROOT, MODEL, PROMPT, waveform
from benchmark import verify_assets
import numpy as np
import torch
from transformers import AutoProcessor
from optimum.intel.openvino import OVModelForVisualCausalLM


class BeforeLanguageInference(Exception):
    pass


def main():
    torch.set_num_threads(8)
    torch.set_num_interop_threads(1)
    verify_assets()
    fixture = json.loads(Path((ROOT / "artifacts/openvino-fixture-path.txt").read_text("utf-8")).read_text("utf-8"))
    processor = AutoProcessor.from_pretrained(MODEL, local_files_only=True)
    model = OVModelForVisualCausalLM.from_pretrained(MODEL, device="CPU", compile=False, local_files_only=True, export=False,
        ov_config={"INFERENCE_NUM_THREADS": 8, "NUM_STREAMS": 1, "INFERENCE_PRECISION_HINT": "f32"})
    source = fixture["items"][15]
    prompt = processor.apply_chat_template([{"role": "user", "content": [{"type": "text", "text": PROMPT}, {"type": "audio"}]}],
                                          tokenize=False, add_generation_prompt=True, enable_thinking=False)
    assert "<|think|>" not in prompt
    inputs = processor(text=prompt, audio=[waveform(source)], audio_kwargs={"sampling_rate": 16000}, return_tensors="pt")
    placeholders = inputs["input_ids"].numpy() == model.config.audio_token_id
    bos_count = int((inputs["input_ids"] == processor.tokenizer.bos_token_id).sum())
    assert bos_count == 1
    result = {"scope": "generation path up to language inference, not ASR", "sourceSha256": source["sha256"],
              "inputTokens": inputs["input_ids"].shape[-1], "audioPlaceholders": int(placeholders.sum()), "bosTokens": bos_count}
    captured = []
    original = model.audio_embeddings.forward
    def observe_audio(features):
        embeddings, mask = original(features)
        captured.append(np.asarray(embeddings)[np.asarray(mask).astype(bool)].copy())
        result["featureShape"] = list(features["input_features"].shape)
        return embeddings, mask
    def stop_before_language(*args, **kwargs):
        assert len(captured) == 1
        received = kwargs["inputs_embeds"]
        received = received.numpy() if isinstance(received, torch.Tensor) else np.asarray(received)
        assert len(captured[0]) == placeholders.sum() > 0
        np.testing.assert_array_equal(received[placeholders], captured[0])
        result.update({"audioForwardCalls": 1, "validAudioEmbeddings": len(captured[0]), "mergedEmbeddingsIdentical": True})
        raise BeforeLanguageInference()
    model.audio_embeddings.forward = observe_audio
    model.language_model.forward = stop_before_language
    try:
        model.generate(**inputs, do_sample=False, max_new_tokens=1)
    except BeforeLanguageInference:
        pass
    else:
        raise AssertionError("Did not reach the language inference boundary")
    Path(fixture["directory"], "audio-path-check.json").write_text(json.dumps(result, indent=2) + "\n", "utf-8")
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
