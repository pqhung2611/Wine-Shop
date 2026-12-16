# Wine Shop backend (Django + DRF)

Implements all 52 tables from `../docs/database/database_v1.md`
(table names preserved via `db_table`), public catalog/order API, session
auth with lockout, and staff admin operations (orders, inventory,
purchases, adjustments, sales report).

## Setup

```bash
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env   # fill SECRET_KEY etc.; USE_SQLITE=1 for local dev
.venv/bin/python manage.py migrate
.venv/bin/python manage.py seed_initial_data
.venv/bin/python manage.py createsuperuser
.venv/bin/python manage.py runserver
```

Production: set `DJANGO_SETTINGS_MODULE=config.settings.production` and
provide `SECRET_KEY`, `ALLOWED_HOSTS`, `DB_*` (PostgreSQL),
`CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS`, SMTP `EMAIL_*` and
`ORDER_NOTIFICATION_EMAILS` via the environment. Optionally set
`TURNSTILE_SECRET` to require a Cloudflare Turnstile token on order
creation. `manage.py check --deploy` should be clean.

Tests (SQLite): `.venv/bin/python manage.py test --settings=config.settings.testing`

## API (all responses `{success, message, data[, pagination|errors]}`)

Public:

- `GET /api/health/`
- `GET /api/categories/` · `GET /api/brands/`
- `GET /api/products/` (`?category=&brand=&search=&featured=1`) — active
  products only, with variants + images; `GET /api/products/<slug>/`
- `POST /api/orders/` — body: `customer_name`, `customer_phone`,
  `shipping_address`, optional receiver/email/note, `items:
  [{product_variant_id, quantity}]`, hidden honeypot field `website`
  (must stay empty), optional `captcha_token`. Prices/totals are always
  computed server-side; client-sent prices are ignored. Creates/finds the
  customer by phone, order status `NEW`, source `WEBSITE`, emails
  `ORDER_NOTIFICATION_EMAILS`.

Auth (session cookie; send `X-CSRFToken` from login/me/csrf response):

- `GET /api/auth/csrf/` · `POST /api/auth/login/` · `POST /api/auth/logout/`
  · `GET /api/auth/me/` — failed logins increment
  `users.failed_login_attempt`, lock the account after
  `LOGIN_MAX_FAILED_ATTEMPTS` for `LOGIN_LOCKOUT_MINUTES`, and are recorded
  in `login_histories`.

Staff only (authenticated active staff account):

- `GET /api/admin/orders/` (`?status=&search=`) ·
  `GET|PATCH /api/admin/orders/<id>/` (`status_code`, `internal_note`,
  `delivery_date`, staff ids)
- `GET /api/admin/inventory/` (`?warehouse_id=&low_stock=1`)
- `POST /api/admin/purchases/` — creates purchase + items, increases
  stock, writes inventory ledger (`GET` lists purchases)
- `POST /api/admin/inventory/adjustments/` — set actual quantities,
  writes adjustment + ledger (`GET` lists adjustments)
- `GET /api/admin/reports/sales/?period=day|month[&date=YYYY-MM-DD]`,
  `quantity-by-month/?year=`, `revenue-by-year/`, `inventory-value/`,
  `staff-money/`, `money-bag/` (see `../docs/excel-mapping.md`)
- `GET|POST /api/admin/transfers/` — chia hàng between the 3 per-person
  warehouses (Hùng Lê / Quang Hùng / Tiến Phát), stock + ledger
- `GET /api/admin/customers/?search=<phone>`,
  `POST /api/admin/customers/<id>/redeem-points/` — loyalty points
  (1 point / `LOYALTY_POINTS_VND_PER_POINT` VND, default 10,000)
- `GET|POST /api/admin/money-bag/transactions/` — CAPITAL / WITHDRAWAL /
  FUND_TRANSFER (chuyển quỹ)
- Order PATCH also accepts Excel flags `chot_don` / `da_giao` /
  `da_chuyen_quy`, `cash_holder_id`, `shipping_fee`; purchase POST/PATCH
  accepts `batch_code`, per-item `discount_amount`, `da_chuyen_lai`
- `GET /api/schema/` · `GET /api/docs/` (OpenAPI, staff only)

## Notes / caveats

- Seed loads the real HoLe menu (6 categories, 34 products, 38 variants,
  Combo/Gift Box components in `combo_items`, shop phones/slogan/promo/
  shipping/18+ settings) with real VND prices; product image URLs are
  still empty placeholders. Reseeding upgrades old 0 VND placeholder
  prices to menu prices but never overwrites a price edited in admin.
- No default user/password is seeded; use `createsuperuser` (provisions an
  OWNER staff record). `users.is_staff`/`is_superuser` are properties
  derived from the linked staff position — the design has no such columns.
- Public orders do not decrement stock or check availability; stock moves
  via purchases/adjustments (sale/transfer deduction is future work).
- Excel operations added documented deviations from the 52-table design
  (`orders.cash_remitted_at`, loyalty points columns, purchase
  batch/discount/cash-returned columns, `money_bag_transactions` table);
  see `../docs/excel-mapping.md`. Seed creates the 3 staff records +
  per-person warehouses but no login accounts/passwords.
- The skeleton's `dashboard` app had no tables and was rationalized away;
  reporting is served from `api/`. Empty `config/settings/component/`
  placeholders were removed — `config/settings/base.py` is the single
  env-driven settings source.
