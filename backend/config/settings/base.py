"""Base Django settings — everything environment-driven.

Copy ``backend/.env.example`` to ``backend/.env`` for local development.
In production (DEBUG off) SECRET_KEY and the PostgreSQL settings are
required; there is intentionally no hardcoded secret fallback.  With
DEBUG on and no SECRET_KEY set, an ephemeral per-process key is generated
(sessions/reset links simply do not survive a restart).

Set ``USE_SQLITE=1`` for tests / quick local runs without PostgreSQL.
"""

import secrets
from pathlib import Path

from decouple import Csv, Config, RepositoryEmpty, RepositoryEnv
from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent.parent

# decouple reads os.environ first, then backend/.env when it exists.
_env_file = BASE_DIR / ".env"
config = Config(RepositoryEnv(_env_file) if _env_file.exists() else RepositoryEmpty())

DEBUG = config("DEBUG", default=False, cast=bool)

SECRET_KEY = config("SECRET_KEY", default="")
if not SECRET_KEY:
    if DEBUG:
        SECRET_KEY = secrets.token_urlsafe(50)
    else:
        raise ImproperlyConfigured(
            "SECRET_KEY environment variable is required when DEBUG is off."
        )

ALLOWED_HOSTS = config(
    "ALLOWED_HOSTS",
    default="localhost,127.0.0.1" if DEBUG else "",
    cast=Csv(),
)

# ---------------------------------------------------------------------------
# Applications
# ---------------------------------------------------------------------------
# The skeleton referenced a "dashboard" app with no tables in
# docs/database/database_v1.md; it is rationalized away (sales reporting is
# served from api/).  All other referenced apps exist under apps/.
INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    # Third party
    "rest_framework",
    "corsheaders",
    "drf_spectacular",
    # Local — order matters only for admin/menu cosmetics; FK references are
    # lazy strings so cross-app relations do not create import cycles.
    "apps.catalog",
    "apps.customer",
    "apps.staff",
    "apps.users",
    "apps.warehouse",
    "apps.inventory",
    "apps.orders",
    "apps.purchase",
    "apps.combo",
    "apps.transfer",
    "apps.system",
    "apps.audit",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

# ---------------------------------------------------------------------------
# Database — PostgreSQL by default, SQLite opt-in for tests/dev
# ---------------------------------------------------------------------------
if config("USE_SQLITE", default=False, cast=bool):
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": config("SQLITE_PATH", default=str(BASE_DIR / "db.sqlite3")),
        }
    }
else:
    _db = {key: config(key, default="") for key in
           ("DB_NAME", "DB_USER", "DB_PASSWORD", "DB_HOST")}
    _missing = [k for k, v in _db.items() if not v]
    if _missing:
        raise ImproperlyConfigured(
            "Missing database environment variables: "
            + ", ".join(_missing)
            + " (or set USE_SQLITE=1 for tests/local dev)."
        )
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": _db["DB_NAME"],
            "USER": _db["DB_USER"],
            "PASSWORD": _db["DB_PASSWORD"],
            "HOST": _db["DB_HOST"],
            "PORT": config("DB_PORT", default="5432"),
            "CONN_MAX_AGE": config("DB_CONN_MAX_AGE", default=60, cast=int),
            "OPTIONS": {
                "sslmode": config("DB_SSLMODE", default="prefer"),
            },
        }
    }

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------
AUTH_USER_MODEL = "users.User"
AUTHENTICATION_BACKENDS = ["django.contrib.auth.backends.ModelBackend"]

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
        "OPTIONS": {"min_length": 12},
    },
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

# Login lockout (enforced in api.views using users.failed_login_attempt /
# locked_until plus login_histories rows).
LOGIN_MAX_FAILED_ATTEMPTS = config("LOGIN_MAX_FAILED_ATTEMPTS", default=5, cast=int)
LOGIN_LOCKOUT_MINUTES = config("LOGIN_LOCKOUT_MINUTES", default=15, cast=int)

SESSION_COOKIE_AGE = config("SESSION_COOKIE_AGE", default=60 * 60 * 12, cast=int)
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = config("SESSION_COOKIE_SAMESITE", default="Lax")
CSRF_COOKIE_SAMESITE = config("CSRF_COOKIE_SAMESITE", default="Lax")
# CSRF cookie must stay readable by the SPA so it can send X-CSRFToken.
CSRF_COOKIE_HTTPONLY = False

# ---------------------------------------------------------------------------
# CORS / CSRF — explicit whitelists only, never allow-all
# ---------------------------------------------------------------------------
_default_origins = "http://localhost:3000,http://127.0.0.1:3000"
CORS_ALLOWED_ORIGINS = config("CORS_ALLOWED_ORIGINS", default=_default_origins, cast=Csv())
CORS_ALLOW_CREDENTIALS = True  # session-cookie auth from the frontend origin
CSRF_TRUSTED_ORIGINS = config("CSRF_TRUSTED_ORIGINS", default=_default_origins, cast=Csv())

# ---------------------------------------------------------------------------
# Security headers / transport (production defaults, relaxed by DEBUG)
# ---------------------------------------------------------------------------
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"
SECURE_CROSS_ORIGIN_OPENER_POLICY = "same-origin"

SESSION_COOKIE_SECURE = config("SESSION_COOKIE_SECURE", default=not DEBUG, cast=bool)
CSRF_COOKIE_SECURE = config("CSRF_COOKIE_SECURE", default=not DEBUG, cast=bool)
SECURE_SSL_REDIRECT = config("SECURE_SSL_REDIRECT", default=not DEBUG, cast=bool)
SECURE_HSTS_SECONDS = config(
    "SECURE_HSTS_SECONDS", default=0 if DEBUG else 31536000, cast=int
)
SECURE_HSTS_INCLUDE_SUBDOMAINS = config(
    "SECURE_HSTS_INCLUDE_SUBDOMAINS", default=not DEBUG, cast=bool
)
SECURE_HSTS_PRELOAD = config("SECURE_HSTS_PRELOAD", default=not DEBUG, cast=bool)
if config("TRUST_PROXY_SSL_HEADER", default=False, cast=bool):
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

DATA_UPLOAD_MAX_MEMORY_SIZE = config(
    "DATA_UPLOAD_MAX_MEMORY_SIZE", default=5 * 1024 * 1024, cast=int
)

# ---------------------------------------------------------------------------
# DRF
# ---------------------------------------------------------------------------
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework.authentication.SessionAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    "DEFAULT_PAGINATION_CLASS": "shared.pagination.pagination.StandardPagination",
    "PAGE_SIZE": 20,
    "EXCEPTION_HANDLER": "shared.exceptions.handlers.custom_exception_handler",
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_THROTTLE_CLASSES": [
        "rest_framework.throttling.AnonRateThrottle",
        "rest_framework.throttling.UserRateThrottle",
        "rest_framework.throttling.ScopedRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "anon": config("THROTTLE_ANON", default="300/hour"),
        "user": config("THROTTLE_USER", default="2000/hour"),
        "login": config("THROTTLE_LOGIN", default="20/minute"),
        "order_create": config("THROTTLE_ORDER_CREATE", default="30/hour"),
    },
}

SPECTACULAR_SETTINGS = {
    "TITLE": "HoLe The Spirits API",
    "DESCRIPTION": "Wine shop catalog, public ordering and staff admin API.",
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
}

CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "wine-shop",
    }
}

# ---------------------------------------------------------------------------
# Email — console in dev, SMTP via env in production
# ---------------------------------------------------------------------------
EMAIL_BACKEND = config(
    "EMAIL_BACKEND",
    default=(
        "django.core.mail.backends.console.EmailBackend"
        if DEBUG
        else "django.core.mail.backends.smtp.EmailBackend"
    ),
)
EMAIL_HOST = config("EMAIL_HOST", default="localhost")
EMAIL_PORT = config("EMAIL_PORT", default=587, cast=int)
EMAIL_HOST_USER = config("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = config("EMAIL_HOST_PASSWORD", default="")
EMAIL_USE_TLS = config("EMAIL_USE_TLS", default=True, cast=bool)
EMAIL_USE_SSL = config("EMAIL_USE_SSL", default=False, cast=bool)
EMAIL_TIMEOUT = config("EMAIL_TIMEOUT", default=10, cast=int)
DEFAULT_FROM_EMAIL = config("DEFAULT_FROM_EMAIL", default="no-reply@localhost")
SERVER_EMAIL = DEFAULT_FROM_EMAIL
# Recipients notified on every new public order (comma-separated).
ORDER_NOTIFICATION_EMAILS = config("ORDER_NOTIFICATION_EMAILS", default="", cast=Csv())

# Loyalty points: 1 point per this many VND of line subtotal (Excel ops).
LOYALTY_POINTS_VND_PER_POINT = config(
    "LOYALTY_POINTS_VND_PER_POINT", default=10000, cast=int)
# Customer tier thresholds (SystemSetting rows of the same keys,
# editable via /api/admin/customers/tier-settings/, win over these).
CUSTOMER_TIER_QUEN_MIN_COMPLETED_ORDERS = config(
    "CUSTOMER_TIER_QUEN_MIN_COMPLETED_ORDERS", default=2, cast=int)
CUSTOMER_TIER_VIP_MIN_COMPLETED_ORDERS = config(
    "CUSTOMER_TIER_VIP_MIN_COMPLETED_ORDERS", default=5, cast=int)
CUSTOMER_TIER_VIP_MIN_PRODUCT_TOTAL = config(
    "CUSTOMER_TIER_VIP_MIN_PRODUCT_TOTAL", default=5000000, cast=int)

# Cloudflare Turnstile: when a secret is configured, public order creation
# requires a valid captcha token; unset means the hook is disabled.
TURNSTILE_SECRET = config("TURNSTILE_SECRET", default="")
TURNSTILE_VERIFY_URL = config(
    "TURNSTILE_VERIFY_URL",
    default="https://challenges.cloudflare.com/turnstile/v0/siteverify",
)

# ---------------------------------------------------------------------------
# I18N / static / media / logging
# ---------------------------------------------------------------------------
LANGUAGE_CODE = config("LANGUAGE_CODE", default="vi")
TIME_ZONE = config("TIME_ZONE", default="Asia/Ho_Chi_Minh")
USE_I18N = True
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "/media/"
MEDIA_ROOT = BASE_DIR / "media"

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "simple": {"format": "%(levelname)s %(name)s %(message)s"},
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "formatter": "simple"},
    },
    "root": {"handlers": ["console"], "level": config("LOG_LEVEL", default="INFO")},
    "loggers": {
        "django.security": {"handlers": ["console"], "level": "WARNING", "propagate": False},
    },
}
