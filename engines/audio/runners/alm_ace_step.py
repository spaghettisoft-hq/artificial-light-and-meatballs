"""ACE-Step 1.5 (MIT), by its package `acestep`. It plans nothing with its language model, so it fits a small graphics card."""
import os
import shutil

from alm_protocol import serve


def load(folder):
    os.environ["ACESTEP_CHECKPOINTS_DIR"] = os.path.join(folder, "checkpoints")
    from acestep.handler import AceStepHandler
    from acestep.llm_inference import LLMHandler

    painter = AceStepHandler()
    said, is_ready = painter.initialize_service(project_root=folder, config_path="acestep-v15-turbo", device="auto")
    if not is_ready:
        raise RuntimeError(said)
    return painter, LLMHandler()


def run(loaded, ask, tell):
    from acestep.inference import GenerationConfig, GenerationParams, generate_music

    request = ask["request"]
    lyrics, seed = request.get("lyrics", ""), request.get("seed")
    params = GenerationParams(
        caption=request["prompt"], lyrics=lyrics or "[Instrumental]", instrumental=not lyrics, bpm=request.get("bpm"),
        duration=float(request.get("durationTarget", 30)), guidance_scale=float(request.get("guidance", 7.0)), seed=-1 if seed is None else seed,
        thinking=False, use_cot_metas=False, use_cot_caption=False, use_cot_language=False,
    )
    config = GenerationConfig(batch_size=1, use_random_seed=seed is None, seeds=None if seed is None else [seed], audio_format="wav")
    tell(0.1, "Writing the music")
    made = generate_music(*loaded, params, config, save_dir=os.path.dirname(ask["out"]))
    if not made.success or not made.audios:
        raise RuntimeError(made.error or "It wrote nothing.")
    song = made.audios[0]
    shutil.move(song["path"], ask["out"])
    used = song.get("params", {}).get("seed", seed)
    return {"path": ask["out"], **({"seed": int(used)} if used is not None else {})}


if __name__ == "__main__":
    serve(load, run)
