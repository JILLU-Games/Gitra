/// <reference lib="dom" />

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Download,
  FolderOpen,
  PieChart,
  Play,
  RefreshCw,
  StepForward,
} from "lucide-react";

import {
  BUILTIN_R2_STORAGE_ID,
  formatStorageBytes,
  type StorageAccountSummary,
} from "@/shared/storage/accounts";
import { formatRelativeTime } from "@/shared/web";
import { Badge, Button, EmptyState, ErrorBanner, showToast } from "@/client/components/ui";
import type { StorageAnalysisReportData } from "./types";

const scanSelectClasses =
  "h-8 w-full rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fg focus:border-fgMuted focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto";

const scanInputClasses =
  "h-8 w-full rounded-none border border-border bg-canvas px-2.5 font-mono text-[12px] text-fg placeholder:text-fgMuted focus:border-fgMuted focus:outline-none disabled:opacity-50 sm:w-44";

type AnalysisSectionProps = {
  accounts: StorageAccountSummary[];
  accountId: string;
  onSelectAccount: (accountId: string) => void;
  onInspectPrefix: (accountId: string, prefix: string) => void;
};

type AnalysisResponse =
  { ok: true; report: StorageAnalysisReportData } | { ok: false; reason?: string; error?: string };

function mergeAnalysisReports(
  previous: StorageAnalysisReportData,
  next: StorageAnalysisReportData
): StorageAnalysisReportData {
  const prefixMap = new Map<string, { objectCount: number; totalBytes: number }>();
  for (const row of [...previous.topPrefixes, ...next.topPrefixes]) {
    const cur = prefixMap.get(row.prefix) ?? { objectCount: 0, totalBytes: 0 };
    cur.objectCount += row.objectCount;
    cur.totalBytes += row.totalBytes;
    prefixMap.set(row.prefix, cur);
  }
  const topPrefixes = Array.from(prefixMap.entries())
    .map(([prefix, stats]) => ({ prefix, ...stats }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.objectCount - a.objectCount)
    .slice(0, 20);

  const largestMap = new Map<string, StorageAnalysisReportData["largestObjects"][number]>();
  for (const item of [...previous.largestObjects, ...next.largestObjects]) {
    largestMap.set(item.key, item);
  }
  const largestObjects = Array.from(largestMap.values())
    .sort((a, b) => b.size - a.size)
    .slice(0, 20);

  const orphanMap = new Map<string, { objectCount: number; totalBytes: number; prefix: string }>();
  for (const item of [...previous.orphanedDoPrefixes, ...next.orphanedDoPrefixes]) {
    const cur = orphanMap.get(item.doId) ?? {
      prefix: item.prefix,
      objectCount: 0,
      totalBytes: 0,
    };
    cur.objectCount += item.objectCount;
    cur.totalBytes += item.totalBytes;
    orphanMap.set(item.doId, cur);
  }
  const orphanedDoPrefixes = Array.from(orphanMap.entries())
    .map(([doId, stats]) => ({ doId, ...stats }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.objectCount - a.objectCount);

  return {
    accountId: next.accountId,
    prefix: next.prefix,
    pagesScanned: previous.pagesScanned + next.pagesScanned,
    maxPages: next.maxPages,
    scannedObjects: previous.scannedObjects + next.scannedObjects,
    scannedBytes: previous.scannedBytes + next.scannedBytes,
    truncated: next.truncated,
    nextCursor: next.nextCursor,
    budgetExhausted: next.budgetExhausted,
    categories: {
      gitPacks: {
        count: previous.categories.gitPacks.count + next.categories.gitPacks.count,
        bytes: previous.categories.gitPacks.bytes + next.categories.gitPacks.bytes,
      },
      gitLoose: {
        count: previous.categories.gitLoose.count + next.categories.gitLoose.count,
        bytes: previous.categories.gitLoose.bytes + next.categories.gitLoose.bytes,
      },
      siteAssets: {
        count: previous.categories.siteAssets.count + next.categories.siteAssets.count,
        bytes: previous.categories.siteAssets.bytes + next.categories.siteAssets.bytes,
      },
      general: {
        count: previous.categories.general.count + next.categories.general.count,
        bytes: previous.categories.general.bytes + next.categories.general.bytes,
      },
    },
    topPrefixes,
    largestObjects,
    orphanScanSupported: next.orphanScanSupported,
    activeRepositoryDoCount: next.activeRepositoryDoCount,
    orphanedDoPrefixes,
  };
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

export function AnalysisSection({
  accounts,
  accountId,
  onSelectAccount,
  onInspectPrefix,
}: AnalysisSectionProps) {
  const [prefix, setPrefix] = useState("");
  const [maxPages, setMaxPages] = useState("5");
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<StorageAnalysisReportData | null>(null);

  const selectedAccount = useMemo(
    () => accounts.find((acc) => acc.id === accountId) ?? accounts[0] ?? null,
    [accounts, accountId]
  );

  const runAnalysis = useCallback(
    async (opts: { cursor?: string | null; append?: boolean }) => {
      if (!selectedAccount || !selectedAccount.enabled) return;
      setScanning(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set("accountId", selectedAccount.id);
        params.set("maxPages", maxPages);
        if (prefix.trim()) params.set("prefix", prefix.trim());
        if (opts.cursor) params.set("cursor", opts.cursor);

        const res = await fetch(`/admin/api/storage/analysis?${params.toString()}`, {
          credentials: "same-origin",
        });
        const body = (await res.json().catch(() => null)) as AnalysisResponse | null;
        if (!res.ok || !body || !body.ok) {
          const msg =
            (body && !body.ok && body.error) || `Storage analysis failed (HTTP ${res.status}).`;
          setError(msg);
          showToast({ tone: "error", title: "Analysis failed", message: msg });
          return;
        }

        if (opts.append) {
          setReport((prev) => (prev ? mergeAnalysisReports(prev, body.report) : body.report));
        } else {
          setReport(body.report);
        }
      } catch {
        setError("Network error while analyzing storage bucket.");
      } finally {
        setScanning(false);
      }
    },
    [selectedAccount, maxPages, prefix]
  );

  useEffect(() => {
    setReport(null);
    if (selectedAccount?.enabled && selectedAccount.credentialStatus !== "key_mismatch") {
      void runAnalysis({ append: false });
    }
  }, [accountId, selectedAccount?.enabled, selectedAccount?.credentialStatus, runAnalysis]);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runAnalysis({ append: false });
  }

  const categoryRows = useMemo(() => {
    if (!report) return [];
    return [
      {
        label: "Git Packs (.pack / .idx / .refs)",
        stats: report.categories.gitPacks,
        barClass: "bg-accent",
      },
      {
        label: "Git Loose Objects",
        stats: report.categories.gitLoose,
        barClass: "bg-indigo-400",
      },
      {
        label: "Site Branding Assets",
        stats: report.categories.siteAssets,
        barClass: "bg-amber-400",
      },
      {
        label: "General Workspace Objects",
        stats: report.categories.general,
        barClass: "bg-emerald-400",
      },
    ];
  }, [report]);

  const totalOrphanBytes = useMemo(
    () => report?.orphanedDoPrefixes.reduce((sum, item) => sum + item.totalBytes, 0) ?? 0,
    [report]
  );

  return (
    <div className="space-y-3.5">
      {/* Scan Control Strip */}
      <form
        onSubmit={handleFormSubmit}
        className="flex flex-wrap items-center justify-between gap-2.5 border border-border bg-surface p-3"
      >
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <select
            value={selectedAccount?.id ?? BUILTIN_R2_STORAGE_ID}
            onChange={(e) => onSelectAccount(e.target.value)}
            aria-label="Select storage account for analysis"
            className={`${scanSelectClasses} sm:min-w-[230px]`}
          >
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id} disabled={!acc.enabled}>
                {acc.name} ({acc.bucket}){!acc.enabled ? " [Disabled]" : ""}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            placeholder="Optional prefix (e.g. do/)"
            aria-label="Analysis prefix filter"
            className={scanInputClasses}
          />

          <select
            value={maxPages}
            onChange={(e) => setMaxPages(e.target.value)}
            aria-label="Pages per scan batch"
            className={scanSelectClasses}
          >
            <option value="2">2 pages / batch</option>
            <option value="5">5 pages / batch</option>
            <option value="10">10 pages / batch</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report?.truncated && report.nextCursor ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={scanning}
              onClick={() => void runAnalysis({ cursor: report.nextCursor, append: true })}
            >
              <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{scanning ? "Scanning…" : "Continue Scan"}</span>
            </Button>
          ) : null}

          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={scanning || !selectedAccount?.enabled}
          >
            {report ? (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{scanning ? "Analyzing…" : report ? "Rescan" : "Run Analysis"}</span>
          </Button>
        </div>
      </form>

      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      {!report && scanning ? (
        <div className="border border-border bg-surface p-6 text-center text-[12px] text-fgMuted">
          Scanning storage metadata cleanly within Workers subrequest budget…
        </div>
      ) : !report ? (
        <EmptyState
          icon={<PieChart className="h-4 w-4" aria-hidden="true" />}
          title="No analysis report loaded"
          detail="Select an enabled storage account and click Run Analysis to inspect storage breakdown and orphaned prefixes."
        />
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="border border-border bg-surface px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
                Scanned Objects
              </div>
              <div className="mt-0.5 font-mono text-[18px] font-semibold tabular-nums text-fg">
                {report.scannedObjects.toLocaleString()}
              </div>
            </div>
            <div className="border border-border bg-surface px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
                Scanned Volume
              </div>
              <div className="mt-0.5 font-mono text-[18px] font-semibold tabular-nums text-fg">
                {formatStorageBytes(report.scannedBytes)}
              </div>
            </div>
            <div className="border border-border bg-surface px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
                Scan Coverage
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[16px] font-semibold tabular-nums text-fgBody">
                <span>{report.pagesScanned} pg</span>
                {report.truncated ? (
                  <Badge variant="warning">
                    {report.budgetExhausted ? "Budget cap" : "More pages"}
                  </Badge>
                ) : (
                  <Badge variant="success">Complete</Badge>
                )}
              </div>
            </div>
            <div className="border border-border bg-surface px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-fgMuted">
                Orphan DO Prefixes
              </div>
              <div
                className={`mt-0.5 font-mono text-[18px] font-semibold tabular-nums ${
                  report.orphanedDoPrefixes.length > 0 ? "text-amber-300" : "text-fgMuted"
                }`}
              >
                {report.orphanScanSupported ? report.orphanedDoPrefixes.length : "N/A"}
              </div>
            </div>
          </div>

          {/* Storage Categories */}
          <section className="border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
              <h3 className="m-0 text-[13px] font-semibold text-fg">Storage Breakdown</h3>
              <span className="font-mono text-[11px] text-fgMuted">
                {report.prefix ? `prefix: ${report.prefix}` : "bucket root"}
              </span>
            </div>
            <div className="space-y-3 p-3.5">
              {categoryRows.map((cat) => {
                const percent = pct(cat.stats.bytes, report.scannedBytes);
                return (
                  <div key={cat.label} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="text-fgBody">{cat.label}</span>
                      <span className="font-mono text-[11px] tabular-nums text-fgMuted">
                        {cat.stats.count.toLocaleString()} objs ·{" "}
                        <span className="font-medium text-fg">
                          {formatStorageBytes(cat.stats.bytes)}
                        </span>{" "}
                        ({percent}%)
                      </span>
                    </div>
                    <div className="h-2 w-full bg-canvas">
                      <div className={`h-full ${cat.barClass}`} style={{ width: `${percent}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Orphaned DO Prefixes (REPO_BUCKET only) */}
          {report.orphanScanSupported ? (
            <section className="border border-border bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
                <div className="flex items-center gap-2">
                  <AlertTriangle
                    className={`h-3.5 w-3.5 ${
                      report.orphanedDoPrefixes.length > 0 ? "text-amber-400" : "text-fgMuted"
                    }`}
                    aria-hidden="true"
                  />
                  <h3 className="m-0 text-[13px] font-semibold text-fg">
                    Orphaned Git DO Prefixes
                  </h3>
                </div>
                <span className="font-mono text-[11px] text-fgMuted">
                  {report.activeRepositoryDoCount} active D1 repos ·{" "}
                  {report.orphanedDoPrefixes.length} orphan(s) (
                  {formatStorageBytes(totalOrphanBytes)})
                </span>
              </div>
              {report.orphanedDoPrefixes.length === 0 ? (
                <div className="p-3.5 text-[12px] text-fgMuted">
                  All scanned <code className="font-mono">do/&lt;id&gt;/</code> prefixes map cleanly
                  to active repositories in D1.
                </div>
              ) : (
                <div className="divide-y divide-borderSubtle">
                  {report.orphanedDoPrefixes.map((orphan) => (
                    <div
                      key={orphan.doId}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12px]"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono text-fg">{orphan.prefix}</div>
                        <div className="font-mono text-[11px] text-fgMuted">
                          {orphan.objectCount} objects · {formatStorageBytes(orphan.totalBytes)}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => onInspectPrefix(report.accountId, orphan.prefix)}
                      >
                        <FolderOpen className="h-3 w-3" aria-hidden="true" />
                        <span>Inspect in Files</span>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ) : null}

          {/* Top Prefixes & Largest Objects */}
          <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
            <section className="border border-border bg-surface">
              <div className="border-b border-border px-3.5 py-2.5">
                <h3 className="m-0 text-[13px] font-semibold text-fg">Top Prefixes (by Bytes)</h3>
              </div>
              {report.topPrefixes.length === 0 ? (
                <div className="p-3.5 text-[12px] text-fgMuted">No prefixes found in scan.</div>
              ) : (
                <div className="divide-y divide-borderSubtle">
                  {report.topPrefixes.map((stat) => (
                    <div
                      key={stat.prefix}
                      className="flex items-center justify-between gap-2 px-3.5 py-2 text-[12px]"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onInspectPrefix(
                            report.accountId,
                            stat.prefix === "(root)" ? "" : stat.prefix
                          )
                        }
                        className="truncate text-left font-mono text-accent hover:underline"
                      >
                        {stat.prefix}
                      </button>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-fgMuted">
                        {stat.objectCount} ·{" "}
                        <span className="text-fg">{formatStorageBytes(stat.totalBytes)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="border border-border bg-surface">
              <div className="border-b border-border px-3.5 py-2.5">
                <h3 className="m-0 text-[13px] font-semibold text-fg">Top 20 Largest Files</h3>
              </div>
              {report.largestObjects.length === 0 ? (
                <div className="p-3.5 text-[12px] text-fgMuted">No files scanned yet.</div>
              ) : (
                <div className="divide-y divide-borderSubtle">
                  {report.largestObjects.map((item) => {
                    const href = `/admin/api/storage/files/download?accountId=${encodeURIComponent(
                      report.accountId
                    )}&key=${encodeURIComponent(item.key)}`;
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 px-3.5 py-2 text-[12px]"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-mono text-fg">{item.key}</div>
                          <div className="text-[10px] text-fgMuted">
                            {item.category}
                            {item.lastModified ? ` · ${formatRelativeTime(item.lastModified)}` : ""}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-[11px] tabular-nums text-fgBody">
                            {formatStorageBytes(item.size)}
                          </span>
                          <a
                            href={href}
                            download
                            title="Download object"
                            className="inline-flex h-6 w-6 items-center justify-center border border-border bg-canvas text-fgMuted no-underline hover:bg-surfaceHover hover:text-fg"
                          >
                            <Download className="h-3 w-3" aria-hidden="true" />
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
