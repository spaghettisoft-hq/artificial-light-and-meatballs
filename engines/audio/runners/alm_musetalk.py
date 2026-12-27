"""MuseTalk 1.5 (MIT), by the script of its makers. The smaller models it needs beside its own are in their folder."""
import json
import os
import shutil

from alm_protocol import home, newest, plain_copies, run_script, serve


def load(folder):
    home()
    return folder


def run(folder, ask, tell):
    request = ask["request"]
    work, copies = plain_copies(os.path.dirname(ask["out"]), video=request["video"], audio=request["audio"])
    try:
        config, results = os.path.join(work, "task.yaml"), os.path.join(work, "results")
        with open(config, "w", encoding="utf-8") as file:
            # What JSON writes for a word is one in YAML too.
            file.write(f"task_0:\n  video_path: {json.dumps(copies['video'])}\n  audio_path: {json.dumps(copies['audio'])}\n")
        tell(0.1, "Moving the lips")
        model = os.path.join(folder, "models", "musetalkV15")
        run_script(
            ["-m", "scripts.inference", "--version", "v15", "--inference_config", config, "--result_dir", results, "--unet_model_path", os.path.join(model, "unet.pth"),
             "--unet_config", os.path.join(model, "musetalk.json"), "--extra_margin", str(request.get("margin", 10)), "--use_float16"],
            cwd=home(),
        )
        shutil.move(newest(results, ".mp4"), ask["out"])
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {"path": ask["out"]}


if __name__ == "__main__":
    serve(load, run)
