import os

# Let base.py know this is a dev run before it evaluates DEBUG/SECRET_KEY,
# unless the environment already says otherwise.
os.environ.setdefault("DEBUG", "1")

from .base import *  # noqa: F403,E402

DEBUG = True
ALLOWED_HOSTS = ALLOWED_HOSTS or ["localhost", "127.0.0.1"]  # noqa: F405
# Dev only: the Next.js frontend may run on any localhost port
# (3000 busy -> 3001...). Without this the browser blocks API calls
# and the storefront silently falls back to sample data. Production
# keeps the explicit CORS_ALLOWED_ORIGINS whitelist from base.py.
CORS_ALLOWED_ORIGIN_REGEXES = [
    r"^http://(localhost|127\.0\.0\.1)(:\d+)?$",
]
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False
SECURE_SSL_REDIRECT = False
SECURE_HSTS_SECONDS = 0
SECURE_HSTS_INCLUDE_SUBDOMAINS = False
SECURE_HSTS_PRELOAD = False
