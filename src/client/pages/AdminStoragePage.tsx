import {
  AdminSettingsLayout,
  type AdminNavCounts,
  type AdminSettingsSection,
} from "@/client/components/AdminSettingsLayout";
import { AdminStorageIsland, type AdminStorageSection } from "@/client/islands/admin-storage";
import { IslandHost } from "@/client/server/IslandHost";
import type { StorageAccountSummary } from "@/shared/storage/accounts";

export type AdminStoragePageProps = {
  section: AdminStorageSection;
  initialAccountId: string;
  initialPrefix?: string;
  initialAccounts: StorageAccountSummary[];
  counts?: AdminNavCounts;
};

const SECTION_META: Record<
  AdminStorageSection,
  {
    layoutActive: AdminSettingsSection;
    title: string;
    subtitle: string;
  }
> = {
  accounts: {
    layoutActive: "storage-accounts",
    title: "R2 / S3 Accounts",
    subtitle:
      "Manage Worker R2 and external public or private S3-compatible storage buckets with live connection probes.",
  },
  files: {
    layoutActive: "storage-files",
    title: "R2 Files Manager",
    subtitle:
      "Browse object prefixes, upload workspace files, stream downloads, generate presigned links, and guard Git do/ storage.",
  },
  analysis: {
    layoutActive: "storage-analysis",
    title: "R2 Analysis",
    subtitle:
      "Inspect bucket storage distribution across Git packs, site assets, general files, largest objects, and orphaned DO prefixes.",
  },
};

export function AdminStoragePage({
  section,
  initialAccountId,
  initialPrefix = "",
  initialAccounts,
  counts,
}: AdminStoragePageProps) {
  const meta = SECTION_META[section];

  return (
    <AdminSettingsLayout active={meta.layoutActive} counts={counts}>
      <div className="space-y-4">
        <header className="border-b border-border pb-3.5">
          <h1 className="m-0 text-[18px] font-semibold tracking-tight text-fg">{meta.title}</h1>
          <p className="m-0 mt-0.5 text-[12px] text-fgMuted">{meta.subtitle}</p>
        </header>

        <IslandHost
          name="admin-storage"
          props={{
            section,
            initialAccountId,
            initialPrefix,
            initialAccounts,
          }}
        >
          <AdminStorageIsland
            section={section}
            initialAccountId={initialAccountId}
            initialPrefix={initialPrefix}
            initialAccounts={initialAccounts}
          />
        </IslandHost>
      </div>
    </AdminSettingsLayout>
  );
}
