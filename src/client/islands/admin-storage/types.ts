import type { StorageAccountSummary, StorageTestConnectionResult } from "@/shared/storage/accounts";

export type AdminStorageSection = "accounts" | "files" | "analysis";

export type StorageListedObjectItem = {
  key: string;
  size: number;
  etag: string;
  lastModified: number | null;
  protectedGit: boolean;
  brandAsset: boolean;
};

export type StorageAnalysisCategoryStats = {
  count: number;
  bytes: number;
};

export type StorageAnalysisReportData = {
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
    gitPacks: StorageAnalysisCategoryStats;
    gitLoose: StorageAnalysisCategoryStats;
    siteAssets: StorageAnalysisCategoryStats;
    general: StorageAnalysisCategoryStats;
  };
  topPrefixes: Array<{
    prefix: string;
    objectCount: number;
    totalBytes: number;
  }>;
  largestObjects: Array<{
    key: string;
    size: number;
    lastModified: number | null;
    category: "git-pack" | "git-loose" | "brand-asset" | "general";
    protectedGit: boolean;
  }>;
  orphanScanSupported: boolean;
  activeRepositoryDoCount: number;
  orphanedDoPrefixes: Array<{
    doId: string;
    prefix: string;
    objectCount: number;
    totalBytes: number;
  }>;
};

export type AdminStorageIslandProps = {
  section: AdminStorageSection;
  initialAccountId: string;
  initialPrefix?: string;
  initialAccounts: StorageAccountSummary[];
};

export type AccountTestDiagnosticState = {
  accountId: string;
  result: StorageTestConnectionResult;
};
