"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import AgeGate from "@/components/common/AgeGate";
import FloatingQuickContact from "@/components/common/QuickContactButtons";
import BestSeller from "@/components/home/BestSeller";
import Categories from "@/components/home/Categories";
import ContactCta from "@/components/home/ContactCta";
import Faq from "@/components/home/Faq";
import Featured from "@/components/home/Featured";
import Hero from "@/components/home/Hero";
import HowToOrder from "@/components/home/HowToOrder";
import ShopByNeed from "@/components/home/ShopByNeed";
import TrustStrip from "@/components/home/TrustStrip";
import WhyChoose from "@/components/home/WhyChoose";
import Footer from "@/components/layout/Footer";
import Header from "@/components/layout/Header";
import CartDrawer from "@/components/shop/CartDrawer";
import { CircleAlert, RefreshCw } from "lucide-react";
import {
  apiFetch,
  asList,
  findMainProduct,
  isComboProduct,
  isGiftBoxProduct,
  nameOf,
  toNumber,
  unwrapEnvelope,
  type CartItem,
  type Product,
  type ProductVariant,
} from "@/lib/api";

const CART_KEY = "hole-cart-v1";

export default function Home() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [cartOpen, setCartOpen] = useState(false);

  // Cart restored from localStorage via an external store (SSR-safe: the
  // server snapshot is empty, the client snapshot is read after hydration).
  const storedCartRaw = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return localStorage.getItem(CART_KEY);
      } catch {
        return null;
      }
    },
    () => null,
  );
  const storedCart = useMemo<CartItem[]>(() => {
    if (!storedCartRaw) return [];
    try {
      const parsed = JSON.parse(storedCartRaw) as CartItem[];
      return Array.isArray(parsed)
        ? parsed.filter((i) => i?.variantId && i?.quantity > 0)
        : [];
    } catch {
      return [];
    }
  }, [storedCartRaw]);
  const [cartOverride, setCartOverride] = useState<CartItem[] | null>(null);
  const cart = cartOverride ?? storedCart;
  const setCart = useCallback(
    (next: CartItem[] | ((prev: CartItem[]) => CartItem[])) => {
      setCartOverride((prev) => {
        const base = prev ?? storedCart;
        return typeof next === "function"
          ? (next as (p: CartItem[]) => CartItem[])(base)
          : next;
      });
    },
    [storedCart],
  );

  useEffect(() => {
    if (cartOverride === null) return;
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cartOverride));
    } catch {
      /* storage unavailable */
    }
  }, [cartOverride]);

  const fetchProducts = useCallback(async () => {
    try {
      const data = unwrapEnvelope(await apiFetch<unknown>("/products/?page_size=100"));
      const list = asList<Product>(data).filter((p) => p && p.name);
      if (list.length === 0)
        throw new Error("Danh sách sản phẩm từ máy chủ đang trống.");
      return { products: list, error: null as string | null };
    } catch (err) {
      // No sample-menu fallback: showing stale prices as if live caused
      // real confusion. Surface the error with a retry instead.
      return {
        products: [] as Product[],
        error: err instanceof Error ? err.message : "Không tải được sản phẩm",
      };
    }
  }, []);

  const applyProducts = useCallback(
    (r: Awaited<ReturnType<typeof fetchProducts>>) => {
      setProducts(r.products);
      setError(r.error);
      setLoading(false);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    fetchProducts().then((r) => {
      if (!cancelled) applyProducts(r);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchProducts, applyProducts]);

  const mainProduct = useMemo(() => findMainProduct(products), [products]);
  const comboProducts = useMemo(
    () => products.filter((p) => p.id !== mainProduct?.id && isComboProduct(p)),
    [products, mainProduct],
  );
  const secondaryProducts = useMemo(
    () =>
      products.filter(
        (p) => p.id !== mainProduct?.id && !comboProducts.some((c) => c.id === p.id),
      ),
    [products, mainProduct, comboProducts],
  );

  const categories = useMemo(
    () =>
      Array.from(
        new Set(secondaryProducts.filter((p) => !/gift box/i.test(nameOf(p.category))).map((p) => nameOf(p.category)).filter(Boolean)),
      ).sort((a, b) => {
        const order = ["Jagermeister", "Gift Box", "Combo", "Special", "Mix", "Accessories"];
        const rank = (c: string) => {
          const i = order.indexOf(c);
          return i === -1 ? order.length : i;
        };
        return rank(a) - rank(b) || a.localeCompare(b, "vi");
      }),
    [secondaryProducts],
  );

  const giftBoxProducts = useMemo(
    () => secondaryProducts.filter((p) => isGiftBoxProduct(p)),
    [secondaryProducts],
  );
  const otherProducts = useMemo(
    () => secondaryProducts.filter((p) => !giftBoxProducts.some((g) => g.id === p.id)),
    [secondaryProducts, giftBoxProducts],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return otherProducts.filter((p) => {
      if (category && nameOf(p.category) !== category) return false;
      if (!q) return true;
      return [p.name, nameOf(p.brand), nameOf(p.category), p.short_description ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [otherProducts, query, category]);

  const addToCart = (product: Product, variant: ProductVariant, quantity = 1) => {
    setCart((prev) => {
      const existing = prev.find((i) => i.variantId === variant.id);
      if (existing) {
        return prev.map((i) =>
          i.variantId === variant.id
            ? { ...i, quantity: Math.min(99, i.quantity + quantity) }
            : i,
        );
      }
      return [
        ...prev,
        {
          productId: product.id,
          productName: product.name,
          variantId: variant.id,
          sku: variant.sku,
          volume_ml: variant.volume_ml,
          unitPrice: toNumber(variant.sale_price),
          quantity,
          isSample: product.isSample,
        },
      ];
    });
  };

  const buyNow = (product: Product, variant: ProductVariant, quantity: number) => {
    addToCart(product, variant, quantity);
    setCartOpen(true);
  };

  const cartCount = cart.reduce((sum, i) => sum + i.quantity, 0);

  return (
    <div className="min-h-screen bg-black text-emerald-50">
      <AgeGate />
      <Header cartCount={cartCount} onCartOpen={() => setCartOpen(true)} />
      {error && !loading && (
        <div role="alert" className="border-b border-orange-400/30 bg-orange-500/10">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-3.5 text-sm text-orange-100 sm:px-6 lg:px-8">
            <CircleAlert className="size-5 shrink-0 text-orange-300" aria-hidden />
            <p className="min-w-0 flex-1">
              <strong>Không tải được sản phẩm từ máy chủ.</strong> {error} Giá và
              đặt hàng online tạm ẩn để tránh hiển thị sai — bạn thử lại hoặc
              liên hệ shop qua Facebook/Zalo để đặt trực tiếp.
            </p>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void fetchProducts().then(applyProducts);
              }}
              className="btn-secondary btn-compact min-w-36 shrink-0"
            >
              <RefreshCw className="size-4" aria-hidden /> Thử lại
            </button>
          </div>
        </div>
      )}
      <main>
        <Hero mainProduct={mainProduct} />
        <TrustStrip />
        <BestSeller
          mainProduct={mainProduct}
          comboProducts={comboProducts}
          loading={loading}
          onBuy={buyNow}
        />
        <ShopByNeed />
        <WhyChoose />
        <Featured
          id="gift-box"
          eyebrow="Quà tặng"
          title="Gift Box Jagermeister"
          subtitle="Hộp quà Jagermeister kèm phụ kiện — sẵn sàng để tặng, không cần gói thêm."
          products={giftBoxProducts}
          loading={loading}
          error={null}
          query=""
          onQueryChange={() => {}}
          onRetry={() => {}}
          onAdd={addToCart}
        />
        <Categories
          categories={categories}
          active={category}
          onSelect={(c) => {
            setCategory(c);
            document
              .getElementById("ruou-khac")
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        />
        <Featured
          id="ruou-khac"
          eyebrow="Ngoài Jagermeister"
          title="Rượu khác"
          subtitle="Các dòng spirits chọn lọc khác tại HoLe — số lượng có hạn."
          products={visible}
          loading={loading}
          error={error}
          query={query}
          onQueryChange={setQuery}
          onRetry={() => {
            setLoading(true);
            void fetchProducts().then(applyProducts);
          }}
          onAdd={addToCart}
        />
        <HowToOrder />
        <Faq />
        <ContactCta />
      </main>
      <Footer />
      <FloatingQuickContact />
      <CartDrawer
        open={cartOpen}
        items={cart}
        onClose={() => setCartOpen(false)}
        onQuantity={(variantId, quantity) =>
          setCart((prev) =>
            prev.map((i) => (i.variantId === variantId ? { ...i, quantity } : i)),
          )
        }
        onRemove={(variantId) =>
          setCart((prev) => prev.filter((i) => i.variantId !== variantId))
        }
        onClear={() => setCart([])}
      />
    </div>
  );
}
