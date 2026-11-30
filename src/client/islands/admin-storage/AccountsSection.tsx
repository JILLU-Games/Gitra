/// <reference lib="dom" />

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Database,
  FolderOpen,
  Lock,
  Pencil,
  PieChart,
  PlugZap,
  Plus,
  Power,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";

import {
  BUILTIN_R2_STORAGE_ID,
  type StorageAccessMode,
  type StorageAccountSummary,
  type StorageProvider,
  type StorageTestConnectionResult,
} from "@/shared/storage/accounts";
import { formatRelativeTime } from "@/shared/web";
import {
  Badge,
  Button,
  ConfirmModal,
  EmptyState,
  ErrorBanner,
  showToast,
} from "@/client/components/ui";
import { AccountFormModal } from "./AccountFormModal";
import type { AccountTestDiagnosticState } from "./types";

const compactSearchClasses =
  "h-8 w-full rounded-none border border-border bg-canvas pr-3 pl-8 text-[12px] text-fg placeholder:text-fgMuted focus:border-fgMuted focus:outline-none disabled:opacity-50";

const compactSelectClasses =
  "h-8 w-full rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fg focus:border-fgMuted focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto";

type AccountsSectionProps = {
  accounts: StorageAccountSummary[];
  onAccountsChange: (next: StorageAccountSummary[]) => void;
  onNavigateSection: (section: "files" | "analysis", accountId: string) => void;
};

type AccountsListResponse =
  { ok: true; accounts: StorageAccountSummary[] } | { ok: false; error?: string };

type AccountTestResponse =
  | { ok: true; accountId: string | null; result: StorageTestConnectionResult }
  | { ok: false; error?: string };

function providerLabel(provider: StorageProvider): string {
  switch (provider) {
    case "r2":
      return "Cloudflare R2";
    case "s3":
      return "AWS S3";
    default:
      return "S3 Compatible";
  }
}

function accessModeLabel(mode: StorageAccessMode): string {
  switch (mode) {
    case "public":
      return "Public RO";
    case "public-write":
      return "Public R/W";
    default:
      return "Private";
  }
}

function statusBadge(account: StorageAccountSummary) {
  if (!account.enabled) {
    return <Badge variant="default">Disabled</Badge>;
  }
  if (account.credentialStatus === "key_mismatch") {
    return <Badge variant="error">Key mismatch</Badge>;
  }
  if (account.credentialStatus === "missing_secret") {
    return <Badge variant="warning">Missing secret</Badge>;
  }
  if (account.lastStatus === "connected") {
    const latency =
      typeof account.lastLatencyMs === "number" ? ` · ${account.lastLatencyMs}ms` : "";
    return <Badge variant="success">Connected{latency}</Badge>;
  }
  if (account.lastStatus === "error") {
    return <Badge variant="error">Error</Badge>;
  }
  return <Badge variant="default">Untested</Badge>;
}

export function AccountsSection({
  accounts,
  onAccountsChange,
  onNavigateSection,
}: AccountsSectionProps) {
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<"all" | StorageProvider>("all");
  const [modeFilter, setModeFilter] = useState<"all" | StorageAccessMode>("all");
  const [refreshing, setRefreshing] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<AccountTestDiagnosticState | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<StorageAccountSummary | null>(null);

  const [deletingAccount, setDeletingAccount] = useState<StorageAccountSummary | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const metrics = useMemo(() => {
    const total = accounts.length;
    const connected = accounts.filter(
      (a) => a.enabled && a.lastStatus === "connected" && a.credentialStatus !== "key_mismatch"
    ).length;
    const publicBuckets = accounts.filter((a) => a.accessMode !== "private").length;
    const issues = accounts.filter(
      (a) =>
        a.credentialStatus === "key_mismatch" ||
        a.credentialStatus === "missing_secret" ||
        a.lastStatus === "error"
    ).length;
    return { total, connected, publicBuckets, issues };
  }, [accounts]);

  const mismatchAccounts = useMemo(
    () => accounts.filter((a) => a.credentialStatus === "key_mismatch"),
    [accounts]
  );

  const filteredAccounts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return accounts.filter((acc) => {
      if (providerFilter !== "all" && acc.provider !== providerFilter) return false;
      if (modeFilter !== "all" && acc.accessMode !== modeFilter) return false;
      if (!q) return true;
      return (
        acc.name.toLowerCase().includes(q) ||
        acc.bucket.toLowerCase().includes(q) ||
        acc.endpointUrl.toLowerCase().includes(q) ||
        acc.basePrefix.toLowerCase().includes(q) ||
        acc.notes.toLowerCase().includes(q)
      );
    });
  }, [accounts, query, providerFilter, modeFilter]);

  async function refreshAccounts() {
    if (refreshing) return;
    setRefreshing(true);
    setBannerError(null);
    try {
      const res = await fetch("/admin/api/storage/accounts", {
        credentials: "same-origin",
      });
      const body = (await res.json().catch(() => null)) as AccountsListResponse | null;
      if (!res.ok || !body || !body.ok) {
        const msg =
          (body && !body.ok && body.error) || `Failed to reload accounts (HTTP ${res.status}).`;
        setBannerError(msg);
        showToast({ tone: "error", title: "Refresh failed", message: msg });
        return;
      }
      onAccountsChange(body.accounts);
    } catch {
      const msg = "Network error while refreshing storage accounts.";
      setBannerError(msg);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleTestAccount(account: StorageAccountSummary) {
    if (testingId) return;
    setTestingId(account.id);
    setBannerError(null);
    try {
      const res = await fetch("/admin/api/storage/accounts/test", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id }),
      });
      const body = (await res.json().catch(() => null)) as AccountTestResponse | null;
      if (!res.ok || !body || !body.ok) {
        const msg =
          (body && !body.ok && body.error) ||
          `Connection test failed for ${account.name} (HTTP ${res.status}).`;
        setBannerError(msg);
        showToast({ tone: "error", title: "Test failed", message: msg });
        return;
      }

      setDiagnostic({ accountId: account.id, result: body.result });
      onAccountsChange(
        accounts.map((item) =>
          item.id === account.id
            ? {
                ...item,
                lastStatus: body.result.ok ? "connected" : "error",
                lastCheckedAt: Date.now(),
                lastLatencyMs: body.result.latencyMs,
                lastError: body.result.ok ? "" : body.result.message,
              }
            : item
        )
      );
      showToast({
        tone: body.result.ok ? "success" : "error",
        title: `${account.name}: ${body.result.ok ? "Connected" : "Probe error"}`,
        message: body.result.message,
      });
    } catch {
      const msg = `Network error while testing ${account.name}.`;
      setBannerError(msg);
      showToast({ tone: "error", title: "Test failed", message: msg });
    } finally {
      setTestingId(null);
    }
  }

  async function handleToggleEnabled(account: StorageAccountSummary) {
    if (account.readOnlyConfig || togglingId) return;
    setTogglingId(account.id);
    try {
      const res = await fetch(`/admin/api/storage/accounts/${encodeURIComponent(account.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !account.enabled }),
      });
      const body = (await res.json().catch(() => null)) as
        { ok: true; account: StorageAccountSummary } | { ok: false; error?: string } | null;
      if (!res.ok || !body || !body.ok) {
        const msg = (body && !body.ok && body.error) || `Update failed (HTTP ${res.status}).`;
        showToast({ tone: "error", title: "Toggle failed", message: msg });
        return;
      }
      onAccountsChange(accounts.map((item) => (item.id === account.id ? body.account : item)));
      showToast({
        tone: "success",
        title: body.account.enabled ? "Account enabled" : "Account disabled",
        message: body.account.name,
      });
    } catch {
      showToast({ tone: "error", title: "Network error", message: "Could not update account." });
    } finally {
      setTogglingId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingAccount || deletingBusy) return;
    setDeletingBusy(true);
    setDeleteError(null);
    try {
      const res = await fetch(
        `/admin/api/storage/accounts/${encodeURIComponent(deletingAccount.id)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        }
      );
      const body = (await res.json().catch(() => null)) as
        { ok: true; deletedId: string } | { ok: false; error?: string } | null;
      if (!res.ok || !body || !body.ok) {
        const msg = (body && !body.ok && body.error) || `Delete failed (HTTP ${res.status}).`;
        setDeleteError(msg);
        return;
      }
      const removedName = deletingAccount.name;
      onAccountsChange(accounts.filter((item) => item.id !== deletingAccount.id));
      if (diagnostic?.accountId === deletingAccount.id) {
        setDiagnostic(null);
      }
      setDeletingAccount(null);
      showToast({ tone: "success", title: "Storage account removed", message: removedName });
    } catch {
      setDeleteError("Network error while removing account.");
    } finally {
      setDeletingBusy(false);
    }
  }

  function handleModalSaved(saved: StorageAccountSummary, mode: "created" | "updated") {
    if (mode === "created") {
      onAccountsChange([...accounts, saved]);
    } else {
      onAccountsChange(accounts.map((item) => (item.id === saved.id ? saved : item)));
    }
    setModalOpen(false);
    setEditingAccount(null);
    showToast({
      tone: "success",
      title: mode === "created" ? "Storage account added" : "Storage account updated",
      message: `${saved.name} (${saved.bucket})`,
    });
  }

  return (
    <div className="space-y-3.5">
      {/* Compact Metric Strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
            Accounts
          </div>
          <div className="mt-0.5 font-mono text-[18px] font-semibold tabular-nums text-fg">
            {metrics.total}
          </div>
        </div>
        <div className="border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
            Connected
          </div>
          <div className="mt-0.5 font-mono text-[18px] font-semibold tabular-nums text-emerald-400">
            {metrics.connected}
          </div>
        </div>
        <div className="border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
            Public Buckets
          </div>
          <div className="mt-0.5 font-mono text-[18px] font-semibold tabular-nums text-fgBody">
            {metrics.publicBuckets}
          </div>
        </div>
        <div className="border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
            Needs Attention
          </div>
          <div
            className={`mt-0.5 font-mono text-[18px] font-semibold tabular-nums ${
              metrics.issues > 0 ? "text-amber-300" : "text-fgMuted"
            }`}
          >
            {metrics.issues}
          </div>
        </div>
      </div>

      {mismatchAccounts.length > 0 ? (
        <ErrorBanner>
          {mismatchAccounts.length} saved storage account(s) (
          {mismatchAccounts.map((a) => a.name).join(", ")}) cannot decrypt stored keys under the
          current SESSION_SECRET. Click Edit on each affected account to re-enter its Access Key ID
          and Secret Access Key.
        </ErrorBanner>
      ) : null}

      {bannerError ? <ErrorBanner>{bannerError}</ErrorBanner> : null}

      {/* Compact Toolbar */}
      <div className="flex flex-col gap-2 border border-border bg-surface p-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1 sm:max-w-xs">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-fgMuted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, bucket, endpoint..."
              aria-label="Filter storage accounts"
              className={compactSearchClasses}
            />
          </div>

          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value as "all" | StorageProvider)}
            aria-label="Filter by provider"
            className={compactSelectClasses}
          >
            <option value="all">All Providers</option>
            <option value="r2">Cloudflare R2</option>
            <option value="s3">AWS S3</option>
            <option value="s3-compatible">S3 Compatible</option>
          </select>

          <select
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as "all" | StorageAccessMode)}
            aria-label="Filter by access mode"
            className={compactSelectClasses}
          >
            <option value="all">All Access</option>
            <option value="private">Private</option>
            <option value="public">Public (RO)</option>
            <option value="public-write">Public (R/W)</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void refreshAccounts()}
            disabled={refreshing}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingAccount(null);
              setModalOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add R2 / S3 Account</span>
          </Button>
        </div>
      </div>

      {/* Live Diagnostic Result Callout */}
      {diagnostic ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-[12px] ${
            diagnostic.result.ok
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border-red-500/30 bg-red-500/10 text-red-300"
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="font-medium">
              {accounts.find((a) => a.id === diagnostic.accountId)?.name ?? diagnostic.accountId}:
            </span>
            <span>{diagnostic.result.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setDiagnostic(null)}
            className="text-[11px] underline opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Accounts List */}
      {filteredAccounts.length === 0 ? (
        <EmptyState
          icon={<Database className="h-4 w-4" aria-hidden="true" />}
          title="No matching storage accounts"
          detail="Adjust your search filter or add a new Cloudflare R2 / S3 / S3-compatible bucket."
        />
      ) : (
        <div className="divide-y divide-border border border-border bg-surface">
          {filteredAccounts.map((acc) => {
            const isBuiltin = acc.id === BUILTIN_R2_STORAGE_ID || acc.readOnlyConfig;
            const isTesting = testingId === acc.id;
            const isToggling = togglingId === acc.id;
            return (
              <div
                key={acc.id}
                data-account-id={acc.id}
                className="flex flex-col justify-between gap-3 p-3.5 lg:flex-row lg:items-center"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Database className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                    <span className="text-[13px] font-semibold text-fg">{acc.name}</span>
                    <Badge variant="accent">{providerLabel(acc.provider)}</Badge>
                    <Badge variant={acc.accessMode === "private" ? "default" : "warning"}>
                      {accessModeLabel(acc.accessMode)}
                    </Badge>
                    {isBuiltin ? (
                      <Badge variant="default">
                        <Lock className="mr-1 h-2.5 w-2.5" aria-hidden="true" />
                        Worker Binding
                      </Badge>
                    ) : null}
                    {statusBadge(acc)}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-fgMuted">
                    <span>
                      bucket: <span className="text-fgBody">{acc.bucket}</span>
                    </span>
                    {acc.basePrefix ? (
                      <span>
                        prefix: <span className="text-fgBody">{acc.basePrefix}</span>
                      </span>
                    ) : null}
                    <span>
                      region: <span className="text-fgBody">{acc.region}</span>
                    </span>
                    <span>
                      key:{" "}
                      <span className="text-fgBody">
                        {acc.accessKeyPreview ||
                          (acc.accessMode === "private" ? "(missing)" : "(unsigned public)")}
                      </span>
                    </span>
                  </div>

                  <div className="truncate font-mono text-[11px] text-fgMuted">
                    {acc.endpointUrl}
                  </div>

                  {acc.lastError && acc.lastStatus === "error" ? (
                    <div className="text-[11px] text-red-400">Last error: {acc.lastError}</div>
                  ) : acc.notes ? (
                    <div className="text-[11px] text-fgMuted">{acc.notes}</div>
                  ) : null}

                  {acc.lastCheckedAt ? (
                    <div className="text-[10px] text-fgMuted">
                      Checked {formatRelativeTime(acc.lastCheckedAt)}
                    </div>
                  ) : null}
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-1.5 lg:shrink-0">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleTestAccount(acc)}
                    disabled={isTesting}
                  >
                    <PlugZap className="h-3 w-3" aria-hidden="true" />
                    <span>{isTesting ? "Testing…" : "Test"}</span>
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigateSection("files", acc.id)}
                    disabled={!acc.enabled}
                  >
                    <FolderOpen className="h-3 w-3" aria-hidden="true" />
                    <span>Files</span>
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => onNavigateSection("analysis", acc.id)}
                    disabled={!acc.enabled}
                  >
                    <PieChart className="h-3 w-3" aria-hidden="true" />
                    <span>Analyze</span>
                  </Button>

                  {!isBuiltin ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setEditingAccount(acc);
                          setModalOpen(true);
                        }}
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                        <span>Edit</span>
                      </Button>

                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleToggleEnabled(acc)}
                        disabled={isToggling}
                        title={acc.enabled ? "Disable account" : "Enable account"}
                      >
                        <Power className="h-3 w-3" aria-hidden="true" />
                        <span>{acc.enabled ? "Disable" : "Enable"}</span>
                      </Button>

                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          setDeleteError(null);
                          setDeletingAccount(acc);
                        }}
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        <span>Remove</span>
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <AccountFormModal
        open={modalOpen}
        editingAccount={editingAccount}
        onClose={() => {
          setModalOpen(false);
          setEditingAccount(null);
        }}
        onSaved={handleModalSaved}
      />

      <ConfirmModal
        open={deletingAccount !== null}
        title="Remove R2 / S3 Account"
        description={
          deletingAccount
            ? `Remove "${deletingAccount.name}" (${deletingAccount.bucket}) from the Admin Storage Workspace?\n\nThis only removes saved connection metadata and encrypted keys from D1. Remote bucket objects are NOT deleted.`
            : ""
        }
        confirmLabel="Remove Account"
        variant="danger"
        busy={deletingBusy}
        error={deleteError}
        onCancel={() => {
          if (!deletingBusy) {
            setDeletingAccount(null);
            setDeleteError(null);
          }
        }}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
