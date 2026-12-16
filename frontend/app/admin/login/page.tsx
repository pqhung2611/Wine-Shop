"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleAlert, Leaf, LoaderCircle, Lock, User } from "lucide-react";
import { apiFetch } from "@/lib/api";

const inputCls =
  "mt-1.5 h-12 w-full rounded-xl border border-emerald-100/20 bg-[#06120b] pr-4 pl-11 text-emerald-50 placeholder:text-emerald-100/35 focus:border-orange-400 focus:outline-none";

export default function AdminLoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Already signed in? Go straight to the dashboard.
  useEffect(() => {
    let cancelled = false;
    apiFetch("/auth/me/")
      .then(() => {
        if (!cancelled) router.replace(process.env.NEXT_PUBLIC_ADMIN_PATH || "/hole-quan-tri-7f3k");
      })
      .catch(() => {
        /* not signed in — stay on the form */
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError("Vui lòng nhập tên đăng nhập và mật khẩu.");
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch("/auth/login/", {
        method: "POST",
        body: JSON.stringify({ username: username.trim(), password }),
      });
      router.replace(process.env.NEXT_PUBLIC_ADMIN_PATH || "/hole-quan-tri-7f3k");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Đăng nhập thất bại, vui lòng thử lại.",
      );
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#06120b] px-4 py-12 text-emerald-50">
      <div className="w-full max-w-md">
        <div className="text-center">
          <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-orange-500 text-emerald-950">
            <Leaf className="size-7" aria-hidden />
          </span>
          <h1 className="mt-5 font-serif text-3xl font-bold text-orange-50">
            HoLe The Spirits
          </h1>
          <p className="mt-1 text-sm tracking-[0.25em] text-orange-400 uppercase">
            Quản trị cửa hàng
          </p>
        </div>

        <form
          onSubmit={submit}
          noValidate
          className="mt-8 rounded-3xl border border-emerald-400/20 bg-[#0b1f13] p-7 shadow-2xl shadow-black/50"
        >
          <label className="block text-sm font-medium text-emerald-100/80">
            Tên đăng nhập
            <span className="relative block">
              <User
                className="pointer-events-none absolute top-1/2 left-3.5 mt-0.5 size-5 -translate-y-1/2 text-emerald-100/40"
                aria-hidden
              />
              <input
                className={inputCls}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoFocus
                placeholder="admin"
              />
            </span>
          </label>

          <label className="mt-5 block text-sm font-medium text-emerald-100/80">
            Mật khẩu
            <span className="relative block">
              <Lock
                className="pointer-events-none absolute top-1/2 left-3.5 mt-0.5 size-5 -translate-y-1/2 text-emerald-100/40"
                aria-hidden
              />
              <input
                className={inputCls}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="••••••••"
              />
            </span>
          </label>

          {error && (
            <p
              role="alert"
              className="mt-5 flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-3.5 py-3 text-sm text-red-200"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-orange-500 font-semibold text-emerald-950 transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting && <LoaderCircle className="size-5 animate-spin" aria-hidden />}
            {submitting ? "Đang đăng nhập…" : "Đăng nhập"}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-emerald-100/55">
          <Link href="/" className="underline-offset-4 hover:text-orange-300 hover:underline">
            ← Về trang cửa hàng
          </Link>
        </p>
      </div>
    </main>
  );
}
