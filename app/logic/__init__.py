"""Domain logic, one module per area. Callers use `logic.<name>`; the modules import
each other directly, downward only: common ← sessions ← blocks ← settings, schedule,
progress; suggestions stands alone."""

from .blocks import *       # noqa: F401,F403
from .common import *       # noqa: F401,F403
from .progress import *     # noqa: F401,F403
from .schedule import *     # noqa: F401,F403
from .sessions import *     # noqa: F401,F403
from .settings import *     # noqa: F401,F403
from .suggestions import *  # noqa: F401,F403
