"""HeartMuLa (Apache-2.0), by its package `heartlib`."""
from alm_protocol import serve


def load(folder):
    import torch
    from heartlib import HeartMuLaGenPipeline

    card = torch.device("cuda")
    return HeartMuLaGenPipeline.from_pretrained(
        folder, version="3B", lazy_load=True, device={"mula": card, "codec": card}, dtype={"mula": torch.bfloat16, "codec": torch.float32}
    )


def run(pipe, ask, tell):
    import torch

    request = ask["request"]
    seed = request.get("seed")
    if seed is not None:
        torch.manual_seed(seed)
    tell(0.1, "Writing the music")
    with torch.no_grad():
        pipe(
            {"lyrics": request.get("lyrics") or "[instrumental]", "tags": request["prompt"]},
            max_audio_length_ms=int(float(request.get("durationTarget", 60)) * 1000), save_path=ask["out"], cfg_scale=float(request.get("guidance", 1.5)),
        )
    return {"path": ask["out"], **({} if seed is None else {"seed": seed})}


if __name__ == "__main__":
    serve(load, run)
