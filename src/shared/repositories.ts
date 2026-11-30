import { PROFILE_REPO_SLUG } from "@/shared/slugs";

export type CompactRepositoryItem = {
  id: string;
  slug: string;
  namespaceSlug: string;
  visibility: "public" | "private";
  description?: string;
  pinned?: boolean;
  homePinned?: boolean;
  updatedAt: number;
  language?: string;
  langColor?: string;
  license?: string;
  branch?: string;
  version?: string;
  topics?: string[];
};

export type CompactRepositoryScope = "all" | "mine" | "public";
export type CompactRepositoryVisibilityFilter = "all" | "public" | "private";
export type CompactRepositorySortBy = "updated" | "name";

export type CompactRepositoryFilterOptions = {
  query?: string;
  scope?: CompactRepositoryScope;
  namespaceFilter?: string;
  languageFilter?: string;
  visibilityFilter?: CompactRepositoryVisibilityFilter;
  sortBy?: CompactRepositorySortBy;
  showProfileRepos?: boolean;
};

export type CompactRepositoryCounts = {
  totalCombined: number;
  totalMine: number;
  totalPublic: number;
  totalNamespaces: number;
  totalLanguages: number;
};

const LANGUAGE_COLORS: Record<string, string> = {
  TypeScript: "#3178c6",
  Python: "#3572A5",
  JavaScript: "#f1e05a",
  Rust: "#dea584",
  Go: "#00ADD8",
  HTML: "#e34c26",
  CSS: "#563d7c",
};

/**
 * Resolves the primary language name and hex indicator color for a repository row.
 */
export function resolveCompactRepoLanguage(
  repo: CompactRepositoryItem
): { name: string; color: string } | null {
  if (!repo.language) return null;
  return {
    name: repo.language,
    color: repo.langColor ?? LANGUAGE_COLORS[repo.language] ?? "#a1a1aa",
  };
}

/**
 * Deduplicates and merges viewer-accessible repositories with public repositories
 * so that the "all" scope shows every repository the viewer can access without duplicates.
 */
export function mergeAccessibleRepositories(
  mineRepositories: readonly CompactRepositoryItem[],
  publicRepositories: readonly CompactRepositoryItem[]
): CompactRepositoryItem[] {
  const byKey = new Map<string, CompactRepositoryItem>();
  for (const repo of publicRepositories) {
    byKey.set(`${repo.namespaceSlug}/${repo.slug}`, repo);
  }
  for (const repo of mineRepositories) {
    byKey.set(`${repo.namespaceSlug}/${repo.slug}`, repo);
  }
  return Array.from(byKey.values());
}

/**
 * Computes summary counts across viewer and public repositories, respecting whether
 * `.vibtools` profile repositories are included or hidden by default when regular project
 * repositories exist.
 */
export function computeCompactRepositoryCounts(
  mineRepositories: readonly CompactRepositoryItem[],
  publicRepositories: readonly CompactRepositoryItem[],
  showProfileRepos = false
): CompactRepositoryCounts {
  const hasNonProfilePublic = publicRepositories.some((repo) => repo.slug !== PROFILE_REPO_SLUG);
  const effectivePublic =
    hasNonProfilePublic && !showProfileRepos
      ? publicRepositories.filter((repo) => repo.slug !== PROFILE_REPO_SLUG)
      : publicRepositories;

  const combined = mergeAccessibleRepositories(mineRepositories, effectivePublic);
  const namespaces = new Set<string>();
  const languages = new Set<string>();

  for (const repo of combined) {
    namespaces.add(repo.namespaceSlug);
    const lang = resolveCompactRepoLanguage(repo);
    if (lang) languages.add(lang.name);
  }

  return {
    totalCombined: combined.length,
    totalMine: mineRepositories.length,
    totalPublic: effectivePublic.length,
    totalNamespaces: namespaces.size,
    totalLanguages: languages.size,
  };
}

/**
 * Collects sorted unique programming language names from a repository list.
 */
export function extractCompactRepositoryLanguages(
  repositories: readonly CompactRepositoryItem[]
): string[] {
  const set = new Set<string>();
  for (const repo of repositories) {
    const lang = resolveCompactRepoLanguage(repo);
    if (lang) set.add(lang.name);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/**
 * Collects sorted unique namespace handles and their repository counts from a repository list.
 */
export function extractCompactRepositoryNamespaces(
  repositories: readonly CompactRepositoryItem[],
  showProfileRepos = false
): Array<{ slug: string; count: number }> {
  const hasNonProfileGlobal = repositories.some((repo) => repo.slug !== PROFILE_REPO_SLUG);
  const counts = new Map<string, number>();

  for (const repo of repositories) {
    if (repo.slug === PROFILE_REPO_SLUG && hasNonProfileGlobal && !showProfileRepos) {
      continue;
    }
    counts.set(repo.namespaceSlug, (counts.get(repo.namespaceSlug) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .map(([slug, count]) => ({ slug, count }))
    .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug));
}

/**
 * Filters and sorts repositories for the compact `/repositories` directory according to
 * scope, search query, namespace, language, visibility, `.vibtools` toggle, and sort order.
 */
export function filterCompactRepositories(
  mineRepositories: readonly CompactRepositoryItem[],
  publicRepositories: readonly CompactRepositoryItem[],
  options: CompactRepositoryFilterOptions = {}
): CompactRepositoryItem[] {
  const {
    query = "",
    scope = "public",
    namespaceFilter = "all",
    languageFilter = "all",
    visibilityFilter = "all",
    sortBy = "updated",
    showProfileRepos = false,
  } = options;

  const sourceList =
    scope === "mine"
      ? [...mineRepositories]
      : scope === "all"
        ? mergeAccessibleRepositories(mineRepositories, publicRepositories)
        : [...publicRepositories];

  const q = query.trim().toLowerCase();
  const hasNonProfileInTargetNamespace = sourceList.some(
    (repo) =>
      repo.slug !== PROFILE_REPO_SLUG &&
      (namespaceFilter === "all" || repo.namespaceSlug === namespaceFilter)
  );

  const matching = sourceList.filter((repo) => {
    if (namespaceFilter !== "all" && repo.namespaceSlug !== namespaceFilter) {
      return false;
    }
    if (visibilityFilter !== "all" && repo.visibility !== visibilityFilter) {
      return false;
    }
    if (
      scope !== "mine" &&
      repo.slug === PROFILE_REPO_SLUG &&
      hasNonProfileInTargetNamespace &&
      !showProfileRepos &&
      !q.includes(PROFILE_REPO_SLUG)
    ) {
      return false;
    }
    if (languageFilter !== "all") {
      const lang = resolveCompactRepoLanguage(repo);
      if (!lang || lang.name !== languageFilter) {
        return false;
      }
    }
    if (!q) return true;

    const matchesTopic = (repo.topics ?? []).some((topic) => topic.toLowerCase().includes(q));
    const matchesLanguage = (repo.language ?? "").toLowerCase().includes(q);
    const matchesLicense = (repo.license ?? "").toLowerCase().includes(q);

    return (
      `${repo.namespaceSlug}/${repo.slug}`.toLowerCase().includes(q) ||
      repo.slug.toLowerCase().includes(q) ||
      repo.namespaceSlug.toLowerCase().includes(q) ||
      (repo.description ?? "").toLowerCase().includes(q) ||
      matchesTopic ||
      matchesLanguage ||
      matchesLicense
    );
  });

  return [...matching].sort((a, b) => {
    if (sortBy === "name") {
      return `${a.namespaceSlug}/${a.slug}`.localeCompare(`${b.namespaceSlug}/${b.slug}`);
    }
    const pinDiff =
      Number(Boolean(b.homePinned || b.pinned)) - Number(Boolean(a.homePinned || a.pinned));
    if (pinDiff !== 0) return pinDiff;
    const timeDiff = b.updatedAt - a.updatedAt;
    if (timeDiff !== 0) return timeDiff;
    return `${a.namespaceSlug}/${a.slug}`.localeCompare(`${b.namespaceSlug}/${b.slug}`);
  });
}
