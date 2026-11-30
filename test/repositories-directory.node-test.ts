import assert from "node:assert/strict";
import test from "node:test";

import {
  computeCompactRepositoryCounts,
  extractCompactRepositoryLanguages,
  extractCompactRepositoryNamespaces,
  filterCompactRepositories,
  mergeAccessibleRepositories,
  resolveCompactRepoLanguage,
  type CompactRepositoryItem,
} from "../src/shared/repositories";

const SAMPLE_PUBLIC_REPOS: CompactRepositoryItem[] = [
  {
    id: "repo-1",
    slug: "edge-runtime",
    namespaceSlug: "core",
    visibility: "public",
    description: "Serverless Git Smart HTTP v2 engine on Cloudflare Workers",
    homePinned: true,
    updatedAt: 1700000005000,
    language: "TypeScript",
    license: "MIT",
    branch: "main",
    topics: ["cloudflare", "git"],
  },
  {
    id: "repo-2",
    slug: "pack-indexer",
    namespaceSlug: "storage",
    visibility: "public",
    description: "Streaming packfile parser and delta resolver",
    pinned: true,
    updatedAt: 1700000003000,
    language: "Rust",
    license: "Apache-2.0",
    branch: "main",
    topics: ["packfile", "wasm"],
  },
  {
    id: "repo-3",
    slug: ".vibtools",
    namespaceSlug: "core",
    visibility: "public",
    description: "Namespace profile README repository",
    updatedAt: 1700000006000,
    language: "Markdown",
  },
];

const SAMPLE_MINE_REPOS: CompactRepositoryItem[] = [
  SAMPLE_PUBLIC_REPOS[0],
  {
    id: "repo-4",
    slug: "internal-infra",
    namespaceSlug: "core",
    visibility: "private",
    description: "Private infrastructure manifests and deployment keys",
    updatedAt: 1700000009000,
    language: "TypeScript",
    branch: "main",
  },
];

test("resolveCompactRepoLanguage maps known languages and fallback hex colors", () => {
  const ts = resolveCompactRepoLanguage(SAMPLE_PUBLIC_REPOS[0]);
  assert.deepEqual(ts, { name: "TypeScript", color: "#3178c6" });

  const custom = resolveCompactRepoLanguage({
    ...SAMPLE_PUBLIC_REPOS[2],
    langColor: "#123456",
  });
  assert.deepEqual(custom, { name: "Markdown", color: "#123456" });
});

test("mergeAccessibleRepositories deduplicates shared repositories by namespace/slug", () => {
  const merged = mergeAccessibleRepositories(SAMPLE_MINE_REPOS, SAMPLE_PUBLIC_REPOS);
  assert.equal(merged.length, 4);
  assert.deepEqual(merged.map((r) => `${r.namespaceSlug}/${r.slug}`).sort(), [
    "core/.vibtools",
    "core/edge-runtime",
    "core/internal-infra",
    "storage/pack-indexer",
  ]);
});

test("computeCompactRepositoryCounts excludes .vibtools from public total by default", () => {
  const defaultCounts = computeCompactRepositoryCounts(
    SAMPLE_MINE_REPOS,
    SAMPLE_PUBLIC_REPOS,
    false
  );
  assert.equal(defaultCounts.totalPublic, 2);
  assert.equal(defaultCounts.totalMine, 2);
  assert.equal(defaultCounts.totalCombined, 3);
  assert.equal(defaultCounts.totalNamespaces, 2);
  assert.equal(defaultCounts.totalLanguages, 2);

  const withProfileCounts = computeCompactRepositoryCounts(
    SAMPLE_MINE_REPOS,
    SAMPLE_PUBLIC_REPOS,
    true
  );
  assert.equal(withProfileCounts.totalPublic, 3);
  assert.equal(withProfileCounts.totalCombined, 4);
});

test("extractCompactRepositoryLanguages and extractCompactRepositoryNamespaces return sorted facets", () => {
  const langs = extractCompactRepositoryLanguages(SAMPLE_PUBLIC_REPOS);
  assert.deepEqual(langs, ["Markdown", "Rust", "TypeScript"]);

  const namespacesHiddenProfile = extractCompactRepositoryNamespaces(SAMPLE_PUBLIC_REPOS, false);
  assert.deepEqual(namespacesHiddenProfile, [
    { slug: "core", count: 1 },
    { slug: "storage", count: 1 },
  ]);

  const namespacesWithProfile = extractCompactRepositoryNamespaces(SAMPLE_PUBLIC_REPOS, true);
  assert.deepEqual(namespacesWithProfile, [
    { slug: "core", count: 2 },
    { slug: "storage", count: 1 },
  ]);
});

test("filterCompactRepositories filters by query, namespace, language, visibility, and sorts", () => {
  // Default public scope hides .vibtools when regular repos exist
  const defaultPublic = filterCompactRepositories(SAMPLE_MINE_REPOS, SAMPLE_PUBLIC_REPOS, {
    scope: "public",
  });
  assert.deepEqual(
    defaultPublic.map((r) => r.slug),
    ["edge-runtime", "pack-indexer"]
  );

  // Search query by topic or description
  const byQuery = filterCompactRepositories(SAMPLE_MINE_REPOS, SAMPLE_PUBLIC_REPOS, {
    scope: "public",
    query: "wasm",
  });
  assert.deepEqual(
    byQuery.map((r) => r.slug),
    ["pack-indexer"]
  );

  // Filter by namespace
  const byNamespace = filterCompactRepositories(SAMPLE_MINE_REPOS, SAMPLE_PUBLIC_REPOS, {
    scope: "public",
    namespaceFilter: "core",
  });
  assert.deepEqual(
    byNamespace.map((r) => r.slug),
    ["edge-runtime"]
  );

  // Filter by language
  const byLanguage = filterCompactRepositories(SAMPLE_MINE_REPOS, SAMPLE_PUBLIC_REPOS, {
    scope: "public",
    languageFilter: "Rust",
  });
  assert.deepEqual(
    byLanguage.map((r) => r.slug),
    ["pack-indexer"]
  );

  // Combined "all" scope with private visibility filter
  const privateOnly = filterCompactRepositories(SAMPLE_MINE_REPOS, SAMPLE_PUBLIC_REPOS, {
    scope: "all",
    visibilityFilter: "private",
  });
  assert.deepEqual(
    privateOnly.map((r) => r.slug),
    ["internal-infra"]
  );

  // Sort by name (A-Z)
  const sortedByName = filterCompactRepositories(SAMPLE_MINE_REPOS, SAMPLE_PUBLIC_REPOS, {
    scope: "all",
    sortBy: "name",
  });
  assert.deepEqual(
    sortedByName.map((r) => `${r.namespaceSlug}/${r.slug}`),
    ["core/edge-runtime", "core/internal-infra", "storage/pack-indexer"]
  );
});
