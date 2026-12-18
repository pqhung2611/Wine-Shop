# Excel operations → database mapping

Mapping for the real operations workbook **“Dự án Jagermeister 2.0”** onto
the Django schema (`docs/database/database_v1.md`, 52 tables, plus the
documented deviations below).

> **Security:** the workbook contains a sheet with account credentials.
> That sheet must **never** be read into code, logs, commits, seed data or
> import files, and its contents are not reproduced here. Staff logins are
> created separately via `manage.py createsuperuser` / Django admin with
> fresh passwords. Rotate any credential that was shared in a spreadsheet.

## Workbook sheet inventory (cleaned copy, headers only)

Verified from the cleaned workbook's sheet names + header row only
(13 business sheets; the sensitive sheet was removed before sharing).
The workbook itself contains customer data: it must not be copied into
this repo or committed.

| Sheet | Headers (row 1) | Maps to |
| --- | --- | --- |
| Bán hàng Master | STT, Mã đơn, Phí ship, Giá bán, Khách hàng, Số điện thoại, Địa chỉ, Thời gian bán, CHỐT ĐƠN, ĐÃ GIAO, ĐÃ CHUYỂN QUỸ, Người cầm tiền, Người giao hàng, Điểm, Đợt, Ghi chú | `orders` header + flags + `batch_code` (Đợt) + points total |
| Bán hàng | STT, Mã đơn, Tên sản phẩm, Số lượng, Đơn giá, Giảm giá, Giá bán, Tích điểm, Khách hàng, Số điện thoại, Thời gian bán, Người giao hàng, Đợt, Ghi chú | `order_items` lines (join Master on Mã đơn) |
| Nhập hàng | STT, Tên sản phẩm, Số lượng, Đơn vị, Đơn giá, Giảm giá, Giá nhập, Nhà cung cấp, Thời gian, Đã chuyển lại, Người nhập, Đợt, Ghi chú | `purchases` + `purchase_items` |
| Chia hàng | STT, Tên sản phẩm, Số lượng, Thời gian, Người được chia, Người chia, Ghi chú | `transfers`: Người chia → source person warehouse, Người được chia → destination (API accepts `from_staff_id`/`to_staff_id`) |
| Tồn kho | STT, Tên sản phẩm, Hùng Lê, Quang Hùng, Tiến Phát, Số lượng tồn kho hiện tại, Số lượng bán (Từ 30/11), Số lượng nhập (Từ 30/11), Lệch, Note, Image, Mã Sản Phẩm | `warehouse_inventory` per person warehouse; Lệch → `stock_adjustments` |
| Thống kê số lượng bán theo thán[g] | STT, Tháng, then one column per product (Jager 20/200/700/1000ml, Vòi rót Đen/Bạc/Vàng, Ly Jager, Hộp quà Jager, Ly rock, Jack Daniel No7) | `GET /api/admin/reports/quantity-by-month/` (long format rows) |
| Doanh thu dự kiến | Cột/Dòng, Tồn kho, Giá nhập, Tổng nhập, Giá bán, Tổng bán, Lời | `GET /api/admin/reports/inventory-value/` |
| Doanh Thu theo năm | STT, Tổng Số Tiền Bán, Tổng Số Tiền Nhập, Tiền Lời, Năm | `GET /api/admin/reports/revenue-by-year/` (`revenue`, `purchases_total`, `profit = revenue − purchases_total`) |
| Danh sách sản phẩm | STT, Mã Sản Phẩm, Tên Sản Phẩm, Giá Bán, Mô Tả | `products`/`product_variants` code, name, `sale_price`, description |
| Tính tiền mỗi đợt | (layout sheet, no row-1 header) | Per-batch money: filter orders/purchases by `batch_code`, `staff-money` report |
| Tích điểm | (layout sheet, no row-1 header) | `customers.loyalty_points` + `order_items.points_earned` |
| Menu hộp quà | (layout sheet, no row-1 header) | Gift Box products + `combo_items` (seeded from menu) |
| Menu + Combo | MENU (title layout) | Categories/products/combos (seeded from menu) |


## People & stock ownership

| Excel concept | Database |
| --- | --- |
| 3 staff: Hùng Lê, Quang Hùng, Tiến Phát | `staffs` (`EMP-HUNG-LE`, `EMP-QUANG-HUNG`, `EMP-TIEN-PHAT`), seeded as records only — no login/password seeded |
| Stock held by each person | One warehouse per staff: `warehouses` `WH-HUNG-LE` / `WH-QUANG-HUNG` / `WH-TIEN-PHAT`, linked by `manager_staff_id`; `staffs.default_warehouse_id` points back |
| Current stock per person/product | `warehouse_inventory` (unique warehouse + variant) |
| Chia hàng (split/transfer stock between people) | `transfers` + `transfer_items`; completing a transfer writes `inventory_transactions` (type `TRANSFER`) + `inventory_transaction_items` (`OUT` of source, `IN` to destination). API: `GET/POST /api/admin/transfers/`, `GET /api/admin/transfers/<id>/` |

The old single default warehouse `WH001` is retired by the seed only when
it holds no stock and has no purchase/transfer history.

## Sales Master → orders

| Excel column/flag | Database / API |
| --- | --- |
| Order number `SOxxx` | `orders.order_no` (generated `SO000001`, unique) |
| Customer / phone / address / time | `customers` (found/created by normalized `phone`) + snapshots `orders.customer_name`, `customer_phone`, `shipping_receiver_*`, `shipping_address`, `order_date` |
| Product, qty, unit price, discount | `order_items` (`product_variant_id`, `quantity`, `unit_price`, `discount_amount`, `subtotal`, SKU/name snapshots). Public orders always price server-side |
| Shipping fee, sale total | `orders.shipping_fee`, `product_subtotal`, `discount_amount`, `product_total`, `order_total` (admin can PATCH `shipping_fee`; total recomputes) |
| **CHỐT ĐƠN** | `order_statuses.code = CONFIRMED` (flag `chot_don`/`is_confirmed` in API; true for CONFIRMED→COMPLETED) |
| **ĐÃ GIAO** | `order_statuses.code = DELIVERED`/`COMPLETED` + `delivery_date` (flag `da_giao`/`is_delivered`) |
| **ĐÃ CHUYỂN QUỸ** | `orders.cash_remitted_at` *(deviation, see below)* — independent of status (flag `da_chuyen_quy`/`is_cash_remitted`) |
| Người cầm tiền (cash holder) | `orders.cash_collector_staff_id` (API alias `cash_holder_id`) |
| Delivery staff / sale staff | `orders.delivery_staff_id`, `orders.sale_staff_id` |
| Points earned (per line) | `order_items.points_earned` *(deviation)*; balance `customers.loyalty_points` *(deviation)* |

API: `GET /api/admin/orders/`, `GET|PATCH /api/admin/orders/<id>/`
accepts `status_code`, the three flags under either naming,
`cash_holder_id`, `delivery_staff_id`, `sale_staff_id`, `shipping_fee`,
`internal_note`, `delivery_date`. Response exposes `flags
{chot_don, da_giao, da_chuyen_quy}`, `cash_holder_id`, `points_earned`.

## Purchases (nhập hàng) → purchases

| Excel column/flag | Database / API |
| --- | --- |
| Product, qty, unit | `purchase_items.product_variant_id`, `quantity`; unit via `product_variants.unit_id` |
| Unit cost / import price, discount | `purchase_items.unit_cost`, `discount_amount` *(deviation)*; `subtotal = qty × unit_cost − discount` (net) |
| Supplier, time | `suppliers` + `purchases.supplier_id`/snapshot, `purchase_date`, `received_date` |
| Importer staff, warehouse (whose stock) | `purchases.purchase_staff_id`, `warehouse_id` (person warehouse) |
| Batch / đợt | `purchases.batch_code` *(deviation)*, filter `?batch_code=` |
| **Đã chuyển lại** flag | `purchases.cash_returned_at` *(deviation)*, API flag `is_cash_returned`/`da_chuyen_lai` |
| Stock effect | `warehouse_inventory` increase + ledger type `PURCHASE`, movement `IN` |

API: `GET|POST /api/admin/purchases/` (items accept `discount_amount`;
header accepts `batch_code`/`batch`, `purchase_staff_id`,
`da_chuyen_lai`), `GET|PATCH /api/admin/purchases/<id>/`.

## Money Bag, chuyển quỹ, loyalty points

| Excel concept | Database / API |
| --- | --- |
| Money Bag capital (vốn) / withdrawals (rút) | `money_bag_transactions` *(extra table, deviation)* type `CAPITAL` / `WITHDRAWAL` |
| Chuyển quỹ between people / nộp quỹ | `money_bag_transactions` type `FUND_TRANSFER`, `from_staff_id` → `to_staff_id` (`to_staff` null = into the Money Bag). Order-level remittance is `orders.cash_remitted_at` |
| Money Bag balance | `capital + fund_received − withdrawals` via `GET /api/admin/reports/money-bag/` |
| Loyalty points: earn | 1 point per `LOYALTY_POINTS_VND_PER_POINT` VND (default 10,000; env + `system_settings`) of `product_total` (shipping excluded), credited to `customers.loyalty_points` **only when the order reaches COMPLETED**, reversed by the exact credited amount (`orders.loyalty_points_awarded`) on leaving COMPLETED/cancel. Every earn/reverse/redeem writes `loyalty_point_transactions`. Guest orders (`customer_id` null) earn nothing until assigned to a customer. Identity: phone (nullable, unique when present) OR Facebook/TikTok/Zalo `customer_contacts` (normalised handle) OR explicit `customer_id`; tier Mới/Quen/VIP is computed from completed orders/product_total with `system_settings` thresholds |
| Redeem points for product | `POST /api/admin/customers/<id>/redeem-points/` `{points, product_variant_id?, quantity?}` deducts balance, optionally creates a 0-total redemption order, writes `audit_logs` (`POINTS_REDEEMED`/`POINTS_REVERSED`). `GET /api/admin/customers/?search=<phone>` |

## Reports API

| Report | Endpoint |
| --- | --- |
| Sales by day/month (totals, by product, by status) | `GET /api/admin/reports/sales/?period=day\|month[&date=]` |
| Quantity sold by month by product | `GET /api/admin/reports/quantity-by-month/?year=YYYY` |
| Revenue by year | `GET /api/admin/reports/revenue-by-year/` |
| Expected revenue from inventory (cost / sale / profit per warehouse+SKU and totals) | `GET /api/admin/reports/inventory-value/[?warehouse_id=]` — uses variant `cost_price` (null = 0 until costs are maintained) and `sale_price` |
| Per-person money: cash held (delivered, not yet chuyển quỹ), cash remitted, purchases, sales revenue, estimated gross profit, fund transfers in/out, delivered/cash-held order counts | `GET /api/admin/reports/staff-money/[?from=&to=]` (includes Money Bag summary) |
| Money Bag capital/withdrawals/balance | `GET /api/admin/reports/money-bag/[?from=&to=]`, transactions `GET|POST /api/admin/money-bag/transactions/` |

Cancelled/returned orders are excluded from sales reports. Gross profit
is an estimate: revenue minus `quantity × product_variants.cost_price`.

## Deviations from the 52-table design

The design has no columns for independent cash/points/batch flags or for
Money Bag transaction history; encoding them in `internal_note`/settings
would make reports unqueryable, so the following were added via
migrations and are the **only** deviations:

1. `orders.cash_remitted_at` — ĐÃ CHUYỂN QUỸ timestamp;
   `orders.batch_code` — Đợt (sales batch, mirrors `purchases.batch_code`).
2. `order_items.points_earned`, `customers.loyalty_points`,
   `customers.offer_note`, `orders.loyalty_points_awarded`,
   `customer_contacts.normalized_value`, and the
   `loyalty_point_transactions` ledger table — loyalty/customer identity.
   `customers.phone` and `orders.customer_id` are nullable
   (contact-only profiles / guest orders).
3. `purchases.batch_code`, `purchases.cash_returned_at`,
   `purchase_items.discount_amount` — đợt / đã chuyển lại / discount.
4. New table `money_bag_transactions` (53rd table) — capital,
   withdrawals, fund transfers.

Everything else (statuses, staff FKs, transfers, ledger, settings,
audit log) uses the original 52 tables as designed.

## Old-data import plan (no credentials)

1. **Export** each operational sheet (Sales Master, purchases, chia hàng,
   Money Bag, customers/points) to CSV separately. Do **not** export or
   open the credentials sheet; exclude it from every file that leaves the
   workbook.
2. **Clean**: normalize phones to digits (keep leading `0`), parse dates
   as Asia/Ho_Chi_Minh, strip thousand separators/`K` suffixes in money,
   map free-text product names to variant SKUs with a reviewed mapping
   table (unmapped rows are reported, never guessed), map staff names to
   the 3 seeded staff codes and their warehouses.
3. **Import order**: customers (by phone, opening `loyalty_points`) →
   purchases + items (stock + ledger, `batch_code`, discount,
   `cash_returned_at`) → transfers (chia hàng, stock + ledger) → orders
   + items (preserve `SOxxx` numbers, statuses from CHỐT ĐƠN/ĐÃ GIAO,
   `cash_remitted_at` from ĐÃ CHUYỂN QUỸ, cash holder/delivery/sale
   staff, points, `batch_code` from Đợt) → Money Bag transactions.
   Sheet order: Danh sách sản phẩm → Nhập hàng → Chia hàng →
   Bán hàng Master + Bán hàng (join on Mã đơn) → Tích điểm opening
   balances → Tồn kho reconciliation (Lệch as stock adjustments).
4. **Idempotency**: key on `order_no` / `purchase_no` / transfer
   reference + date; re-running an import updates/skips instead of
   duplicating. Run inside a transaction with a `--dry-run` report first
   (row counts, totals per sheet vs DB, unmatched products/phones).
5. **Reconcile** before go-live: stock per person vs sheet, cash held per
   person, Money Bag balance, points balances, revenue by month/year.
   Keep the workbook read-only as the archive; new operations go through
   the API/admin only.
