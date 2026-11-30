/// <reference lib="dom" />

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  FolderGit2,
  GitCommitHorizontal,
  Globe,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Settings,
  X,
} from "lucide-react";

import {
  buildGitCloneUrl,
  buildNamespaceProfileHref,
  canWriteRepositories,
  type DirectoryRole,
} from "@/shared/admin/panel";
import {
  computeCompactRepositoryCounts,
  extractCompactRepositoryLanguages,
  extractCompactRepositoryNamespaces,
  filterCompactRepositories,
  mergeAccessibleRepositories,
  resolveCompactRepoLanguage,
  type CompactRepositoryItem,
  type CompactRepositoryScope,
  type CompactRepositorySortBy,
  type CompactRepositoryVisibilityFilter,
} from "@/shared/repositories";
import { PROFILE_README_PATH, PROFILE_REPO_SLUG } from "@/shared/slugs";
import { formatRelativeTime } from "@/shared/web";
import { copyToClipboard, ErrorBanner, showToast } from "@/client/components/ui";
import { hydrateIsland } from "@/client/hydrate";

export type RepositoriesDirectoryIslandProps = {
  signedIn?: boolean;
  origin: string;
  primaryNamespaceSlug?: string;
  viewerRole?: DirectoryRole;
  repositories?: CompactRepositoryItem[];
  publicRepositories?: CompactRepositoryItem[];
  initialQuery?: string;
  initialNamespace?: string;
  initialLanguage?: string;
  initialSort?: CompactRepositorySortBy;
  initialScope?: CompactRepositoryScope;
};

type CreateRepoResponse =
  | {
      ok: true;
      id: string;
      namespaceSlug: string;
      slug: string;
      visibility: "public" | "private";
      description?: string;
      updatedAt: number;
    }
  | { ok: false; reason: string };

export function RepositoriesDirectoryIsland({
  signedIn = false,
  origin,
  primaryNamespaceSlug,
  viewerRole = "member",
  repositories: initialRepos = [],
  publicRepositories = [],
  initialQuery = "",
  initialNamespace = "all",
  initialLanguage = "all",
  initialSort = "updated",
  initialScope,
}: RepositoriesDirectoryIslandProps) {
  const canWrite = signedIn && canWriteRepositories(viewerRole);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [repositories, setRepositories] = useState<CompactRepositoryItem[]>(initialRepos);
  const defaultScope: CompactRepositoryScope =
    initialScope ?? (signedIn && initialRepos.length > 0 ? "all" : "public");
  const [scope, setScope] = useState<CompactRepositoryScope>(signedIn ? defaultScope : "public");
  const [query, setQuery] = useState(initialQuery);
  const [namespaceFilter, setNamespaceFilter] = useState(initialNamespace || "all");
  const [languageFilter, setLanguageFilter] = useState(initialLanguage || "all");
  const [visibilityFilter, setVisibilityFilter] =
    useState<CompactRepositoryVisibilityFilter>("all");
  const [sortBy, setSortBy] = useState<CompactRepositorySortBy>(
    initialSort === "name" ? "name" : "updated"
  );
  const [showProfileRepos, setShowProfileRepos] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newVisibility, setNewVisibility] = useState<"public" | "private">("public");
  const [initReadme, setInitReadme] = useState(false);
  const [initProfileReadme, setInitProfileReadme] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const isProfileSlug = newSlug.trim().toLowerCase() === PROFILE_REPO_SLUG;

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const activeTag = document.activeElement?.tagName;
      if (event.key === "/" && activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const activeScope: CompactRepositoryScope = signedIn ? scope : "public";

  const scopePool = useMemo(() => {
    if (activeScope === "mine") return repositories;
    if (activeScope === "all") return mergeAccessibleRepositories(repositories, publicRepositories);
    return publicRepositories;
  }, [activeScope, repositories, publicRepositories]);

  const counts = useMemo(
    () => computeCompactRepositoryCounts(repositories, publicRepositories, showProfileRepos),
    [repositories, publicRepositories, showProfileRepos]
  );

  const availableLanguages = useMemo(
    () => extractCompactRepositoryLanguages(scopePool),
    [scopePool]
  );

  const availableNamespaces = useMemo(
    () => extractCompactRepositoryNamespaces(scopePool, showProfileRepos),
    [scopePool, showProfileRepos]
  );

  const hasProfileRepos = useMemo(
    () => scopePool.some((repo) => repo.slug === PROFILE_REPO_SLUG),
    [scopePool]
  );

  const filtered = useMemo(
    () =>
      filterCompactRepositories(repositories, publicRepositories, {
        query,
        scope: activeScope,
        namespaceFilter,
        languageFilter,
        visibilityFilter: signedIn ? visibilityFilter : "all",
        sortBy,
        showProfileRepos,
      }),
    [
      repositories,
      publicRepositories,
      query,
      activeScope,
      namespaceFilter,
      languageFilter,
      signedIn,
      visibilityFilter,
      sortBy,
      showProfileRepos,
    ]
  );

  const hasActiveFilters =
    query.trim().length > 0 ||
    namespaceFilter !== "all" ||
    languageFilter !== "all" ||
    (signedIn && visibilityFilter !== "all") ||
    showProfileRepos;

  const myRepoIdSet = useMemo(() => new Set(repositories.map((repo) => repo.id)), [repositories]);

  async function handleCopyClone(repo: CompactRepositoryItem) {
    const baseOrigin = typeof window !== "undefined" ? window.location.origin : origin;
    const url = buildGitCloneUrl(baseOrigin, repo.namespaceSlug, repo.slug);
    const copied = await copyToClipboard(url, {
      label: "clone URL",
      successTitle: "Clone URL copied",
      successMessage: url,
    });
    if (copied) {
      setCopiedId(repo.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === repo.id ? null : current));
      }, 1300);
    }
  }

  function handleResetFilters() {
    setQuery("");
    setNamespaceFilter("all");
    setLanguageFilter("all");
    setVisibilityFilter("all");
    setShowProfileRepos(false);
  }

  async function handleCreateSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!primaryNamespaceSlug || !newSlug.trim() || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const normalizedSlug = newSlug.trim().toLowerCase();
      const response = await fetch("/auth/api/repositories", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          namespaceSlug: primaryNamespaceSlug,
          slug: normalizedSlug,
          visibility: newVisibility,
          description: newDescription.trim(),
          initializeReadme: normalizedSlug !== PROFILE_REPO_SLUG ? initReadme : false,
          initializeProfileReadme: normalizedSlug === PROFILE_REPO_SLUG ? initProfileReadme : false,
        }),
      });
      const body = (await response.json().catch(() => null)) as CreateRepoResponse | null;
      if (!response.ok || !body || !body.ok) {
        const reason = body && !body.ok ? body.reason : `HTTP ${response.status}`;
        const msg =
          reason === "slug-taken"
            ? "A repository with that slug already exists in this namespace."
            : reason === "invalid-slug"
              ? "Use lowercase letters, digits, hyphens/dots, or .vibtools (1–40 chars)."
              : `Could not create repository (${reason}).`;
        setCreateError(msg);
        showToast({ tone: "error", title: "Could not create repository", message: msg });
        return;
      }
      setRepositories((prev) =>
        [
          ...prev,
          {
            id: body.id,
            slug: body.slug,
            namespaceSlug: body.namespaceSlug,
            visibility: body.visibility,
            description: body.description ?? "",
            updatedAt: body.updatedAt,
          },
        ].sort((a, b) =>
          `${a.namespaceSlug}/${a.slug}`.localeCompare(`${b.namespaceSlug}/${b.slug}`)
        )
      );
      setScope("mine");
      setNewSlug("");
      setNewDescription("");
      setInitReadme(false);
      setShowCreate(false);
      showToast({
        tone: "success",
        title: "Repository created",
        message: `${body.namespaceSlug}/${body.slug}`,
      });
    } catch (error) {
      const msg = String(error);
      setCreateError(msg);
      showToast({ tone: "error", title: "Could not create repository", message: msg });
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Compact Page Header */}
      <header className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h1 className="m-0 text-[20px] font-semibold tracking-tight text-fg">Repositories</h1>
            <span className="text-[12px] text-fgMuted tabular-nums">
              <strong className="font-medium text-fg">
                {signedIn ? counts.totalCombined : counts.totalPublic}
              </strong>{" "}
              {(signedIn ? counts.totalCombined : counts.totalPublic) === 1
                ? "repository"
                : "repositories"}
              <span className="mx-1.5 text-border" aria-hidden="true">
                ·
              </span>
              <strong className="font-medium text-fg">{counts.totalNamespaces}</strong>{" "}
              {counts.totalNamespaces === 1 ? "namespace" : "namespaces"}
              {counts.totalLanguages > 0 ? (
                <>
                  <span className="mx-1.5 text-border" aria-hidden="true">
                    ·
                  </span>
                  <strong className="font-medium text-fg">{counts.totalLanguages}</strong>{" "}
                  {counts.totalLanguages === 1 ? "language" : "languages"}
                </>
              ) : null}
            </span>
          </div>
          <p className="m-0 text-[13px] text-fgBody">
            Search, filter, and clone repositories across active namespaces in a compact directory.
          </p>
        </div>

        {primaryNamespaceSlug && canWrite ? (
          <button
            type="button"
            onClick={() => {
              setShowCreate((open) => !open);
              setCreateError(null);
            }}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-none bg-fg px-3.5 text-[12px] font-semibold whitespace-nowrap text-canvas transition-colors hover:bg-fgHover"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New repository</span>
          </button>
        ) : null}
      </header>

      {/* Inline Quick Create Form (Signed-in writers) */}
      {showCreate && primaryNamespaceSlug && canWrite ? (
        <form
          onSubmit={(event) => void handleCreateSubmit(event)}
          className="rounded-none border border-border bg-surface p-4"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor="repos-new-repo-slug"
                  className="block text-[12px] font-medium text-fgBody"
                >
                  Repository name ({primaryNamespaceSlug}/<span className="font-mono">slug</span>)
                </label>
                <button
                  type="button"
                  onClick={() => setNewSlug(PROFILE_REPO_SLUG)}
                  className="rounded-none border border-border bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-fgBody hover:bg-surfaceHover hover:text-fg"
                >
                  Use {PROFILE_REPO_SLUG}
                </button>
              </div>
              <input
                id="repos-new-repo-slug"
                type="text"
                value={newSlug}
                onChange={(event) => setNewSlug(event.target.value)}
                placeholder="edge-worker or .vibtools"
                required
                className="h-8 w-full rounded-none border border-border bg-canvas px-2.5 font-mono text-[12px] text-fg placeholder:text-fgMuted focus:border-fgMuted focus:outline-none"
              />
            </div>
            <div className="sm:w-36">
              <label
                htmlFor="repos-new-repo-visibility"
                className="mb-1 block text-[12px] font-medium text-fgBody"
              >
                Visibility
              </label>
              <select
                id="repos-new-repo-visibility"
                value={newVisibility}
                onChange={(event) =>
                  setNewVisibility(event.target.value === "private" ? "private" : "public")
                }
                className="h-8 w-full rounded-none border border-border bg-canvas px-2 text-[12px] text-fg focus:border-fgMuted focus:outline-none"
              >
                <option value="public">Public</option>
                <option value="private">Private</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={creating || !newSlug.trim()}
                className="inline-flex h-8 items-center rounded-none bg-fg px-3 text-[12px] font-semibold text-canvas hover:bg-fgHover disabled:opacity-50"
              >
                {creating ? "Creating…" : "Create"}
              </button>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="inline-flex h-8 items-center rounded-none border border-border bg-canvas px-2.5 text-[12px] font-medium text-fgBody hover:bg-surfaceHover hover:text-fg"
              >
                Cancel
              </button>
            </div>
          </div>
          <div className="mt-2.5 grid gap-2.5 sm:grid-cols-[1fr_auto] sm:items-center">
            <input
              type="text"
              value={newDescription}
              onChange={(event) => setNewDescription(event.target.value)}
              maxLength={200}
              placeholder="Optional description..."
              aria-label="Repository description"
              className="h-8 w-full rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fg placeholder:text-fgMuted focus:border-fgMuted focus:outline-none"
            />
            {isProfileSlug ? (
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-fgBody">
                <input
                  type="checkbox"
                  checked={initProfileReadme}
                  onChange={(event) => setInitProfileReadme(event.target.checked)}
                />
                <span>
                  Initialize <code className="font-mono">{PROFILE_README_PATH}</code>
                </span>
              </label>
            ) : (
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-fgBody">
                <input
                  type="checkbox"
                  checked={initReadme}
                  onChange={(event) => setInitReadme(event.target.checked)}
                />
                <span>
                  Initialize with <code className="font-mono">README.md</code>
                </span>
              </label>
            )}
          </div>
          {createError ? (
            <ErrorBanner className="mt-2 px-3 py-2 text-[12px]">{createError}</ErrorBanner>
          ) : null}
        </form>
      ) : null}

      {/* Compact Directory Surface */}
      <section
        aria-label="Repositories directory"
        className="overflow-hidden rounded-none border border-border bg-surface"
      >
        {/* Row 1: Search Input + Compact Filter Selects */}
        <div className="flex flex-col items-stretch gap-2 border-b border-borderSubtle p-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-fgMuted"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              id="repositoriesSearchInput"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by repository name, @namespace, description, or topic..."
              aria-label="Search repositories"
              className="h-8 w-full rounded-none border border-border bg-canvas pr-8 pl-8 text-[13px] text-fg placeholder:text-fgMuted focus:border-fgMuted focus:outline-none"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search query"
                className="absolute top-1/2 right-2 -translate-y-1/2 p-0.5 text-fgMuted hover:text-fg"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <kbd className="pointer-events-none hidden sm:inline-block absolute top-1/2 right-2.5 -translate-y-1/2 font-mono text-[11px] text-fgMuted">
                /
              </kbd>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              id="repositoriesNamespaceFilter"
              aria-label="Filter by namespace"
              value={namespaceFilter}
              onChange={(event) => setNamespaceFilter(event.target.value)}
              className="h-8 cursor-pointer rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fgBody hover:bg-surfaceHover focus:border-fgMuted focus:outline-none"
            >
              <option value="all">Namespace: All</option>
              {availableNamespaces.map((ns) => (
                <option key={ns.slug} value={ns.slug}>
                  @{ns.slug} ({ns.count})
                </option>
              ))}
            </select>

            <select
              id="repositoriesLanguageFilter"
              aria-label="Filter by language"
              value={languageFilter}
              onChange={(event) => setLanguageFilter(event.target.value)}
              className="h-8 cursor-pointer rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fgBody hover:bg-surfaceHover focus:border-fgMuted focus:outline-none"
            >
              <option value="all">Language: All</option>
              {availableLanguages.map((lang) => (
                <option key={lang} value={lang}>
                  {lang}
                </option>
              ))}
            </select>

            {signedIn ? (
              <select
                id="repositoriesVisibilityFilter"
                aria-label="Filter by visibility"
                value={visibilityFilter}
                onChange={(event) => {
                  const val = event.target.value;
                  setVisibilityFilter(val === "public" || val === "private" ? val : "all");
                }}
                className="h-8 cursor-pointer rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fgBody hover:bg-surfaceHover focus:border-fgMuted focus:outline-none"
              >
                <option value="all">Visibility: All</option>
                <option value="public">Public only</option>
                <option value="private">Private only</option>
              </select>
            ) : null}

            <select
              id="repositoriesSortFilter"
              aria-label="Sort repositories"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value === "name" ? "name" : "updated")}
              className="h-8 cursor-pointer rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fgBody hover:bg-surfaceHover focus:border-fgMuted focus:outline-none"
            >
              <option value="updated">Sort: Recently updated</option>
              <option value="name">Sort: Name (A–Z)</option>
            </select>

            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex h-8 items-center gap-1 rounded-none border border-border bg-canvas px-2.5 text-[12px] font-medium text-fgBody transition-colors hover:bg-surfaceHover hover:text-fg"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>Reset</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Row 2: Scope / Namespace Quick Filter Strip & Result Count */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-canvas/50 px-3.5 py-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {signedIn ? (
              <div
                className="flex flex-wrap items-center gap-1 mr-2 pr-2 border-r border-borderSubtle"
                role="tablist"
                aria-label="Repository scope"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeScope === "all"}
                  onClick={() => setScope("all")}
                  className={`rounded-none px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                    activeScope === "all"
                      ? "bg-fg text-canvas"
                      : "text-fgBody hover:bg-surfaceHover hover:text-fg"
                  }`}
                >
                  All{" "}
                  <span className="ml-0.5 font-mono text-[11px] tabular-nums opacity-75">
                    {counts.totalCombined}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeScope === "mine"}
                  onClick={() => setScope("mine")}
                  className={`rounded-none px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                    activeScope === "mine"
                      ? "bg-fg text-canvas"
                      : "text-fgBody hover:bg-surfaceHover hover:text-fg"
                  }`}
                >
                  Mine{" "}
                  <span className="ml-0.5 font-mono text-[11px] tabular-nums opacity-75">
                    {counts.totalMine}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeScope === "public"}
                  onClick={() => setScope("public")}
                  className={`rounded-none px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                    activeScope === "public"
                      ? "bg-fg text-canvas"
                      : "text-fgBody hover:bg-surfaceHover hover:text-fg"
                  }`}
                >
                  Public{" "}
                  <span className="ml-0.5 font-mono text-[11px] tabular-nums opacity-75">
                    {counts.totalPublic}
                  </span>
                </button>
              </div>
            ) : null}

            <span className="text-fgMuted mr-0.5">Namespaces:</span>
            <button
              type="button"
              onClick={() => setNamespaceFilter("all")}
              className={
                namespaceFilter === "all"
                  ? "px-2 py-0.5 rounded-none bg-fg text-canvas font-medium whitespace-nowrap transition-colors"
                  : "px-2 py-0.5 rounded-none text-fgBody hover:text-fg hover:bg-surfaceHover whitespace-nowrap transition-colors"
              }
            >
              All
            </button>
            {availableNamespaces.slice(0, 8).map((ns) => {
              const isActive = namespaceFilter === ns.slug;
              return (
                <button
                  key={ns.slug}
                  type="button"
                  onClick={() =>
                    setNamespaceFilter((current) => (current === ns.slug ? "all" : ns.slug))
                  }
                  className={
                    isActive
                      ? "px-2 py-0.5 rounded-none bg-fg text-canvas font-medium whitespace-nowrap transition-colors"
                      : "px-2 py-0.5 rounded-none text-fgBody hover:text-fg hover:bg-surfaceHover whitespace-nowrap transition-colors"
                  }
                >
                  @{ns.slug}{" "}
                  <span
                    className={
                      isActive
                        ? "opacity-75 ml-0.5 tabular-nums"
                        : "text-fgMuted ml-0.5 tabular-nums"
                    }
                  >
                    {ns.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3 text-[12px] text-fgMuted shrink-0">
            {hasProfileRepos ? (
              <>
                <button
                  type="button"
                  onClick={() => setShowProfileRepos((prev) => !prev)}
                  aria-pressed={showProfileRepos}
                  className={`whitespace-nowrap transition-colors ${
                    showProfileRepos ? "text-fg font-medium" : "text-fgMuted hover:text-fg"
                  }`}
                >
                  .vibtools configs
                </button>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <span className="tabular-nums">
              Showing <strong className="font-semibold text-fg">{filtered.length}</strong>{" "}
              {filtered.length === 1 ? "repository" : "repositories"}
            </span>
          </div>
        </div>

        {/* Compact High-Density Repository Rows */}
        {filtered.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <FolderGit2 className="mx-auto mb-2 h-5 w-5 text-fgMuted" aria-hidden="true" />
            <p className="m-0 text-[14px] font-semibold text-fg">
              {scopePool.length === 0 ? "No repositories found" : "No matching repositories"}
            </p>
            <p className="m-0 mt-1 text-[12px] text-fgMuted">
              {scopePool.length === 0
                ? "Repositories will appear here once created or published."
                : "Adjust your search query, namespace, language, or visibility filter."}
            </p>
            {hasActiveFilters ? (
              <div className="mt-3">
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex h-7 items-center gap-1.5 rounded-none border border-border bg-canvas px-2.5 text-[12px] font-medium text-fgBody hover:bg-surfaceHover hover:text-fg"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Reset filters</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="divide-y divide-borderSubtle">
            {filtered.map((repo) => {
              const isPrivate = repo.visibility === "private";
              const isCopied = copiedId === repo.id;
              const langInfo = resolveCompactRepoLanguage(repo);
              const isMine = myRepoIdSet.has(repo.id);

              return (
                <article
                  key={repo.id}
                  className="group flex flex-col justify-between gap-2.5 px-4 py-2.5 transition-colors hover:bg-surfaceHover/60 md:flex-row md:items-center md:gap-4"
                >
                  {/* Primary Repo Identity + Compact Description */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      {isPrivate ? (
                        <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                      ) : (
                        <Globe className="h-3.5 w-3.5 shrink-0 text-fgMuted" aria-hidden="true" />
                      )}

                      <a
                        href={`/${repo.namespaceSlug}/${repo.slug}`}
                        className="text-[13.5px] font-semibold no-underline"
                      >
                        <span className="font-normal text-fgMuted">{repo.namespaceSlug} / </span>
                        <span className="text-fg transition-colors group-hover:text-accent">
                          {repo.slug}
                        </span>
                      </a>

                      <span className="text-[11.5px] text-fgMuted">
                        {isPrivate ? "Private" : "Public"}
                        {repo.homePinned ? " · Featured" : repo.pinned ? " · Pinned" : ""}
                      </span>

                      {repo.topics && repo.topics.length > 0 ? (
                        <span className="hidden sm:inline-flex items-center gap-1.5 text-[11.5px] text-fgMuted">
                          <span aria-hidden="true">·</span>
                          <span>{repo.topics.slice(0, 3).join(" · ")}</span>
                        </span>
                      ) : null}
                    </div>

                    {repo.description ? (
                      <p className="m-0 truncate text-[12.5px] text-fgBody max-w-3xl">
                        {repo.description}
                      </p>
                    ) : null}
                  </div>

                  {/* Compact Metadata & Quick Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 md:justify-end shrink-0">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fgMuted tabular-nums">
                      {langInfo ? (
                        <button
                          type="button"
                          onClick={() =>
                            setLanguageFilter((cur) =>
                              cur === langInfo.name ? "all" : langInfo.name
                            )
                          }
                          title={`Filter by ${langInfo.name}`}
                          className="inline-flex items-center gap-1.5 text-fgBody hover:text-fg transition-colors"
                        >
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: langInfo.color }}
                          />
                          <span>{langInfo.name}</span>
                        </button>
                      ) : null}

                      {repo.license ? <span>{repo.license}</span> : null}

                      {repo.branch || repo.version ? (
                        <span className="hidden sm:inline font-mono text-[11.5px]">
                          {[repo.branch, repo.version].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}

                      <a
                        href={buildNamespaceProfileHref(repo.namespaceSlug)}
                        className="hidden lg:inline font-mono text-[11.5px] text-fgMuted no-underline hover:text-fg"
                      >
                        @{repo.namespaceSlug}
                      </a>

                      <span className="text-[11.5px]" suppressHydrationWarning>
                        {formatRelativeTime(repo.updatedAt)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopyClone(repo)}
                        className={`inline-flex h-7 items-center gap-1 rounded-none border border-border bg-canvas px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-colors hover:bg-surfaceHover ${
                          isCopied ? "text-emerald-400" : "text-fgBody hover:text-fg"
                        }`}
                      >
                        {isCopied ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" aria-hidden="true" />
                            <span>Clone</span>
                          </>
                        )}
                      </button>
                      <a
                        href={`/${repo.namespaceSlug}/${repo.slug}/commits`}
                        className="inline-flex h-7 items-center gap-1 rounded-none border border-border bg-canvas px-2.5 text-[11.5px] font-medium text-fgBody no-underline whitespace-nowrap transition-colors hover:bg-surfaceHover hover:text-fg"
                      >
                        <GitCommitHorizontal className="h-3 w-3" aria-hidden="true" />
                        <span>Commits</span>
                      </a>
                      {signedIn && isMine ? (
                        <a
                          href={`/${repo.namespaceSlug}/${repo.slug}/admin`}
                          aria-label={`Settings for ${repo.namespaceSlug}/${repo.slug}`}
                          title="Repository settings"
                          className="inline-flex h-7 items-center gap-1 rounded-none border border-border bg-canvas px-2 text-[11.5px] font-medium text-fgBody no-underline whitespace-nowrap transition-colors hover:bg-surfaceHover hover:text-fg"
                        >
                          <Settings className="h-3 w-3" aria-hidden="true" />
                          <span className="hidden sm:inline">Settings</span>
                        </a>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function initRepositoriesDirectoryIsland() {
  hydrateIsland<RepositoriesDirectoryIslandProps>(
    "repositories-directory",
    RepositoriesDirectoryIsland
  );
}
