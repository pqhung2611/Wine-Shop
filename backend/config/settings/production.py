import os

# Force production posture before base.py reads the environment.
os.environ["DEBUG"] = "0"

from .base import *  # noqa: F403,E402

DEBUG = False
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
SECURE_SSL_REDIRECT = True
if not SECURE_HSTS_SECONDS:  # noqa: F405
    SECURE_HSTS_SECONDS = 31536000
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
