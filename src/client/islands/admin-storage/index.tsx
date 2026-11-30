/// <reference lib="dom" />

import { useState } from "react";
import { Database, FolderOpen, PieChart } from "lucide-react";

import type { StorageAccountSummary } from "@/shared/storage/accounts";
import { hydrateIsland } from "@/client/hydrate";
import { AccountsSection } from "./AccountsSection";
import { AnalysisSection } from "./AnalysisSection";
import { FilesManagerSection } from "./FilesManagerSection";
import type { AdminStorageIslandProps, AdminStorageSection } from "./types";

export type { AdminStorageIslandProps, AdminStorageSection };

const STORAGE_TABS: ReadonlyArray<{
  key: AdminStorageSection;
  label: string;
  href: string;
  icon: typeof Database;
}> = [
  { key: "accounts", label: "R2/S3 Accounts", href: "/admin/storage", icon: Database },
  { key: "files", label: "R2 Files Manager", href: "/admin/storage/files", icon: FolderOpen },
  { key: "analysis", label: "R2 Analysis", href: "/admin/storage/analysis", icon: PieChart },
];

export function AdminStorageIsland({
  section,
  initialAccountId,
  initialPrefix = "",
  initialAccounts,
}: AdminStorageIslandProps) {
  const [accounts, setAccounts] = useState<StorageAccountSummary[]>(initialAccounts);
  const [selectedAccountId, setSelectedAccountId] = useState(initialAccountId);
  const [filesPrefix, setFilesPrefix] = useState(initialPrefix);

  function updateBrowserUrl(
    targetSection: AdminStorageSection,
    accountId: string,
    prefix?: string
  ) {
    if (typeof window === "undefined") return;
    const base =
      targetSection === "accounts"
        ? "/admin/storage"
        : targetSection === "files"
          ? "/admin/storage/files"
          : "/admin/storage/analysis";
    const params = new URLSearchParams();
    if (targetSection !== "accounts" && accountId) {
      params.set("accountId", accountId);
    }
    if (targetSection === "files" && prefix) {
      params.set("prefix", prefix);
    }
    const qs = params.toString();
    const targetUrl = qs ? `${base}?${qs}` : base;
    window.location.assign(targetUrl);
  }

  function handleAccountChange(nextAccountId: string) {
    setSelectedAccountId(nextAccountId);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("accountId", nextAccountId);
      window.history.replaceState(null, "", url.toString());
    }
  }

  return (
    <div className="space-y-4">
      {/* Compact Workspace Sub-Navigation Strip */}
      <nav
        aria-label="Storage workspace sections"
        className="flex flex-wrap items-center gap-1 border-b border-border pb-2"
      >
        {STORAGE_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.key;
          const href =
            tab.key === "accounts"
              ? tab.href
              : `${tab.href}?accountId=${encodeURIComponent(selectedAccountId)}`;
          return (
            <a
              key={tab.key}
              href={href}
              aria-current={active ? "page" : undefined}
              className={`inline-flex h-8 items-center gap-1.5 border px-2.5 text-[12px] no-underline transition-colors ${
                active
                  ? "border-accent bg-surfaceHover font-medium text-fg"
                  : "border-border bg-surface text-fgBody hover:bg-surfaceHover hover:text-fg"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
            </a>
          );
        })}
      </nav>

      {section === "accounts" ? (
        <AccountsSection
          accounts={accounts}
          onAccountsChange={setAccounts}
          onNavigateSection={(target, accId) => updateBrowserUrl(target, accId)}
        />
      ) : section === "files" ? (
        <FilesManagerSection
          accounts={accounts}
          accountId={selectedAccountId}
          initialPrefix={filesPrefix}
          onSelectAccount={(accId) => {
            setFilesPrefix("");
            handleAccountChange(accId);
          }}
        />
      ) : (
        <AnalysisSection
          accounts={accounts}
          accountId={selectedAccountId}
          onSelectAccount={handleAccountChange}
          onInspectPrefix={(accId, prefix) => updateBrowserUrl("files", accId, prefix)}
        />
      )}
    </div>
  );
}

export function initAdminStorageIsland() {
  hydrateIsland<AdminStorageIslandProps>("admin-storage", AdminStorageIsland);
}
