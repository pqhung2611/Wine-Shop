import os

# Tests run on SQLite with an ephemeral secret unless the caller provides
# real values; base.py generates a per-process key when DEBUG is on.
os.environ.setdefault("USE_SQLITE", "1")
os.environ.setdefault("DEBUG", "1")

from .base import *  # noqa: F403,E402

DEBUG = False
ALLOWED_HOSTS = ["testserver", "localhost", "127.0.0.1"]
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False
SECURE_SSL_REDIRECT = False
SECURE_HSTS_SECONDS = 0
EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]
# Keep throttling wired but effectively out of the way of the test suite;
# lockout behaviour is tested through the users fields, not the throttle.
REST_FRAMEWORK = {  # noqa: F405
    **REST_FRAMEWORK,  # noqa: F405
    "DEFAULT_THROTTLE_RATES": {
        "anon": "10000/hour",
        "user": "10000/hour",
        "login": "10000/minute",
        "order_create": "10000/hour",
    },
}
