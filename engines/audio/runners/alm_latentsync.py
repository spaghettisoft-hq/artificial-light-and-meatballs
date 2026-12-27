"""LatentSync 1.6 (code under Apache-2.0, weights under OpenRAIL++), by the script of its makers."""
import os
import shutil

from alm_protocol import Known, home, plain_copies, run_script, serve


def load(folder):
    home()
    return folder


def run(folder, ask, tell):
    request = ask["request"]
    # Its script puts this path into a command for a shell too, so it gets a plain one.
    work, copies = plain_copies(os.path.dirname(ask["out"]), video=request["video"], audio=request["audio"])
    made = os.path.join(work, "out.mp4")
    try:
        # It looks for its settings and its weights right where it runs. The settings are its makers', and the weights are ALM's.
        for name in os.listdir(home()):
            if name != "checkpoints":
                os.symlink(os.path.join(home(), name), os.path.join(work, name))
        os.symlink(os.path.join(folder, "checkpoints"), os.path.join(work, "checkpoints"))
        tell(0.1, "Moving the lips")
        run_script(
            ["-m", "scripts.inference", "--unet_config_path", "configs/unet/stage2_512.yaml", "--inference_ckpt_path", "checkpoints/latentsync_unet.pt", "--inference_steps", "20",
             "--guidance_scale", str(request.get("guidance", 1.5)), "--seed", str(request.get("seed", 1247)), "--temp_dir", os.path.join(work, "alm-temp"),
             "--video_path", copies["video"], "--audio_path", copies["audio"], "--video_out_path", made],
            cwd=work,
        )
        if not os.path.isfile(made):
            raise Known("nothing")
        shutil.move(made, ask["out"])
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {"path": ask["out"], "seed": request.get("seed", 1247)}


if __name__ == "__main__":
    serve(load, run)
