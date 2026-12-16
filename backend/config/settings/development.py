import os

# Let base.py know this is a dev run before it evaluates DEBUG/SECRET_KEY,
# unless the environment already says otherwise.
os.environ.setdefault("DEBUG", "1")

from .base import *  # noqa: F403,E402

DEBUG = True
ALLOWED_HOSTS = ALLOWED_HOSTS or ["localhost", "127.0.0.1"]  # noqa: F405
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False
SECURE_SSL_REDIRECT = False
SECURE_HSTS_SECONDS = 0
SECURE_HSTS_INCLUDE_SUBDOMAINS = False
SECURE_HSTS_PRELOAD = False
