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

List endpoints also expose the flat contract at top level —
`{count, page, page_size, results}` — with `data` == `results` and
`pagination: {count, total_records, page, page_size, total_pages,
has_next, has_previous}` for older frontends. Detail endpoints return
the object in `data` (frontend must unwrap the envelope).

Server-side list querying (admin orders/purchases/transfers/inventory/
products/bundles, public products): `?page=&page_size=` (max 100),
`?q=` search, `?status=CODE,CODE`, `?date_from=&date_to=` (inclusive,
`from`/`to` aliases), `?staff_id=`/`?person_id=`/`?staff=`/`?person=`
(id or name), `?product_id=`/`?variant_id=`/`?sku=`,
`?sort=-field,field` (whitelisted per endpoint, unknown -> 400).

Public:

- `GET /api/health/`
- `GET /api/categories/` · `GET /api/brands/`
- `GET /api/products/` (`?category=&brand=&q=&featured=1&is_bundle=`) —
  active products only, with variants + images; category filter
  includes child categories. Product shape: flat `category_code/name`
  plus nested `category {id,code,name,slug,parent_id}` / `brand {...}`,
  `is_bundle`, `price`/`min_price`/`max_price`, `image_url`,
  `components[]`; each variant has `components[]`,
  `available_quantity`, `in_stock`, `is_track_inventory`.
  `GET /api/products/<slug>/` — same shape for one product.
- `POST /api/orders/` — body: `customer_name`, `customer_phone`,
  `shipping_address`, optional receiver/email/note, `items:
  [{product_variant_id, quantity}]`, hidden honeypot field `website`
  (must stay empty), optional `captcha_token`. Prices/totals are always
  computed server-side; client-sent prices are ignored. Creates/finds the
  customer by phone, order status `NEW`, source `WEBSITE`, emails
  `ORDER_NOTIFICATION_EMAILS`. Stock is deducted at order creation
  (bundle lines deduct their components; a single warehouse covering
  everything wins — default warehouse first — otherwise the allocation
  splits across warehouses; insufficient total -> 400 with
  `errors.insufficient_stock[]` and no order is created). Response
  adds `stock_allocations[]`; bundle order items carry a component
  snapshot in `note`. Cancelling/returning an order restocks it,
  reopening deducts again.

Auth (session cookie; send `X-CSRFToken` from login/me/csrf response):

- `GET /api/auth/csrf/` · `POST /api/auth/login/` · `POST /api/auth/logout/`
  · `GET /api/auth/me/` — failed logins increment
  `users.failed_login_attempt`, lock the account after
  `LOGIN_MAX_FAILED_ATTEMPTS` for `LOGIN_LOCKOUT_MINUTES`, and are recorded
  in `login_histories`.

Staff only (authenticated active staff account):

- `GET /api/admin/overview/` (alias `/api/admin/dashboard/`) — counts,
  revenue (today/month/year/total, optional `date_from/date_to` range),
  orders by status, low stock, inventory totals per warehouse,
  money bag, recent orders
- `GET|POST /api/admin/bundles/`, `GET|PATCH|DELETE
  /api/admin/bundles/<id>/`, `POST /api/admin/bundles/<id>/images/` —
  combo/gift-box CRUD. Fields: `name`, `slug`, `category`
  (`combo`|`gift-box`), `description`, `image_url` or multipart
  `image`, `price`, `is_active`, `sort_order`,
  `components: [{variant_id, quantity}]` (required on create,
  full-replace on PATCH; components may not themselves be bundles).
  Delete is soft. Bundles are `Product.is_bundle=True` with an
  untracked variant and no stock of their own.
- `GET /api/admin/orders/` · `GET|PATCH /api/admin/orders/<id>/`
  (`status_code`, `internal_note`, `delivery_date`, staff ids)
- `GET /api/admin/inventory/` (`?warehouse_id=&low_stock=1&in_stock=`,
  bundles excluded unless `include_bundles=1`)
- `POST /api/admin/purchases/` — creates purchase + items, increases
  stock, writes inventory ledger (`GET` lists purchases)
- `POST /api/admin/inventory/adjustments/` — set actual quantities,
  writes adjustment + ledger (`GET` lists adjustments)
- `GET /api/admin/reports/sales/?period=day|month[&date=YYYY-MM-DD]`,
  `quantity-by-month/?year=`, `revenue-by-year/`, `inventory-value/`,
  `staff-money/`, `money-bag/` (see `../docs/excel-mapping.md`)
- `GET|POST /api/admin/transfers/` — chia hàng between the 3 per-person
  warehouses (Hùng Lê / Quang Hùng / Tiến Phát), stock + ledger
- Customers: `GET|POST /api/admin/customers/` (`?search=&tier=MOI|QUEN|VIP|GUEST
  &include_guest_summary=true`), `GET|PATCH /api/admin/customers/<id>/`
  (detail stats/top products/points history/orders; PATCH
  `note`/`offer_note`/`phone`/`contacts`), `POST .../<id>/merge/`
  `{source_id}`, `POST .../<id>/assign-guest-orders/` `{order_ids}`,
  `GET|POST /api/admin/customers/guest-orders/`,
  `GET|PATCH /api/admin/customers/tier-settings/`,
  `POST .../<id>/redeem-points/`. Identity on order create (public +
  admin/store): `customer_id` OR `customer_phone` OR
  `contact_platform`+`contact_handle` (FACEBOOK/TIKTOK/ZALO,
  normalised) resolve-or-create a profile; none = guest order
  (`customer=null`, no points). `Customer.phone` is nullable, unique
  when present. Points: 1 per `LOYALTY_POINTS_VND_PER_POINT` VND
  (default 10,000) of `product_total` (shipping excluded), credited
  only on COMPLETED, reversed on leaving COMPLETED/cancel, every move
  in `loyalty_point_transactions`. Tier is computed: Quen >= 2
  completed orders, VIP >= 5 completed or >= 5,000,000 product_total
  (thresholds in `system_settings`, editable via tier-settings)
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
- Public orders (and point redemptions) deduct stock immediately and
  are rejected when total stock is insufficient — seed stock starts at
  0, so enter purchases/adjustments before taking real orders.
  Purchases/transfers of a bundle move its components; stock
  adjustments reject bundle variants (adjust components instead).
- Excel operations added documented deviations from the 52-table design
  (`orders.cash_remitted_at`, loyalty points columns, purchase
  batch/discount/cash-returned columns, `money_bag_transactions` table);
  see `../docs/excel-mapping.md`. Seed creates the 3 staff records +
  per-person warehouses but no login accounts/passwords.
- The skeleton's `dashboard` app had no tables and was rationalized away;
  reporting is served from `api/`. Empty `config/settings/component/`
  placeholders were removed — `config/settings/base.py` is the single
  env-driven settings source.
