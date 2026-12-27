"""DiffRhythm 2 (Apache-2.0), by the script of its makers. That script reads MuQ-MuLan too, which is not for commercial films."""
import json
import os

from alm_protocol import home, newest, run_script, serve


def load(folder):
    home()
    return folder


def run(folder, ask, tell):
    request, work = ask["request"], os.path.dirname(ask["out"])
    lyrics, songs = os.path.join(work, "lyrics.txt"), os.path.join(work, "songs.jsonl")
    with open(lyrics, "w", encoding="utf-8") as file:
        file.write(request.get("lyrics") or "[start]\n[inst]\n[end]")
    with open(songs, "w", encoding="utf-8") as file:
        file.write(json.dumps({"song_name": "song", "lyrics": lyrics, "style_prompt": request["prompt"]}) + "\n")
    tell(0.1, "Writing the music")
    seconds, guidance = str(request.get("durationTarget", 60)), str(request.get("guidance", 2.0))
    # It looks for its files in `ckpt`, right where it runs.
    run_script(
        [os.path.join(home(), "inference.py"), "--repo-id", "ASLP-lab/DiffRhythm2", "--output-dir", work, "--input-jsonl", songs, "--max-secs", seconds, "--cfg-strength", guidance],
        cwd=folder,
    )
    return {"path": newest(work, ".mp3")}


if __name__ == "__main__":
    serve(load, run)
