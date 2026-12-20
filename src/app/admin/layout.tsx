import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppShell, TabNav, type NavItem } from "@/components/shell/app-shell";
import { requireRole } from "@/server/dal";

export const metadata: Metadata = {
  title: { default: "Agent World", template: "%s · Ascent" },
  description: "Coordinate your AI team, inspect assignments and review lessons in Agent World.",
};

const NAV: NavItem[] = [
  { href: "/admin", label: "Office", exact: true, alias: "/admin/agents/world" },
  { href: "/admin/tasks", label: "Tasks" },
  { href: "/admin/reports", label: "Reports" },
  { href: "/admin/performance", label: "Performance" },
  { href: "/admin/resources", label: "Resources" },
  { href: "/admin/agents", label: "Agents", exact: true },
  { href: "/admin/users", label: "Administrators" },
];

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await requireRole("admin");
  return (
    <AppShell user={user} areaLabel="Agent operations" showStudyFooter={false}>
      <TabNav items={NAV} label="Agent workspace" />
      {children}
    </AppShell>
  );
}
