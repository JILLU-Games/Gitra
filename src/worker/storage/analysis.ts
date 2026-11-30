import { listAllRepositoriesWithNamespaces } from "@/worker/db/d1/dal";
import type { Db } from "@/worker/db/d1/client";
import { createLogger } from "@/worker/common/logger";
import { getDoIdFromPath } from "@/worker/keys";
import { DEFAULT_SUBREQUEST_BUDGET } from "@/worker/git/operations/limits";
import { isBrandAssetKey, isProtectedGitKey } from "@/shared/storage/accounts";

import {
  listStorageObjects,
  type StorageDriverContext,
  type StorageTargetDescriptor,
} from "./client";

/**
 * Bounded paginated storage analysis engine (`S-05`).
 *
 * Scans up to `maxPages` (clamped `1..10`) per request while reserving subrequest
 * headroom so huge buckets return clean incremental cursors instead of hitting
 * Workers subrequest limits (`Error 1102`).
 */

const MAX_ANALYSIS_PAGES = 10;
const DEFAULT_ANALYSIS_PAGES = 5;
const ANALYSIS_PAGE_SIZE = 500;
const ANALYSIS_SUBREQUEST_HEADROOM = 100;
const TOP_PREFIX_LIMIT = 20;
const LARGEST_OBJECT_LIMIT = 20;

export type StorageAnalysisCategory = "git-pack" | "git-loose" | "brand-asset" | "general";

export type StorageAnalysisLargestObject = {
  key: string;
  size: number;
  lastModified: number | null;
  category: StorageAnalysisCategory;
  protectedGit: boolean;
};

export type StorageAnalysisPrefixStat = {
  prefix: string;
  objectCount: number;
  totalBytes: number;
};

export type StorageOrphanDoPrefix = {
  doId: string;
  prefix: string;
  objectCount: number;
  totalBytes: number;
};

export type StorageAnalysisReport = {
  accountId: string;
  prefix: string;
  pagesScanned: number;
  maxPages: number;
  scannedObjects: number;
  scannedBytes: number;
  truncated: boolean;
  nextCursor: string | null;
  budgetExhausted: boolean;
  categories: {
    gitPacks: { count: number; bytes: number };
    gitLoose: { count: number; bytes: number };
    siteAssets: { count: number; bytes: number };
    general: { count: number; bytes: number };
  };
  topPrefixes: StorageAnalysisPrefixStat[];
  largestObjects: StorageAnalysisLargestObject[];
  orphanScanSupported: boolean;
  activeRepositoryDoCount: number;
  orphanedDoPrefixes: StorageOrphanDoPrefix[];
};

function classifyStorageCategory(key: string): StorageAnalysisCategory {
  if (isProtectedGitKey(key)) {
    if (key.endsWith(".pack") || key.endsWith(".idx") || key.endsWith(".refs")) {
      return "git-pack";
    }
    return "git-loose";
  }
  if (isBrandAssetKey(key)) {
    return "brand-asset";
  }
  return "general";
}

function prefixBucketForScan(key: string, scanPrefix: string): string {
  const clean = key.replace(/^\/+/, "");
  if (scanPrefix && clean.startsWith(scanPrefix)) {
    const rest = clean.slice(scanPrefix.length).replace(/^\/+/, "");
    const nextSlash = rest.indexOf("/");
    if (nextSlash > 0) {
      return `${scanPrefix}${rest.slice(0, nextSlash)}/`;
    }
    return scanPrefix;
  }
  const slashIdx = clean.indexOf("/");
  if (slashIdx <= 0) return "(root)";
  return `${clean.slice(0, slashIdx)}/`;
}

function hasAnalysisBudgetHeadroom(ctx: StorageDriverContext): boolean {
  const cur = ctx.cacheCtx?.memo?.subreqBudget ?? DEFAULT_SUBREQUEST_BUDGET;
  return cur > ANALYSIS_SUBREQUEST_HEADROOM;
}

export async function analyzeStorageAccount(params: {
  ctx: StorageDriverContext;
  db: Db;
  target: StorageTargetDescriptor;
  accountId: string;
  prefix?: string;
  cursor?: string;
  maxPages?: number;
}): Promise<
  | { ok: true; report: StorageAnalysisReport }
  | { ok: false; status: number; errorCode: string; message: string }
> {
  const { ctx, db, target, accountId } = params;
  const maxPages = Math.max(
    1,
    Math.min(MAX_ANALYSIS_PAGES, Math.floor(params.maxPages ?? DEFAULT_ANALYSIS_PAGES))
  );
  const scanPrefix = params.prefix?.trim() ?? "";
  const isBuiltinR2 = target.kind === "builtin-r2";
  const orphanScanSupported =
    isBuiltinR2 && (!scanPrefix || scanPrefix.startsWith("do/") || scanPrefix === "do");
  const logger = createLogger(ctx.env.LOG_LEVEL, { service: "StorageAnalysis" });

  let activeDoIds = new Set<string>();
  if (orphanScanSupported) {
    const repoRows = await listAllRepositoriesWithNamespaces(db);
    activeDoIds = new Set(repoRows.map((row) => ctx.env.REPO_DO.idFromName(row.doName).toString()));
  }

  let pagesScanned = 0;
  let currentCursor: string | undefined = params.cursor?.trim() || undefined;
  let scannedObjects = 0;
  let scannedBytes = 0;
  let truncated = false;
  let budgetExhausted = false;

  const categories: StorageAnalysisReport["categories"] = {
    gitPacks: { count: 0, bytes: 0 },
    gitLoose: { count: 0, bytes: 0 },
    siteAssets: { count: 0, bytes: 0 },
    general: { count: 0, bytes: 0 },
  };
  const prefixMap = new Map<string, { objectCount: number; totalBytes: number }>();
  const orphanMap = new Map<string, { objectCount: number; totalBytes: number }>();
  const largestObjects: StorageAnalysisLargestObject[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    if (!hasAnalysisBudgetHeadroom(ctx)) {
      truncated = true;
      budgetExhausted = true;
      break;
    }

    const listed = await listStorageObjects(ctx, target, {
      prefix: scanPrefix,
      delimiter: "",
      cursor: currentCursor,
      limit: ANALYSIS_PAGE_SIZE,
    });

    if (!listed.ok) {
      if (listed.errorCode === "subrequest-budget-exceeded") {
        truncated = true;
        budgetExhausted = true;
        break;
      }
      return listed;
    }

    pagesScanned += 1;

    for (const obj of listed.objects) {
      scannedObjects += 1;
      scannedBytes += obj.size;

      const category = classifyStorageCategory(obj.key);
      if (category === "git-pack") {
        categories.gitPacks.count += 1;
        categories.gitPacks.bytes += obj.size;
      } else if (category === "git-loose") {
        categories.gitLoose.count += 1;
        categories.gitLoose.bytes += obj.size;
      } else if (category === "brand-asset") {
        categories.siteAssets.count += 1;
        categories.siteAssets.bytes += obj.size;
      } else {
        categories.general.count += 1;
        categories.general.bytes += obj.size;
      }

      const prefixGroup = prefixBucketForScan(obj.key, scanPrefix);
      const prevStat = prefixMap.get(prefixGroup) ?? { objectCount: 0, totalBytes: 0 };
      prevStat.objectCount += 1;
      prevStat.totalBytes += obj.size;
      prefixMap.set(prefixGroup, prevStat);

      if (orphanScanSupported && obj.protectedGit) {
        const doId = getDoIdFromPath(obj.key);
        if (doId && !activeDoIds.has(doId)) {
          const prevOrphan = orphanMap.get(doId) ?? { objectCount: 0, totalBytes: 0 };
          prevOrphan.objectCount += 1;
          prevOrphan.totalBytes += obj.size;
          orphanMap.set(doId, prevOrphan);
        }
      }

      if (
        largestObjects.length < LARGEST_OBJECT_LIMIT ||
        obj.size > (largestObjects[largestObjects.length - 1]?.size ?? -1)
      ) {
        largestObjects.push({
          key: obj.key,
          size: obj.size,
          lastModified: obj.lastModified,
          category,
          protectedGit: obj.protectedGit,
        });
        largestObjects.sort((a, b) => b.size - a.size);
        if (largestObjects.length > LARGEST_OBJECT_LIMIT) {
          largestObjects.length = LARGEST_OBJECT_LIMIT;
        }
      }
    }

    if (!listed.truncated || !listed.nextCursor) {
      currentCursor = undefined;
      truncated = false;
      break;
    }

    currentCursor = listed.nextCursor;
    truncated = true;
  }

  const topPrefixes: StorageAnalysisPrefixStat[] = Array.from(prefixMap.entries())
    .map(([prefix, stats]) => ({
      prefix,
      objectCount: stats.objectCount,
      totalBytes: stats.totalBytes,
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.objectCount - a.objectCount)
    .slice(0, TOP_PREFIX_LIMIT);

  const orphanedDoPrefixes: StorageOrphanDoPrefix[] = Array.from(orphanMap.entries())
    .map(([doId, stats]) => ({
      doId,
      prefix: `do/${doId}/`,
      objectCount: stats.objectCount,
      totalBytes: stats.totalBytes,
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.objectCount - a.objectCount);

  logger.info("storage:analysis-complete", {
    accountId,
    pagesScanned,
    scannedObjects,
    scannedBytes,
    truncated,
    budgetExhausted,
    orphanPrefixCount: orphanedDoPrefixes.length,
  });

  return {
    ok: true,
    report: {
      accountId,
      prefix: scanPrefix,
      pagesScanned,
      maxPages,
      scannedObjects,
      scannedBytes,
      truncated,
      nextCursor: currentCursor ?? null,
      budgetExhausted,
      categories,
      topPrefixes,
      largestObjects,
      orphanScanSupported,
      activeRepositoryDoCount: activeDoIds.size,
      orphanedDoPrefixes,
    },
  };
}
