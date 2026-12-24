# -*- coding: utf-8 -*-
"""Vercel Python WSGI entrypoint."""

import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent / "immeuble"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from wsgi_app import make_application  # noqa: E402

app = make_application()
application = app
