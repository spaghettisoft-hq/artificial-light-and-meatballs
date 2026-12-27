"""Any voice that mlx-audio can run (MIT). Written against mlx-audio 0.6.13."""
import inspect
import json
import os

from alm_protocol import Known, serve, write_wav

# Models that make up a voice from words. For any other one the name of a voice is a name.
DESCRIBED = {"voxcpm2"}
# The same thing under the names that models have for it.
GUIDANCE = ("cfg_value", "cfg_scale", "cfg_weight")


def load(folder):
    from mlx_audio.tts.utils import load as load_model

    with open(os.path.join(folder, "config.json"), encoding="utf-8") as file:
        kind = json.load(file).get("model_type", "")
    return load_model(folder), kind


def arguments_for(request, kind, known):
    """What this model takes of what ALM asks for. `known` has the names of its arguments."""
    controls = request.get("controls") or {}
    style = [request.get("emotion"), request.get("stylePrompt")]
    voice = request.get("voice")
    wanted = {"text": "".join(f"[{tag}] " for tag in request.get("tags") or []) + request["text"], "speed": request.get("speed", 1.0)}
    reference = request.get("referenceAudio")
    if reference:
        # Anybody else's voice would be the wrong one, so it says so and doesn't just speak.
        if "ref_audio" not in known:
            raise Known("noCloning")
        wanted["ref_audio"] = reference
    elif voice and kind in DESCRIBED:
        style.insert(0, voice)
    elif voice:
        wanted["voice"] = voice
    style = [words for words in style if words]
    if style:
        wanted["instruct"] = ", ".join(style)
    if "temperature" in controls:
        wanted["temperature"] = controls["temperature"]
    if "guidance" in controls:
        name = next((one for one in GUIDANCE if one in known), None)
        if name:
            wanted[name] = controls["guidance"]
    return {name: value for name, value in wanted.items() if name in known}


def run(loaded, ask, tell):
    import mlx.core as mx
    import numpy as np

    model, kind = loaded
    request = ask["request"]
    seed = request.get("seed")
    if seed is not None:
        mx.random.seed(seed)
    known = inspect.signature(model.generate).parameters
    parts, rate = [], 24_000
    for part in model.generate(**arguments_for(request, kind, known)):
        parts.append(np.array(part.audio.astype(mx.float32)).reshape(-1))
        rate = part.sample_rate
    write_wav(ask["out"], np.concatenate(parts) if parts else np.zeros(0), rate)
    return {"path": ask["out"], **({} if seed is None else {"seed": seed})}


if __name__ == "__main__":
    serve(load, run)
