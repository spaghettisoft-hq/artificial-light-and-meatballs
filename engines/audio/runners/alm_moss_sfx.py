"""MOSS-SoundEffect 2 (Apache-2.0): `moss_sfx_mlx` on Apple silicon, and `moss_soundeffect_v2` on a graphics card."""
import sys

from alm_protocol import serve, write_wav

STEPS = 100


def load(folder):
    if sys.platform == "darwin":
        from moss_sfx_mlx.pipeline_mlx import MossSoundEffectPipeline

        return MossSoundEffectPipeline.from_pretrained(folder)
    import torch
    from moss_soundeffect_v2 import MossSoundEffectPipeline

    return MossSoundEffectPipeline.from_pretrained(folder, torch_dtype=torch.bfloat16, device="cuda")


def run(pipe, ask, tell):
    request = ask["request"]
    seed = request.get("seed")
    tell(0.1, "Making the sound")
    wanted = {"prompt": request["prompt"], "seconds": float(request.get("durationTarget", 5)), "num_inference_steps": STEPS, "cfg_scale": float(request.get("guidance", 4.0))}
    if sys.platform == "darwin":
        import mlx.core as mx
        import numpy as np

        sound = pipe(**wanted, **({} if seed is None else {"seed": seed}))
        # One sound, a row for each channel, at 48 kHz.
        write_wav(ask["out"], np.array(sound.astype(mx.float32))[0].T, 48_000)
    else:
        import torch

        if seed is not None:
            torch.manual_seed(seed)
        pipe.save_audio(pipe(**wanted), ask["out"])
    return {"path": ask["out"], **({} if seed is None else {"seed": seed})}


if __name__ == "__main__":
    serve(load, run)
