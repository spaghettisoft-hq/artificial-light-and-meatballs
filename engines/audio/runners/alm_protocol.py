"""ALM's side of a model that runs in Python.

ALM writes one question a line to the input, and reads one answer a line from the output, each as JSON:

    {"id": 1, "op": "probe"}
    {"id": 2, "op": "load", "model": "/the/folder/with/its/files"}
    {"id": 3, "op": "run", "does": "music", "request": {...}, "out": "/a/file/to/write.wav"}
    {"id": 4, "op": "cancel", "of": 3}
    {"id": 5, "op": "unload"}

    {"id": 3, "progress": 0.4, "message": "Writing the music"}
    {"id": 3, "ok": true, "result": {"path": "/a/file/to/write.wav", "seed": 7}}
    {"id": 3, "ok": false, "code": "tooLong", "error": "..."}

Nothing here installs or downloads anything. ALM says so to the libraries too, before they load. A run is stopped by ending
this program, so `cancel` only has to be read.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave

PROTOCOL = 1


class TooLong(Exception):
    """The model can't hold that line. ALM says it in two parts instead."""


def serve(load, run, about=None):
    """Answers until ALM closes the input. `load(folder)` returns the model, and `run(model, ask, tell)` what came of it."""
    # Libraries print to the output, which is only for answers.
    answers = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
    os.dup2(2, 1)

    def answer(message):
        answers.write(json.dumps(message) + "\n")
        answers.flush()

    model = None
    for line in sys.stdin:
        ask = json.loads(line)
        ident, op = ask["id"], ask["op"]
        try:
            result = {}
            if op == "probe":
                result = {"protocol": PROTOCOL, **(about() if about else {})}
            elif op == "load":
                model = load(ask["model"])
            elif op == "run":
                if model is None:
                    raise RuntimeError("Nothing is loaded.")
                tell = lambda fraction, message=None: answer({"id": ident, "progress": fraction, **({"message": message} if message else {})})
                result = run(model, ask, tell)
            elif op == "unload":
                model = None
            answer({"id": ident, "ok": True, "result": result or {}})
        except Exception as error:  # Whatever a model does wrong is an answer, and the next question may go well.
            answer({"id": ident, "ok": False, "code": code_of(error), "error": f"{type(error).__name__}: {error}"[:500]})


def code_of(error):
    if isinstance(error, TooLong):
        return "tooLong"
    is_full = isinstance(error, MemoryError) or "out of memory" in str(error).lower()
    return "outOfMemory" if is_full else "failed"


def write_wav(path, samples, rate):
    """Samples from -1 to 1, one row for each moment and a column for each channel."""
    import numpy as np

    samples = np.asarray(samples, dtype=np.float32)
    if samples.ndim == 1:
        samples = samples[:, None]
    if not np.isfinite(samples).all():
        raise RuntimeError("The model made something that isn't sound.")
    peak = float(np.abs(samples).max(initial=0.0))
    # ALM sets the level afterwards. Here nothing may be cut off.
    whole = (samples / max(1.0, peak) * 32767).astype("<i2")
    with wave.open(path, "wb") as file:
        file.setnchannels(samples.shape[1])
        file.setsampwidth(2)
        file.setframerate(int(rate))
        file.writeframes(whole.tobytes())


def home():
    """The checkout of the model's makers, for one that comes without a package."""
    place = os.environ.get("ALM_PACK_HOME")
    if not place or not os.path.isdir(place):
        raise RuntimeError('This model needs its makers\' own folder. Name it as "home" in pack.json.')
    return place


def run_script(arguments, cwd):
    """Runs one of the makers' own scripts and waits for it. It ends with this program, because it is in the same group."""
    env = {**os.environ, "PYTHONPATH": home()}
    done = subprocess.run([sys.executable, *arguments], cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=sys.stderr, stderr=subprocess.PIPE, text=True)
    if done.returncode != 0:
        said = [line for line in done.stderr.splitlines() if line.strip()]
        raise RuntimeError(said[-1] if said else f"It stopped with {done.returncode}.")


def newest(folder, ending):
    """What such a script made, wherever in the folder it put that."""
    found = [os.path.join(place, name) for place, _, names in os.walk(folder) for name in names if name.endswith(ending)]
    if not found:
        raise RuntimeError("The model made nothing.")
    return max(found, key=os.path.getmtime)


def plain_copies(near, **files):
    """Copies with plain names in a folder of their own. Some makers put a path into a command for a shell, so theirs has nothing in it that a
    shell reads. `near` is the job's own folder, which goes away with the job even when this program is stopped."""
    is_plain = re.fullmatch(r"[\w./:\\-]+", near) is not None
    folder = tempfile.mkdtemp(prefix="alm-", dir=near if is_plain else None)
    copies = {name: os.path.join(folder, name + os.path.splitext(path)[1].lower()) for name, path in files.items()}
    for name, path in files.items():
        shutil.copyfile(path, copies[name])
    return folder, copies
