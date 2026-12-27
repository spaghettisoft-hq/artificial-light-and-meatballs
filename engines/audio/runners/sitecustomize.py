"""Python reads this by itself when it starts one of the makers' own scripts, because `run_script` puts this folder on its path. So those stay
on this computer too, with every program in Python that they start. If that Python has a file of this name of its own, it gets its turn."""
import os
import sys

from alm_offline import stay_here

stay_here()
_here = os.path.dirname(os.path.abspath(__file__))
_own, _path = sys.modules.pop(__name__, None), list(sys.path)
sys.path[:] = [place for place in _path if os.path.abspath(place or os.curdir) != _here]
try:
    import sitecustomize  # noqa: F401  This is the other one.
except ImportError:
    pass
finally:
    sys.path[:] = _path
    if _own is not None:
        sys.modules[__name__] = _own
