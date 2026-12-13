"use client";

import "./globals.css";
import Sidebar from "@/components/layout/sidebar";
import Topbar from "@/components/layout/topbar";
import MobileMenu from "@/components/layout/mobilemenu";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const router = useRouter();
  const [checked, setChecked] = useState(false);

  // Public pages render without the app chrome and without a session.
  const isPublicPage = ["/login", "/signup", "/forgot-password"].includes(pathname);

  useEffect(() => {
    let cancelled = false;

    // The session lives in an httpOnly cookie; the server is the source of truth.
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((res) => {
        if (cancelled) return;

        if (!res.ok && !isPublicPage) {
          router.replace("/login");
          return;
        }

        if (res.ok && (pathname === "/login" || pathname === "/signup")) {
          router.replace("/");
          return;
        }

        setChecked(true);
      })
      .catch(() => {
        if (cancelled) return;
        if (isPublicPage) setChecked(true);
        else router.replace("/login");
      });

    return () => {
      cancelled = true;
    };
  }, [pathname, isPublicPage, router]);

  if (!checked) {
    return (
      <html lang="en">
        <body className="bg-zinc-50 text-zinc-900" />
      </html>
    );
  }

  if (isPublicPage) {
    return (
      <html lang="en">
        <body className="bg-zinc-50 text-zinc-900">{children}</body>
      </html>
    );
  }

  return (
    <html lang="en">
      <body className="bg-zinc-50 text-zinc-900">
        <Sidebar />
        <Topbar />
        <MobileMenu />

        <main className="ml-60 pt-16 max-lg:ml-0">
          {children}
        </main>
      </body>
    </html>
  );
}
