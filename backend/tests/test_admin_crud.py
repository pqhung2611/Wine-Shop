import io
import tempfile
from decimal import Decimal

from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase, override_settings
from PIL import Image
from rest_framework.test import APIClient

from apps.catalog.models import (
    Brand, Category, Product, ProductImage, ProductVariant, Recipe,
)
from tests.helpers import make_staff_user, seed_and_price

MEDIA_TMP = tempfile.mkdtemp(prefix="wine-shop-test-media-")


def image_file(name="bottle.png", fmt="PNG", size=(8, 8)):
    buffer = io.BytesIO()
    Image.new("RGB", size, color=(255, 128, 0)).save(buffer, format=fmt)
    content_type = {"PNG": "image/png", "JPEG": "image/jpeg",
                    "WEBP": "image/webp"}[fmt]
    return SimpleUploadedFile(name, buffer.getvalue(),
                              content_type=content_type)


@override_settings(MEDIA_ROOT=MEDIA_TMP)
class AdminCrudTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        seed_and_price()
        cls.user = make_staff_user("admincrud")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.anon = APIClient()
        self.category = Category.objects.get(code="OTHER")
        self.brand = Brand.objects.get(code="HOLE")

    def create_product(self, **overrides):
        payload = {
            "name": "Rượu Test Mới",
            "category_id": self.category.id,
            "brand_id": self.brand.id,
            "description": "Mô tả test",
            "sort_order": 99,
            "variants": [
                {"volume_ml": 700, "sale_price": "300000",
                 "cost_price": "200000", "is_default": True,
                 "sort_order": 0},
                {"sku": "TEST-350", "volume_ml": 350,
                 "sale_price": "180000", "cost_price": "120000",
                 "sort_order": 1},
            ],
            "images": [{"image_url": "https://example.com/a.jpg",
                        "is_thumbnail": True, "display_order": 0}],
        }
        payload.update(overrides)
        return self.client.post("/api/admin/products/", payload,
                                format="json")

    # -- auth -------------------------------------------------------------
    def test_admin_endpoints_require_staff(self):
        for method, url in (
                ("get", "/api/admin/products/"),
                ("post", "/api/admin/products/"),
                ("get", "/api/admin/masterdata/categories/"),
                ("get", "/api/admin/recipes/"),
                ("delete", "/api/admin/product-images/1/")):
            response = getattr(self.anon, method)(url, {}, format="json")
            self.assertIn(response.status_code, (401, 403), url)
        # Public recipes stay public.
        self.assertEqual(self.anon.get("/api/recipes/").status_code, 200)

    # -- products ---------------------------------------------------------
    def test_create_product_with_variants_and_images(self):
        response = self.create_product()
        self.assertEqual(response.status_code, 201, response.data)
        data = response.data["data"]
        self.assertEqual(data["slug"], "ruou-test-moi")
        self.assertTrue(data["code"])
        self.assertTrue(data["is_active"])
        self.assertEqual(data["sort_order"], 99)
        variants = {v["volume_ml"]: v for v in data["variants"]}
        self.assertEqual(variants[700]["sku"], f"{data['code']}-700")
        self.assertEqual(variants[700]["cost_price"], "200000.00")
        self.assertEqual(variants[350]["sku"], "TEST-350")
        self.assertEqual(data["images"][0]["image_url"],
                         "https://example.com/a.jpg")
        self.assertTrue(data["images"][0]["is_thumbnail"])

        # List: search + category filter.
        found = self.client.get(
            "/api/admin/products/?search=TEST-350&page_size=100")
        self.assertEqual([p["id"] for p in found.data["data"]], [data["id"]])
        by_category = self.client.get(
            f"/api/admin/products/?category={self.category.code}"
            "&page_size=100")
        self.assertIn(data["id"],
                      [p["id"] for p in by_category.data["data"]])
        by_other = self.client.get(
            "/api/admin/products/?category=GIN&page_size=100")
        self.assertNotIn(data["id"],
                         [p["id"] for p in by_other.data["data"]])

    def test_patch_product_upserts_variants_and_soft_delete(self):
        product_id = self.create_product().data["data"]["id"]
        variant = ProductVariant.objects.get(sku="TEST-350")
        response = self.client.patch(
            f"/api/admin/products/{product_id}/",
            {"name": "Rượu Test Đổi Tên", "sort_order": 5,
             "variants": [
                 {"id": variant.id, "sale_price": "190000",
                  "cost_price": "125000"},
                 {"volume_ml": 1000, "sale_price": "400000"}]},
            format="json")
        self.assertEqual(response.status_code, 200, response.data)
        data = response.data["data"]
        self.assertEqual(data["name"], "Rượu Test Đổi Tên")
        self.assertEqual(data["sort_order"], 5)
        variants = {v["sku"]: v for v in data["variants"]}
        self.assertEqual(variants["TEST-350"]["sale_price"], "190000.00")
        self.assertEqual(variants["TEST-350"]["cost_price"], "125000.00")
        self.assertIn(f"{data['code']}-1000", variants)
        # variants[] is full-sync: the omitted 700ml variant is soft-deleted.
        self.assertEqual(len(variants), 2)
        omitted = ProductVariant.objects.get(
            product_id=product_id, volume_ml=700)
        self.assertIsNotNone(omitted.deleted_at)

        # A variant id from another product is rejected.
        foreign = ProductVariant.objects.get(sku="JAGER-700")
        bad = self.client.patch(
            f"/api/admin/products/{product_id}/",
            {"variants": [{"id": foreign.id, "sale_price": "1"}]},
            format="json")
        self.assertEqual(bad.status_code, 400)

        deleted = self.client.delete(f"/api/admin/products/{product_id}/")
        self.assertEqual(deleted.status_code, 200)
        product = Product.objects.get(pk=product_id)
        self.assertIsNotNone(product.deleted_at)
        self.assertFalse(product.is_active)
        self.assertEqual(
            self.client.get(f"/api/admin/products/{product_id}/").status_code,
            404)

    def test_product_duplicate_code_slug_and_sku_rejected(self):
        self.assertEqual(self.create_product().status_code, 201)
        again = self.create_product()
        self.assertEqual(again.status_code, 400)  # slug (+sku) duplicates
        dupe_sku = self.create_product(
            name="Sản phẩm khác hẳn",
            variants=[{"sku": "JAGER-700", "sale_price": "1"}],
            images=[])
        self.assertEqual(dupe_sku.status_code, 400)

    def test_public_hides_inactive_and_never_leaks_cost_price(self):
        product_id = self.create_product().data["data"]["id"]
        public = self.anon.get("/api/products/?page_size=100")
        mine = next(p for p in public.data["data"] if p["id"] == product_id)
        self.assertNotIn("cost_price", mine["variants"][0])
        self.assertTrue(mine["is_active"])

        self.client.patch(f"/api/admin/products/{product_id}/",
                          {"is_active": False}, format="json")
        public = self.anon.get("/api/products/?page_size=100")
        self.assertNotIn(product_id, [p["id"] for p in public.data["data"]])
        detail = self.anon.get("/api/products/ruou-test-moi/")
        self.assertEqual(detail.status_code, 404)
        # Admin still sees it, flagged inactive.
        admin = self.client.get(f"/api/admin/products/{product_id}/")
        self.assertFalse(admin.data["data"]["is_active"])

    def test_public_products_ordered_by_sort_order(self):
        self.create_product(name="Đứng trước", sort_order=-2, images=[],
                            variants=[{"sku": "SORT-A",
                                       "sale_price": "1000"}])
        self.create_product(name="Đứng sau", sort_order=-1, images=[],
                            variants=[{"sku": "SORT-B",
                                       "sale_price": "1000"}])
        public = self.anon.get("/api/products/?page_size=100")
        self.assertEqual([p["slug"] for p in public.data["data"][:2]],
                         ["dung-truoc", "dung-sau"])

    # -- image upload -----------------------------------------------------
    def test_upload_image_default_variant_and_patch_delete(self):
        product = Product.objects.get(code="JAGERMEISTER")
        response = self.client.post(
            f"/api/admin/products/{product.id}/images/",
            {"image": image_file(), "is_thumbnail": "true",
             "display_order": "3"}, format="multipart")
        self.assertEqual(response.status_code, 201, response.data)
        data = response.data["data"]
        default_variant = ProductVariant.objects.get(sku="JAGER-700")
        self.assertEqual(data["product_variant_id"], default_variant.id)
        self.assertTrue(data["is_thumbnail"])
        self.assertEqual(data["display_order"], 3)
        self.assertIn("/media/products/", data["image_url"])
        self.assertEqual(data["image_url"], data["image_file_url"])
        # Only one thumbnail remains for the product.
        self.assertEqual(ProductImage.objects.filter(
            product_variant__product=product, is_thumbnail=True,
            deleted_at__isnull=True).count(), 1)

        patched = self.client.patch(
            f"/api/admin/product-images/{data['id']}/",
            {"display_order": 7, "alt_text": "Chai Jagermeister"},
            format="json")
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data["data"]["display_order"], 7)
        self.assertEqual(patched.data["data"]["alt_text"],
                         "Chai Jagermeister")

        deleted = self.client.delete(
            f"/api/admin/product-images/{data['id']}/")
        self.assertEqual(deleted.status_code, 200)
        self.assertIsNotNone(
            ProductImage.objects.get(pk=data["id"]).deleted_at)

    def test_upload_image_explicit_variant_webp(self):
        product = Product.objects.get(code="JAGERMEISTER")
        variant = ProductVariant.objects.get(sku="JAGER-1000")
        response = self.client.post(
            f"/api/admin/products/{product.id}/images/",
            {"image": image_file("chai.webp", "WEBP"),
             "variant_id": str(variant.id)}, format="multipart")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["data"]["product_variant_id"],
                         variant.id)

    def test_upload_image_validation(self):
        product = Product.objects.get(code="JAGERMEISTER")
        url = f"/api/admin/products/{product.id}/images/"
        cases = [
            # Wrong extension.
            {"image": image_file("chai.gif", "PNG")},
            # Extension/content mismatch.
            {"image": image_file("chai.jpg", "PNG")},
            # Not an image at all.
            {"image": SimpleUploadedFile("chai.png", b"not an image",
                                         content_type="image/png")},
            # Over 5MB (size is rejected before content checks).
            {"image": SimpleUploadedFile(
                "big.png", b"x" * (5 * 1024 * 1024 + 1),
                content_type="image/png")},
            # Variant of another product.
            {"image": image_file(),
             "variant_id": str(ProductVariant.objects.get(
                 sku="MIX-RED-BULL").id)},
        ]
        for payload in cases:
            response = self.client.post(url, payload, format="multipart")
            self.assertEqual(response.status_code, 400, payload.keys())

    # -- masterdata -------------------------------------------------------
    def test_masterdata_crud_all_kinds(self):
        parent = Category.objects.get(code="JAGERMEISTER")
        cases = [
            ("categories",
             {"code": "TEST_CAT", "name": "Danh mục test",
              "parent_id": parent.id},
             {"name": "Danh mục test 2"}),
            ("brands", {"code": "TEST_BRAND", "name": "Brand Test"},
             {"is_featured": True}),
            ("units", {"code": "TEST_UNIT", "name": "Đơn vị test"},
             {"sort_order": 42}),
            ("warehouses", {"code": "WH-TEST", "name": "Kho Test"},
             {"phone": "0901234567"}),
            ("suppliers", {"code": "SUP-TEST", "name": "NCC Test",
                           "email": "ncc@example.com"},
             {"contact_name": "Anh Test"}),
        ]
        for kind, payload, patch in cases:
            created = self.client.post(f"/api/admin/masterdata/{kind}/",
                                       payload, format="json")
            self.assertEqual(created.status_code, 201, (kind, created.data))
            obj_id = created.data["data"]["id"]
            if kind == "categories":
                self.assertEqual(created.data["data"]["parent_id"], parent.id)
                self.assertEqual(created.data["data"]["slug"],
                                 "danh-muc-test")
            listed = self.client.get(
                f"/api/admin/masterdata/{kind}/?page_size=100")
            self.assertIn(obj_id, [row["id"] for row in listed.data["data"]])
            patched = self.client.patch(
                f"/api/admin/masterdata/{kind}/{obj_id}/", patch,
                format="json")
            self.assertEqual(patched.status_code, 200, (kind, patched.data))
            for field, value in patch.items():
                self.assertEqual(patched.data["data"][field], value)
            deleted = self.client.delete(
                f"/api/admin/masterdata/{kind}/{obj_id}/")
            self.assertEqual(deleted.status_code, 200, kind)
            self.assertEqual(self.client.get(
                f"/api/admin/masterdata/{kind}/{obj_id}/").status_code, 404)

    def test_masterdata_duplicate_code_slug_and_unknown_kind(self):
        dupe_code = self.client.post(
            "/api/admin/masterdata/categories/",
            {"code": "gin", "name": "Gin trùng"}, format="json")
        self.assertEqual(dupe_code.status_code, 400)  # case-insensitive
        dupe_slug = self.client.post(
            "/api/admin/masterdata/categories/",
            {"code": "GIN2", "name": "Gin", "slug": "gin"}, format="json")
        self.assertEqual(dupe_slug.status_code, 400)
        dupe_brand = self.client.post(
            "/api/admin/masterdata/brands/",
            {"code": "BAILEYS", "name": "Baileys trùng"}, format="json")
        self.assertEqual(dupe_brand.status_code, 400)
        unknown = self.client.get("/api/admin/masterdata/nope/")
        self.assertEqual(unknown.status_code, 400)

    def test_masterdata_category_cycle_rejected(self):
        parent = Category.objects.get(code="JAGERMEISTER")
        child = Category.objects.get(code="JAGER_REGULAR")
        self.assertEqual(child.parent_id, parent.id)
        response = self.client.patch(
            f"/api/admin/masterdata/categories/{parent.id}/",
            {"parent_id": child.id}, format="json")
        self.assertEqual(response.status_code, 400)

    # -- recipes ----------------------------------------------------------
    def test_recipe_crud_and_public_active_only(self):
        product = Product.objects.get(code="JAGERMEISTER")
        created = self.client.post(
            "/api/admin/recipes/",
            {"name": "Công thức Test", "description": "Ngon",
             "ingredients": "50ml Jagermeister", "instructions": "Pha đá",
             "product_id": product.id, "sort_order": 50}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        data = created.data["data"]
        self.assertEqual(data["slug"], "cong-thuc-test")
        self.assertEqual(data["product_id"], product.id)

        dupe = self.client.post(
            "/api/admin/recipes/",
            {"name": "Trùng slug", "slug": "cong-thuc-test"}, format="json")
        self.assertEqual(dupe.status_code, 400)

        public = self.anon.get("/api/recipes/?page_size=100")
        self.assertIn("cong-thuc-test",
                      [r["slug"] for r in public.data["data"]])

        patched = self.client.patch(
            f"/api/admin/recipes/{data['id']}/", {"is_active": False},
            format="json")
        self.assertEqual(patched.status_code, 200)
        public = self.anon.get("/api/recipes/?page_size=100")
        self.assertNotIn("cong-thuc-test",
                         [r["slug"] for r in public.data["data"]])
        self.assertEqual(
            self.anon.get("/api/recipes/cong-thuc-test/").status_code, 404)
        admin = self.client.get("/api/admin/recipes/?page_size=100")
        self.assertIn("cong-thuc-test",
                      [r["slug"] for r in admin.data["data"]])

        self.assertEqual(self.client.delete(
            f"/api/admin/recipes/{data['id']}/").status_code, 200)
        self.assertIsNotNone(Recipe.objects.get(pk=data["id"]).deleted_at)

    # -- seed -------------------------------------------------------------
    def test_seed_category_hierarchy_and_assignments(self):
        parent = Category.objects.get(code="JAGERMEISTER")
        for code in ("JAGER_REGULAR", "SPECIAL", "COMBO", "GIFT_BOX",
                     "ACCESSORIES"):
            self.assertEqual(Category.objects.get(code=code).parent_id,
                             parent.id, code)
        for code in ("GIN", "WHISKY", "LIQUEUR", "MIXER", "OTHER"):
            self.assertIsNone(Category.objects.get(code=code).parent_id, code)
        expected = {
            "JAGERMEISTER": "JAGER_REGULAR", "BAILEYS": "LIQUEUR",
            "MALIBU": "LIQUEUR", "GIN-GORDON": "GIN",
            "GIN-BOMBAY": "GIN", "JACK-DANIEL-NO7": "WHISKY",
            "RED-BULL": "MIXER", "STARTER-PACK": "MIXER",
        }
        for product_code, category_code in expected.items():
            self.assertEqual(
                Product.objects.get(code=product_code).category.code,
                category_code, product_code)
        self.assertFalse(Category.objects.filter(
            code="MIX", is_active=True).exists())

    def test_seed_recipes_public(self):
        public = self.anon.get("/api/recipes/?page_size=100")
        slugs = [r["slug"] for r in public.data["data"]]
        self.assertEqual(slugs, ["jagermeister-shot-lanh-18c", "jager-bomb",
                                 "jager-mule", "jager-soda-chanh"])
        for recipe in public.data["data"]:
            self.assertTrue(recipe["ingredients"])
            self.assertTrue(recipe["instructions"])
            self.assertEqual(recipe["product_slug"], "jagermeister")

    def test_reseed_refreshes_category_without_clobbering_admin_edits(self):
        baileys = Product.objects.get(code="BAILEYS")
        baileys.category = Category.objects.get(code="OTHER")
        baileys.description = "Mô tả admin đã sửa"
        baileys.save(update_fields=["category", "description"])
        variant = ProductVariant.objects.get(sku="MIX-BAILEYS")
        variant.sale_price = Decimal("123000")
        variant.save(update_fields=["sale_price"])

        call_command("seed_initial_data", verbosity=0)

        baileys.refresh_from_db()
        self.assertEqual(baileys.category.code, "LIQUEUR")
        self.assertEqual(baileys.description, "Mô tả admin đã sửa")
        variant.refresh_from_db()
        self.assertEqual(variant.sale_price, Decimal("123000.00"))
        self.assertEqual(Recipe.objects.filter(
            slug="jager-bomb").count(), 1)
