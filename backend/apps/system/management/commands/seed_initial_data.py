"""Idempotent seed: lookups, settings, warehouse, real HoLe menu.

Safe to re-run:
- Lookups/categories/brands/shop-info settings are update_or_create by code.
- Menu products/variants are get_or_create by code/SKU; a variant whose
  price is still the old 0 VND placeholder (or empty) is updated to the
  real menu price, while a price edited later in admin is preserved.
- Combo/Gift Box/Starter Pack are bundles (Product.is_bundle=True,
  variant is_track_inventory=False, no warehouse stock rows);
  their components are linked via combo_items and orders deduct
  component stock.
- No user/staff account or password is seeded; use ``createsuperuser``.
Product images are empty placeholders until real image URLs are set.
"""

from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.catalog.models import (
    Brand, Category, Country, ImageType, Product, ProductImage,
    ProductStatus, ProductType, ProductVariant, Recipe, Unit,
)
from apps.combo.models import ComboItem
from apps.customer.models import (
    AddressType, ContactPlatform, CustomerSource, CustomerType, Gender,
)
from apps.inventory.models import (
    AdjustmentReason, InventoryMovement, InventoryTransactionType,
)
from apps.orders.models import OrderSource, OrderStatus
from apps.purchase.models import PurchaseStatus, Supplier, SupplierType
from apps.staff.models import Staff, StaffPosition, StaffStatus, StaffType
from apps.system.models import SettingGroup, SystemModule, SystemSetting
from apps.transfer.models import TransferReason, TransferStatus
from apps.users.models import UserStatus
from apps.warehouse.models import Warehouse, WarehouseInventory

LOOKUPS = [
    (Country, [("VN", "Việt Nam"), ("DE", "Đức"), ("FR", "Pháp"),
               ("IT", "Ý"), ("GB", "Anh"), ("US", "Mỹ"), ("JP", "Nhật Bản"),
               ("AU", "Úc"), ("CL", "Chile"), ("ES", "Tây Ban Nha")]),
    (Unit, [("BOTTLE", "Chai"), ("BOX", "Thùng"), ("ML", "ml"),
            ("CASE", "Két"), ("PIECE", "Cái"), ("CAN", "Lon")]),
    (ImageType, [("MAIN", "Ảnh chính"), ("GALLERY", "Ảnh phụ"),
                 ("THUMBNAIL", "Ảnh đại diện")]),
    (ProductStatus, [("ACTIVE", "Đang bán"), ("INACTIVE", "Ngừng bán"),
                     ("OUT_OF_STOCK", "Hết hàng"),
                     ("COMING_SOON", "Sắp về hàng"), ("DRAFT", "Nháp")]),
    (ProductType, [("NORMAL", "Sản phẩm thường"), ("COMBO", "Combo"),
                   ("GIFT_BOX", "Hộp quà"), ("ACCESSORY", "Phụ kiện")]),
    (Gender, [("MALE", "Nam"), ("FEMALE", "Nữ"), ("OTHER", "Khác")]),
    (CustomerSource, [("WEBSITE", "Website"), ("FACEBOOK", "Facebook"),
                      ("ZALO", "Zalo"), ("PHONE", "Điện thoại"),
                      ("WALK_IN", "Khách tại cửa hàng"),
                      ("REFERRAL", "Giới thiệu")]),
    (CustomerType, [("RETAIL", "Khách lẻ"), ("WHOLESALE", "Khách sỉ"),
                    ("VIP", "VIP")]),
    (ContactPlatform, [("PHONE", "Điện thoại"), ("ZALO", "Zalo"),
                       ("FACEBOOK", "Facebook"), ("TIKTOK", "TikTok"),
                       ("EMAIL", "Email"),
                       ("INSTAGRAM", "Instagram")]),
    (AddressType, [("HOME", "Nhà riêng"), ("OFFICE", "Văn phòng"),
                   ("OTHER", "Khác")]),
    # Workflow: NEW -> CONFIRMED -> PREPARING -> SHIPPING -> COMPLETED
    # (+ CANCELLED). Stock deducts only on COMPLETED.
    (OrderStatus, [("NEW", "Mới"), ("CONFIRMED", "Đã xác nhận"),
                   ("PREPARING", "Chuẩn bị giao"),
                   ("SHIPPING", "Đang giao"),
                   ("COMPLETED", "Hoàn thành"),
                   ("CANCELLED", "Đã hủy")]),
    (OrderSource, [("WEBSITE", "Website"),
                   ("STORE", "Tại cửa hàng")]),
    (InventoryTransactionType,
     [("PURCHASE", "Nhập hàng"), ("SALE", "Bán hàng"),
      ("TRANSFER", "Chuyển kho"), ("ADJUSTMENT", "Điều chỉnh tồn kho"),
      ("RETURN", "Trả hàng"), ("INITIAL", "Tồn đầu kỳ")]),
    (InventoryMovement, [("IN", "Nhập kho"), ("OUT", "Xuất kho")]),
    (AdjustmentReason, [("STOCKTAKE", "Kiểm kê"), ("DAMAGE", "Hư hỏng"),
                        ("LOSS", "Thất thoát"), ("EXPIRED", "Hết hạn"),
                        ("CORRECTION", "Điều chỉnh sai sót"),
                        ("OTHER", "Khác")]),
    (SupplierType, [("DISTRIBUTOR", "Nhà phân phối"),
                    ("IMPORTER", "Nhà nhập khẩu"),
                    ("MANUFACTURER", "Nhà sản xuất"),
                    ("RETAILER", "Nhà bán lẻ"), ("OTHER", "Khác")]),
    (PurchaseStatus, [("DRAFT", "Nháp"), ("ORDERED", "Đã đặt hàng"),
                      ("RECEIVED", "Đã nhận hàng"),
                      ("COMPLETED", "Hoàn thành"), ("CANCELLED", "Đã hủy")]),
    (TransferStatus, [("DRAFT", "Nháp"), ("IN_TRANSIT", "Đang chuyển"),
                      ("COMPLETED", "Hoàn thành"), ("CANCELLED", "Đã hủy")]),
    (TransferReason, [("RESTOCK", "Bổ sung hàng"),
                      ("BALANCE", "Cân bằng tồn kho"),
                      ("RETURN", "Trả về kho"), ("OTHER", "Khác")]),
    (StaffPosition, [("OWNER", "Chủ cửa hàng"), ("ADMIN", "Quản trị"),
                     ("MANAGER", "Quản lý"), ("SALES", "Bán hàng"),
                     ("WAREHOUSE", "Kho"), ("DELIVERY", "Giao hàng")]),
    (StaffType, [("FULLTIME", "Toàn thời gian"), ("PARTTIME", "Bán thời gian"),
                 ("FREELANCER", "Cộng tác viên")]),
    (StaffStatus, [("ACTIVE", "Đang làm việc"), ("INACTIVE", "Ngừng làm"),
                   ("RESIGNED", "Đã nghỉ việc"), ("ON_LEAVE", "Đang nghỉ phép")]),
    (UserStatus, [("ACTIVE", "Hoạt động"), ("LOCKED", "Bị khóa"),
                  ("DISABLED", "Vô hiệu hóa"), ("PENDING", "Chờ kích hoạt")]),
    (SystemModule, [("DASHBOARD", "Tổng quan"), ("PRODUCT", "Sản phẩm"),
                    ("CUSTOMER", "Khách hàng"), ("ORDER", "Đơn hàng"),
                    ("PURCHASE", "Nhập hàng"), ("WAREHOUSE", "Kho"),
                    ("INVENTORY", "Tồn kho"), ("TRANSFER", "Chuyển kho"),
                    ("COMBO", "Combo"), ("STAFF", "Nhân viên"),
                    ("SYSTEM", "Hệ thống")]),
    (SettingGroup, [("GENERAL", "Chung"), ("BUSINESS", "Kinh doanh"),
                    ("INVENTORY", "Kho"), ("DOCUMENT", "Chứng từ"),
                    ("INTEGRATION", "Tích hợp")]),
]

SETTINGS = [
    # (group, key, name, value, data_type)
    ("GENERAL", "SHOP_NAME", "Tên cửa hàng", "HoLe The Spirits", "STRING"),
    ("GENERAL", "SHOP_SLOGAN", "Slogan", "Hold The Spirit, Own The Night", "STRING"),
    ("GENERAL", "SHOP_PHONES", "Số điện thoại",
     "0945.814.050,0962.894.967,0343.497.924", "STRING"),
    ("GENERAL", "SHOP_PHONE_1", "Số điện thoại 1", "0945.814.050", "STRING"),
    ("GENERAL", "SHOP_PHONE_2", "Số điện thoại 2", "0962.894.967", "STRING"),
    ("GENERAL", "SHOP_PHONE_3", "Số điện thoại 3", "0343.497.924", "STRING"),
    ("GENERAL", "AGE_RESTRICTION", "Giới hạn độ tuổi", "18+", "STRING"),
    ("GENERAL", "AGE_NOTICE", "Thông báo độ tuổi",
     "Chỉ dành cho người từ 18 tuổi trở lên (18+)", "STRING"),
    ("GENERAL", "DRINK_DRIVING_WARNING", "Cảnh báo lái xe",
     "Đã uống không lái xe", "STRING"),
    ("GENERAL", "CURRENCY", "Tiền tệ", "VND", "STRING"),
        ("BUSINESS", "FREE_SHIPPING_NOTE", "Chính sách giao hàng",
     "Free ship hỏa tốc bán kính 3km từ vòng xoay Tam Hiệp", "STRING"),
    ("BUSINESS", "DEFAULT_WAREHOUSE_CODE", "Kho mặc định", "WH-HUNG-LE", "STRING"),
    ("BUSINESS", "LOYALTY_POINTS_VND_PER_POINT", "VND cho 1 điểm tích lũy",
     "10000", "INTEGER"),
    ("BUSINESS", "CUSTOMER_TIER_QUEN_MIN_COMPLETED_ORDERS",
     "Khách Quen: số đơn hoàn thành tối thiểu", "2", "INTEGER"),
    ("BUSINESS", "CUSTOMER_TIER_VIP_MIN_COMPLETED_ORDERS",
     "Khách VIP: số đơn hoàn thành tối thiểu", "5", "INTEGER"),
    ("BUSINESS", "CUSTOMER_TIER_VIP_MIN_PRODUCT_TOTAL",
     "Khách VIP: tổng tiền sản phẩm tối thiểu", "5000000", "DECIMAL"),
    ("DOCUMENT", "ORDER_PREFIX", "Tiền tố đơn hàng", "SO", "STRING"),
    ("DOCUMENT", "PURCHASE_PREFIX", "Tiền tố phiếu nhập", "PO", "STRING"),
    ("DOCUMENT", "TRANSFER_PREFIX", "Tiền tố phiếu chuyển kho", "TF", "STRING"),
    ("DOCUMENT", "ADJUSTMENT_PREFIX", "Tiền tố phiếu điều chỉnh", "SA", "STRING"),
    ("DOCUMENT", "CUSTOMER_PREFIX", "Tiền tố khách hàng", "CUS", "STRING"),
    ("INVENTORY", "LOW_STOCK_ALERT_DEFAULT", "Ngưỡng cảnh báo tồn kho",
     "5", "INTEGER"),
]
# Shop-info values are canonical in this seed and refreshed on re-run;
# other settings are only created once so admin edits survive reseeding.
FORCE_SETTING_KEYS = {
    "SHOP_NAME", "SHOP_SLOGAN", "SHOP_PHONES", "SHOP_PHONE_1", "SHOP_PHONE_2",
    "SHOP_PHONE_3", "AGE_RESTRICTION", "AGE_NOTICE", "DRINK_DRIVING_WARNING",
    "FREE_SHIPPING_NOTE", "DEFAULT_WAREHOUSE_CODE",
}

# Excel operations: stock is held per person — one warehouse per staff,
# linked via warehouses.manager_staff (chia hàng = transfers between them).
# Staff records only; no login accounts/passwords are seeded.
STAFF_WAREHOUSES = [
    # (staff_code, full_name, warehouse_code, warehouse_name)
    ("EMP-HUNG-LE", "Hùng Lê", "WH-HUNG-LE", "Kho Hùng Lê"),
    ("EMP-QUANG-HUNG", "Quang Hùng", "WH-QUANG-HUNG", "Kho Quang Hùng"),
    ("EMP-TIEN-PHAT", "Tiến Phát", "WH-TIEN-PHAT", "Kho Tiến Phát"),
]

CATEGORIES = [
    # (code, name, slug, parent_code or None)
    ("JAGERMEISTER", "Jagermeister", "jagermeister", None),
    ("JAGER_REGULAR", "Bản thường", "jager-regular", "JAGERMEISTER"),
    ("SPECIAL", "Special", "special", "JAGERMEISTER"),
    ("COMBO", "Combo", "combo", "JAGERMEISTER"),
    ("GIFT_BOX", "Gift Box", "gift-box", "JAGERMEISTER"),
    ("ACCESSORIES", "Accessories", "accessories", "JAGERMEISTER"),
    ("GIN", "Gin", "gin", None),
    ("WHISKY", "Whisky", "whisky", None),
    ("LIQUEUR", "Cream / Liqueur", "liqueur", None),
    ("MIXER", "Mixer", "mixer", None),
    ("OTHER", "Khác", "other", None),
]

# (slug, name, description, ingredients, instructions) — get_or_create by
# slug on re-seed, so admin edits to a recipe survive.
RECIPES = [
    ("jagermeister-shot-lanh-18c", "Jagermeister Shot lạnh -18°C",
     "Cách uống nguyên bản: Jagermeister ướp thật lạnh, uống shot gọn.",
     "Jagermeister (ướp lạnh ở -18°C)\nLy shot ướp lạnh",
     "1. Để chai Jagermeister trong ngăn đá ít nhất vài giờ cho tới -18°C.\n"
     "2. Ướp lạnh ly shot.\n"
     "3. Rót đầy ly và uống ngay khi còn lạnh sâu."),
    ("jager-bomb", "Jager Bomb",
     "Jagermeister thả vào Red Bull — combo tiệc kinh điển.",
     "40ml Jagermeister\n150ml Red Bull (1 lon)\nĐá viên",
     "1. Rót Red Bull vào ly lớn, thêm đá.\n"
     "2. Rót Jagermeister vào ly shot.\n"
     "3. Thả ly shot vào ly Red Bull và uống ngay."),
    ("jager-mule", "Jager Mule",
     "Jagermeister, ginger beer và chanh — cay nồng, sảng khoái.",
     "50ml Jagermeister\n150ml ginger beer\n15ml nước cốt chanh\n"
     "Đá viên\nLát chanh hoặc gừng tươi để trang trí",
     "1. Cho đá vào ly/ly đồng (copper mug).\n"
     "2. Rót Jagermeister và nước cốt chanh.\n"
     "3. Thêm ginger beer, khuấy nhẹ và trang trí."),
    ("jager-soda-chanh", "Jagermeister Soda Chanh",
     "Jagermeister pha soda và chanh — nhẹ, dễ uống, hợp mọi buổi chill.",
     "50ml Jagermeister\n150ml soda\n15ml nước cốt chanh\n"
     "Đá viên\nLát chanh để trang trí",
     "1. Cho đá vào ly cao.\n"
     "2. Rót Jagermeister và nước cốt chanh.\n"
     "3. Thêm soda, khuấy nhẹ và trang trí lát chanh."),
]

BRANDS = {
    # code: (name, slug, country_code or None, is_featured)
    "JAGERMEISTER": ("Jagermeister", "jagermeister", "DE", True),
    "HOLE": ("HoLe The Spirits", "hole-the-spirits", None, False),
    "RED_BULL": ("Red Bull", "red-bull", None, False),
    "BAILEYS": ("Baileys", "baileys", None, False),
    "MALIBU": ("Malibu", "malibu", None, False),
    "GORDON": ("Gordon", "gordon", None, False),
    "BOMBAY": ("Bombay", "bombay", None, False),
    "JACK_DANIEL": ("Jack Daniel", "jack-daniel", None, False),
    "YEGO": ("Yego", "yego", None, False),
}

# Component SKU labels used in Combo/Gift Box descriptions.
COMPONENT_LABELS = {
    "JAGER-20": "Jagermeister 20ml",
    "JAGER-700": "Jagermeister 700ml",
    "JAGER-1000": "Jagermeister 1000ml",
    "ACC-LY-SHOT": "ly shot Jagermeister trắng",
    "ACC-LY-ROCK": "ly rock vân kim cương đế xoay",
    "ACC-VOI-VANG": "vòi rót đầu hươu (màu vàng mặc định)",
    "MIX-RED-BULL": "Red Bull",
}


def _item(category, brand, code, name, slug, variants, description=None,
          components=None, featured=False, alcohol=None, origin=None):
    """variants: [(sku, volume_ml, unit_code, price_vnd, is_default)]"""
    return {
        "category": category, "brand": brand, "code": code, "name": name,
        "slug": slug, "variants": variants, "description": description,
        "components": components or [], "featured": featured,
        "alcohol": alcohol, "origin": origin,
    }


def _single(category, brand, code, name, slug, sku, price, volume=None,
            unit="BOTTLE", components=None, description=None):
    return _item(category, brand, code, name, slug,
                 [(sku, volume, unit, price, True)],
                 description=description, components=components)


MENU = [
    # --- Jagermeister ---------------------------------------------------
    _item("JAGER_REGULAR", "JAGERMEISTER", "JAGERMEISTER", "Jagermeister",
          "jagermeister",
          [("JAGER-20", 20, "BOTTLE", 55000, False),
           ("JAGER-200-LIMITED", 200, "BOTTLE", 290000, False),
           ("JAGER-700", 700, "BOTTLE", 400000, True),
           ("JAGER-1000", 1000, "BOTTLE", 500000, False)],
          description="Jagermeister — các dung tích 20ml, 200ml, 700ml và 1000ml.",
          featured=True, alcohol=Decimal("35.00"), origin="DE"),
    # --- Accessories ------------------------------------------------------
    _single("ACCESSORIES", "JAGERMEISTER", "LY-SHOT-JAGER",
            "Ly shot Jagermeister trắng", "ly-shot-jager-trang",
            "ACC-LY-SHOT", 100000, unit="PIECE"),
    _single("ACCESSORIES", "HOLE", "LY-ROCK",
            "Ly rock vân kim cương đế xoay", "ly-rock-van-kim-cuong-de-xoay",
            "ACC-LY-ROCK", 40000, unit="PIECE"),
    _item("ACCESSORIES", "HOLE", "VOI-ROT-DAU-HUOU", "Vòi rót đầu hươu",
          "voi-rot-dau-huou",
          [("ACC-VOI-VANG", None, "PIECE", 70000, True),
           ("ACC-VOI-BAC", None, "PIECE", 70000, False),
           ("ACC-VOI-DEN", None, "PIECE", 70000, False)],
          description="Vòi rót đầu hươu — 3 màu: vàng, bạc, đen."),
    # --- Mixer & other spirits --------------------------------------------------------------
    _single("MIXER", "HOLE", "STARTER-PACK",
            "Starter Pack (Jager 20ml + Red Bull)", "starter-pack",
            "MIX-STARTER-PACK", 69000, unit="PIECE",
            components=["JAGER-20", "MIX-RED-BULL"]),
    _single("MIXER", "RED_BULL", "RED-BULL", "Red Bull", "red-bull",
            "MIX-RED-BULL", 15000, unit="CAN"),
    _single("LIQUEUR", "BAILEYS", "BAILEYS", "Baileys", "baileys",
            "MIX-BAILEYS", 550000),
    _single("LIQUEUR", "MALIBU", "MALIBU", "Malibu", "malibu",
            "MIX-MALIBU", 450000),
    _single("GIN", "GORDON", "GIN-GORDON", "Gin Gordon", "gin-gordon",
            "MIX-GIN-GORDON", 400000),
    _single("GIN", "BOMBAY", "GIN-BOMBAY", "Gin Bombay", "gin-bombay",
            "MIX-GIN-BOMBAY", 450000),
    _single("WHISKY", "JACK_DANIEL", "JACK-DANIEL-NO7", "Jack Daniel No7",
            "jack-daniel-no7", "MIX-JACK-DANIEL-NO7", 600000),
    # --- Special ----------------------------------------------------------
    _single("SPECIAL", "YEGO", "YEGO-HUNTER-700", "Yego Hunter 700ml",
            "yego-hunter-700ml", "SPECIAL-YEGO-HUNTER-700", 680000,
            volume=700),
    _single("SPECIAL", "JAGERMEISTER", "JAGER-COOLPACK-350",
            "Jagermeister CoolPack 350ml", "jager-coolpack-350ml",
            "SPECIAL-JAGER-COOLPACK-350", 900000, volume=350),
    _single("SPECIAL", "JAGERMEISTER", "JAGER-SCHARF-700",
            "Jagermeister Scharf 700ml", "jager-scharf-700ml",
            "SPECIAL-JAGER-SCHARF-700", 1100000, volume=700),
    _single("SPECIAL", "JAGERMEISTER", "JAGER-COLDBREW-700",
            "Jagermeister Coldbrew 700ml", "jager-coldbrew-700ml",
            "SPECIAL-JAGER-COLDBREW-700", 1200000, volume=700),
    _single("SPECIAL", "JAGERMEISTER", "JAGER-SPICE-700",
            "Jagermeister Spice 700ml", "jager-spice-700ml",
            "SPECIAL-JAGER-SPICE-700", 1300000, volume=700),
    _single("SPECIAL", "JAGERMEISTER", "JAGER-MANIFEST-1000",
            "Jagermeister Manifest 1000ml", "jager-manifest-1000ml",
            "SPECIAL-JAGER-MANIFEST-1000", 2300000, volume=1000),
    # --- Combo ------------------------------------------------------------
    _single("COMBO", "JAGERMEISTER", "COMBO-1",
            "Combo 1: Jagermeister 700ml + Ly Rock", "combo-1",
            "COMBO-1", 420000, unit="PIECE",
            components=["JAGER-700", "ACC-LY-ROCK"]),
    _single("COMBO", "JAGERMEISTER", "COMBO-2",
            "Combo 2: Jagermeister 1000ml + Ly Rock", "combo-2",
            "COMBO-2", 520000, unit="PIECE",
            components=["JAGER-1000", "ACC-LY-ROCK"]),
    _single("COMBO", "JAGERMEISTER", "COMBO-3",
            "Combo 3: Jagermeister 700ml + Vòi rót đầu hươu", "combo-3",
            "COMBO-3", 465000, unit="PIECE",
            components=["JAGER-700", "ACC-VOI-VANG"]),
    _single("COMBO", "JAGERMEISTER", "COMBO-4",
            "Combo 4: Jagermeister 1000ml + Vòi rót đầu hươu", "combo-4",
            "COMBO-4", 565000, unit="PIECE",
            components=["JAGER-1000", "ACC-VOI-VANG"]),
    _single("COMBO", "JAGERMEISTER", "COMBO-5",
            "Combo 5: Jagermeister 700ml + Vòi rót đầu hươu + Ly Rock",
            "combo-5", "COMBO-5", 485000, unit="PIECE",
            components=["JAGER-700", "ACC-VOI-VANG", "ACC-LY-ROCK"]),
    _single("COMBO", "JAGERMEISTER", "COMBO-6",
            "Combo 6: Jagermeister 1000ml + Vòi rót đầu hươu + Ly Rock",
            "combo-6", "COMBO-6", 585000, unit="PIECE",
            components=["JAGER-1000", "ACC-VOI-VANG", "ACC-LY-ROCK"]),
    # --- Gift Box ---------------------------------------------------------
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-1", "Gift Box 1",
            "gift-box-1", "GIFT-BOX-1", 730000, unit="PIECE",
            components=["JAGER-700", "JAGER-20", "ACC-VOI-VANG",
                        "ACC-LY-SHOT"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-2", "Gift Box 2",
            "gift-box-2", "GIFT-BOX-2", 620000, unit="PIECE",
            components=["JAGER-700", "ACC-VOI-VANG", "ACC-LY-ROCK"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-3", "Gift Box 3",
            "gift-box-3", "GIFT-BOX-3", 680000, unit="PIECE",
            components=["JAGER-700", "ACC-VOI-VANG", "ACC-LY-SHOT"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-4", "Gift Box 4",
            "gift-box-4", "GIFT-BOX-4", 605000, unit="PIECE",
            components=["JAGER-700", "JAGER-20", "ACC-LY-ROCK"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-5", "Gift Box 5",
            "gift-box-5", "GIFT-BOX-5", 665000, unit="PIECE",
            components=["JAGER-700", "JAGER-20", "ACC-LY-SHOT"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-6", "Gift Box 6",
            "gift-box-6", "GIFT-BOX-6", 830000, unit="PIECE",
            components=["JAGER-1000", "JAGER-20", "ACC-VOI-VANG",
                        "ACC-LY-SHOT"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-7", "Gift Box 7",
            "gift-box-7", "GIFT-BOX-7", 720000, unit="PIECE",
            components=["JAGER-1000", "ACC-VOI-VANG", "ACC-LY-ROCK"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-8", "Gift Box 8",
            "gift-box-8", "GIFT-BOX-8", 780000, unit="PIECE",
            components=["JAGER-1000", "ACC-VOI-VANG", "ACC-LY-SHOT"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-9", "Gift Box 9",
            "gift-box-9", "GIFT-BOX-9", 705000, unit="PIECE",
            components=["JAGER-1000", "JAGER-20", "ACC-LY-ROCK"]),
    _single("GIFT_BOX", "JAGERMEISTER", "GIFT-BOX-10", "Gift Box 10",
            "gift-box-10", "GIFT-BOX-10", 765000, unit="PIECE",
            components=["JAGER-1000", "JAGER-20", "ACC-LY-SHOT"]),
]


class Command(BaseCommand):
    help = "Seed lookups, shop settings, default warehouse and the HoLe menu."

    def add_arguments(self, parser):
        parser.add_argument("--skip-sample-products", "--skip-menu",
                            dest="skip_menu", action="store_true",
                            help="Only seed lookups/settings/warehouse.")

    @transaction.atomic
    def handle(self, *args, **options):
        counts = {}
        for model, rows in LOOKUPS:
            for index, (code, name) in enumerate(rows):
                model.objects.update_or_create(
                    code=code,
                    defaults={"name": name, "sort_order": index,
                              "is_active": True,
                              "deleted_at": None, "deleted_by": None},
                )
            counts[model._meta.db_table] = len(rows)

        groups = {g.code: g for g in SettingGroup.objects.all()}
        for index, (group_code, key, name, value, data_type) in enumerate(SETTINGS):
            defaults = {"setting_group": groups[group_code],
                        "setting_name": name, "setting_value": value,
                        "data_type": data_type, "is_system": True,
                        "sort_order": index, "is_active": True,
                        "deleted_at": None, "deleted_by": None}
            if key in FORCE_SETTING_KEYS:
                SystemSetting.objects.update_or_create(
                    setting_key=key, defaults=defaults)
            else:
                SystemSetting.objects.get_or_create(
                    setting_key=key, defaults=defaults)
        counts["system_settings"] = len(SETTINGS)

        warehouses = self._seed_staff_warehouses()
        counts["staffs"] = len(STAFF_WAREHOUSES)
        counts["warehouses"] = len(warehouses)

        if not options["skip_menu"]:
            counts.update(self._seed_menu(warehouses))

        if options.get("verbosity", 1):
            summary = ", ".join(f"{k}={v}" for k, v in sorted(counts.items()))
            self.stdout.write(self.style.SUCCESS(f"Seed complete: {summary}"))
            self.stdout.write(
                "Menu prices are real VND prices; product images are still "
                "empty placeholders. Create a login with: "
                "manage.py createsuperuser")

    def _seed_staff_warehouses(self):
        position = StaffPosition.objects.get(code="SALES")
        staff_type = StaffType.objects.get(code="FULLTIME")
        staff_status = StaffStatus.objects.get(code="ACTIVE")
        warehouses = []
        for staff_code, full_name, wh_code, wh_name in STAFF_WAREHOUSES:
            staff, _ = Staff.objects.get_or_create(
                staff_code=staff_code,
                defaults={"full_name": full_name,
                          "staff_position": position,
                          "staff_type": staff_type,
                          "staff_status": staff_status,
                          "note": "Nhân sự vận hành HoLe (seed Excel).",
                          "is_active": True})
            warehouse, _ = Warehouse.objects.update_or_create(
                warehouse_code=wh_code,
                defaults={"warehouse_name": wh_name,
                          "manager_staff": staff, "is_active": True,
                          "deleted_at": None, "deleted_by": None})
            if staff.default_warehouse_id != warehouse.id:
                Staff.objects.filter(pk=staff.pk).update(
                    default_warehouse=warehouse)
            warehouses.append(warehouse)
        # Retire the old single default warehouse when it holds no stock
        # and has no purchase/transfer history; never lose real stock.
        old = Warehouse.objects.filter(warehouse_code="WH001").first()
        if old is not None and old.is_active:
            has_stock = WarehouseInventory.objects.filter(
                warehouse=old, quantity__gt=0).exists()
            has_history = (
                old.purchases.exists() or old.outgoing_transfers.exists()
                or old.incoming_transfers.exists()
                or old.transaction_items.exists())
            if not has_stock and not has_history:
                WarehouseInventory.objects.filter(
                    warehouse=old, quantity=0).delete()
                Warehouse.objects.filter(pk=old.pk).update(is_active=False)
        return warehouses

    def _seed_menu(self, warehouses):
        active = ProductStatus.objects.get(code="ACTIVE")
        main_image = ImageType.objects.get(code="MAIN")
        units = {u.code: u for u in Unit.objects.all()}
        countries = {c.code: c for c in Country.objects.all()}

        categories = {}
        for index, (code, name, slug, parent_code) in enumerate(CATEGORIES):
            categories[code], _ = Category.objects.update_or_create(
                code=code,
                defaults={"name": name, "slug": slug, "sort_order": index,
                          "parent": (categories[parent_code]
                                     if parent_code else None),
                          "is_active": True, "deleted_at": None,
                          "deleted_by": None})

        brands = {}
        for code, (name, slug, country_code, featured) in BRANDS.items():
            defaults = {"name": name, "slug": slug,
                        "is_featured": featured, "is_active": True,
                        "deleted_at": None, "deleted_by": None}
            if country_code:
                defaults["country"] = countries[country_code]
            brands[code], _ = Brand.objects.update_or_create(
                code=code, defaults=defaults)

        variants_by_sku = {}
        combo_links = []  # (combo_variant, [component_sku, ...])
        for menu_index, item in enumerate(MENU):
            description = item["description"]
            if item["components"]:
                labels = [COMPONENT_LABELS.get(sku, sku)
                          for sku in item["components"]]
                description = description or "Gồm: " + ", ".join(labels) + "."
            description = description or f"{item['name']} tại HoLe The Spirits."
            product, created = Product.objects.get_or_create(
                code=item["code"],
                defaults={
                    "category": categories[item["category"]],
                    "brand": brands[item["brand"]],
                    "name": item["name"], "slug": item["slug"],
                    "short_description": description,
                    "description": description,
                    "origin_country": (countries[item["origin"]]
                                       if item["origin"] else None),
                    "alcohol_percentage": item["alcohol"],
                    "status": active, "is_featured": item["featured"],
                    "is_active": True, "sort_order": menu_index,
                    "is_bundle": bool(item["components"]),
                })
            if not created:
                # Repair the old placeholder sample row (and structural
                # fields) without clobbering later admin edits.
                updates = {}
                # Category is structural: always refresh it for seed
                # products (e.g. MIX -> GIN/WHISKY/LIQUEUR/MIXER) without
                # touching admin-edited price/description/name.
                if product.category_id != categories[item["category"]].id:
                    updates["category"] = categories[item["category"]]
                if product.brand_id != brands[item["brand"]].id and (
                        item["code"] == "JAGERMEISTER"):
                    updates["brand"] = brands[item["brand"]]
                text = f"{product.short_description or ''} {product.description or ''}"
                if "placeholder" in text or "sản phẩm mẫu" in text.lower():
                    updates["short_description"] = description
                    updates["description"] = description
                if product.status_id is None:
                    updates["status"] = active
                if product.deleted_at is not None:
                    updates["deleted_at"] = None
                    updates["deleted_by"] = None
                if bool(item["components"]) and not product.is_bundle:
                    updates["is_bundle"] = True
                if updates:
                    Product.objects.filter(pk=product.pk).update(**updates)
                    product.refresh_from_db()

            for sort_order, (sku, volume, unit_code, price,
                             is_default) in enumerate(item["variants"]):
                variant, v_created = ProductVariant.objects.get_or_create(
                    sku=sku,
                    defaults={
                        "product": product, "volume_ml": volume,
                        "unit": units[unit_code], "cost_price": None,
                        "sale_price": Decimal(price), "compare_price": None,
                        "stock_alert": 0 if item["components"] else 5,
                        "is_default": is_default,
                        "is_track_inventory": not item["components"],
                        "status": active, "sort_order": sort_order,
                        "is_active": True,
                    })
                if not v_created:
                    updates = {}
                    if variant.product_id != product.id:
                        updates["product"] = product
                    if variant.volume_ml != volume:
                        updates["volume_ml"] = volume
                    if variant.unit_id != units[unit_code].id:
                        updates["unit"] = units[unit_code]
                    if variant.status_id is None:
                        updates["status"] = active
                    if variant.is_default != is_default:
                        updates["is_default"] = is_default
                    if variant.sort_order != sort_order:
                        updates["sort_order"] = sort_order
                    # Placeholder/empty price -> real menu price; an edited
                    # non-zero price is preserved on re-seed.
                    if not variant.sale_price:
                        updates["sale_price"] = Decimal(price)
                    if variant.cost_price == 0:
                        updates["cost_price"] = None
                    if variant.deleted_at is not None:
                        updates["deleted_at"] = None
                        updates["deleted_by"] = None
                    if item["components"] and variant.is_track_inventory:
                        updates["is_track_inventory"] = False
                    if updates:
                        ProductVariant.objects.filter(pk=variant.pk).update(
                            **updates)
                        variant.refresh_from_db()
                variants_by_sku[sku] = variant
                image, _ = ProductImage.objects.get_or_create(
                    product_variant=variant, is_thumbnail=True,
                    defaults={"image_url": "", "title": item["name"],
                              "alt_text": item["name"],
                              "image_type": main_image, "display_order": 0})
                if image.alt_text and "mẫu" in image.alt_text:
                    ProductImage.objects.filter(pk=image.pk).update(
                        title=item["name"], alt_text=item["name"])
                if item["components"]:
                    # Bundles hold no stock: drop legacy zero rows.
                    WarehouseInventory.objects.filter(
                        product_variant=variant, quantity=0).delete()
                else:
                    for warehouse in warehouses:
                        WarehouseInventory.objects.get_or_create(
                            warehouse=warehouse, product_variant=variant,
                            defaults={"quantity": Decimal("0")})
            if item["components"]:
                combo_variant = variants_by_sku[item["variants"][0][0]]
                combo_links.append((combo_variant, item["components"]))

        combo_item_count = 0
        for combo_variant, component_skus in combo_links:
            desired_ids = []
            for index, sku in enumerate(component_skus):
                component = variants_by_sku[sku]
                desired_ids.append(component.id)
                ComboItem.objects.update_or_create(
                    combo_variant=combo_variant,
                    component_variant=component,
                    defaults={"quantity": Decimal("1"),
                              "is_required": True,
                              "display_order": index + 1,
                              "note": COMPONENT_LABELS.get(sku, sku),
                              "deleted_at": None, "deleted_by": None})
                combo_item_count += 1
            # Soft-delete stale components if the recipe ever changes.
            ComboItem.objects.filter(
                combo_variant=combo_variant, deleted_at__isnull=True,
            ).exclude(component_variant_id__in=desired_ids).update(
                deleted_at=timezone.now())

        # Retire the old placeholder sample categories once empty of
        # active products (the Jagermeister product moved categories).
        for code in ("SPIRITS", "MIX"):
            old = Category.objects.filter(code=code).first()
            if old and not Product.objects.filter(
                    category=old, deleted_at__isnull=True,
                    status__code="ACTIVE").exists():
                Category.objects.filter(pk=old.pk).update(is_active=False)

        # Any product sitting in Combo/Gift Box (incl. admin-created)
        # is a bundle with untracked variants.
        from django.db.models import Q as _Q
        bundle_products = Product.objects.filter(
            _Q(category__code__in=["COMBO", "GIFT_BOX"])
            | _Q(code="STARTER-PACK"))
        bundle_products.filter(is_bundle=False).update(is_bundle=True)
        ProductVariant.objects.filter(
            product__in=bundle_products,
            is_track_inventory=True).update(is_track_inventory=False)
        WarehouseInventory.objects.filter(
            product_variant__product__in=bundle_products,
            quantity=0).delete()

        jagermeister = Product.objects.filter(code="JAGERMEISTER").first()
        for index, (slug, name, description, ingredients,
                    instructions) in enumerate(RECIPES):
            Recipe.objects.get_or_create(
                slug=slug,
                defaults={"name": name, "description": description,
                          "ingredients": ingredients,
                          "instructions": instructions,
                          "product": jagermeister, "is_active": True,
                          "sort_order": index})

        Supplier.objects.get_or_create(
            supplier_code="SUP0001",
            defaults={"supplier_name": "Nhà cung cấp mẫu (placeholder)",
                      "is_active": True})
        return {"categories": len(CATEGORIES), "brands": len(BRANDS),
                "products": len(MENU),
                "product_variants": len(variants_by_sku),
                "combo_items": combo_item_count, "recipes": len(RECIPES),
                "suppliers": 1}
