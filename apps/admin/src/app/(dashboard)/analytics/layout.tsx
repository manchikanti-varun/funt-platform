"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ROLE } from "@funt-platform/constants";
import { useAdminUser } from "@/contexts/AdminUserContext";

const TABS = [
  { href: "/analytics", label: "Overview", roles: [ROLE.SUPER_ADMIN, ROLE.ADMIN], exact: true },
  { href: "/analytics/marketing", label: "Marketing", roles: [ROLE.SUPER_ADMIN, ROLE.ADMIN] },
  { href: "/analytics/learning", label: "Learning", roles: [ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER] },
  { href: "/analytics/platform", label: "Platform", roles: [ROLE.SUPER_ADMIN], exact: true },
  { href: "/analytics/platform/incidents", label: "Incidents", roles: [ROLE.SUPER_ADMIN] },
  { href: "/analytics/platform/capacity", label: "Capacity", roles: [ROLE.SUPER_ADMIN] },
  { href: "/video-intelligence", label: "Video Intelligence", roles: [ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER] },
  { href: "/analytics/content", label: "Content", roles: [ROLE.SUPER_ADMIN] },
];

export default function AnalyticsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { roles } = useAdminUser();
  const tabs = TABS.filter((t) => t.roles.some((r) => roles.includes(r)));
  return (
    <div>
      <nav aria-label="Analytics sections" className="mb-5 flex flex-wrap gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-sm">
        {tabs.map((t) => {
          const active = t.exact ? pathname === t.href : pathname.startsWith(t.href);
          return (
            <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined} className={`rounded-xl px-3.5 py-2 text-sm font-semibold transition ${active ? "bg-indigo-600 text-white shadow" : "text-slate-600 hover:bg-slate-50"}`}>
              {t.label}
            </Link>
          );
        })}
      </nav>
      {children}
    </div>
  );
}
