/// <reference lib="dom" />

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Download,
  File as FileIcon,
  Folder,
  Link2,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";

import {
  BUILTIN_R2_STORAGE_ID,
  formatStorageBytes,
  isProtectedGitKey,
  type StorageAccountSummary,
} from "@/shared/storage/accounts";
import { formatRelativeTime } from "@/shared/web";
import {
  Badge,
  Button,
  ConfirmModal,
  EmptyState,
  ErrorBanner,
  copyToClipboard,
  inputClasses,
  showToast,
} from "@/client/components/ui";
import type { StorageListedObjectItem } from "./types";

const toolbarSelectClasses =
  "h-8 w-full min-w-0 rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fg focus:border-fgMuted focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:min-w-[230px]";

const toolbarInputClasses =
  "h-8 w-full rounded-none border border-border bg-canvas px-2.5 text-[12px] text-fg placeholder:text-fgMuted focus:border-fgMuted focus:outline-none disabled:opacity-50";

type FilesManagerSectionProps = {
  accounts: StorageAccountSummary[];
  accountId: string;
  initialPrefix?: string;
  onSelectAccount: (accountId: string) => void;
};

type ListFilesResponse =
  | {
      ok: true;
      accountId: string;
      prefix: string;
      folders: string[];
      objects: StorageListedObjectItem[];
      truncated: boolean;
      nextCursor: string | null;
    }
  | { ok: false; reason?: string; error?: string };

type UploadResponse =
  | { ok: true; key: string; size: number; contentType: string; etag: string }
  | { ok: false; reason?: string; error?: string; protectedKeys?: string[] };

type DeleteResponse =
  | { ok: true; deletedKeys: string[]; failed: Array<{ key: string; message: string }> }
  | { ok: false; reason?: string; error?: string; protectedKeys?: string[] };

type PresignResponse =
  | { ok: true; key: string; mode: "presigned" | "public" | "stream-required"; url: string | null }
  | { ok: false; reason?: string; error?: string };

type PendingDeleteState = {
  keys: string[];
  protectedKeys: string[];
};

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export function FilesManagerSection({
  accounts,
  accountId,
  initialPrefix = "",
  onSelectAccount,
}: FilesManagerSectionProps) {
  const [prefix, setPrefix] = useState(initialPrefix);
  const [prefixInput, setPrefixInput] = useState(initialPrefix);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [folders, setFolders] = useState<string[]>([]);
  const [objects, setObjects] = useState<StorageListedObjectItem[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  // Upload panel state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadKey, setUploadKey] = useState("");
  const [uploadOverwrite, setUploadOverwrite] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [protectedUploadConfirmOpen, setProtectedUploadConfirmOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Delete confirmation modal
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteState | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [presigningKey, setPresigningKey] = useState<string | null>(null);

  const selectedAccount = useMemo(
    () => accounts.find((acc) => acc.id === accountId) ?? accounts[0] ?? null,
    [accounts, accountId]
  );

  const isReadOnlyPublic = selectedAccount?.accessMode === "public";
  const hasKeyMismatch = selectedAccount?.credentialStatus === "key_mismatch";

  const breadcrumbs = useMemo(() => {
    const clean = prefix.replace(/^\/+|\/+$/g, "");
    if (!clean) return [];
    const parts = clean.split("/");
    return parts.map((segment, index) => ({
      label: segment,
      prefix: `${parts.slice(0, index + 1).join("/")}/`,
    }));
  }, [prefix]);

  const fetchFiles = useCallback(
    async (opts: { targetPrefix: string; cursor?: string | null; append?: boolean }) => {
      if (!selectedAccount || !selectedAccount.enabled) return;
      if (opts.append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setSelectedKeys(new Set());
      }
      setError(null);

      try {
        const params = new URLSearchParams();
        params.set("accountId", selectedAccount.id);
        if (opts.targetPrefix) params.set("prefix", opts.targetPrefix);
        if (searchQuery.trim()) params.set("q", searchQuery.trim());
        if (opts.cursor) params.set("cursor", opts.cursor);
        params.set("limit", "100");

        const res = await fetch(`/admin/api/storage/files?${params.toString()}`, {
          credentials: "same-origin",
        });
        const body = (await res.json().catch(() => null)) as ListFilesResponse | null;
        if (!res.ok || !body || !body.ok) {
          const msg =
            (body && !body.ok && body.error) || `Failed to list files (HTTP ${res.status}).`;
          setError(msg);
          if (!opts.append) {
            setFolders([]);
            setObjects([]);
            setTruncated(false);
            setNextCursor(null);
          }
          return;
        }

        if (opts.append) {
          setFolders((prev) => Array.from(new Set([...prev, ...body.folders])));
          setObjects((prev) => {
            const seen = new Set(prev.map((item) => item.key));
            return [...prev, ...body.objects.filter((item) => !seen.has(item.key))];
          });
        } else {
          setFolders(body.folders);
          setObjects(body.objects);
        }
        setTruncated(body.truncated);
        setNextCursor(body.nextCursor);
      } catch {
        setError("Network error while listing storage objects.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [selectedAccount, searchQuery]
  );

  useEffect(() => {
    setPrefix(initialPrefix);
    setPrefixInput(initialPrefix);
  }, [initialPrefix]);

  useEffect(() => {
    void fetchFiles({ targetPrefix: prefix });
  }, [fetchFiles, prefix, accountId]);

  function navigatePrefix(nextPrefix: string) {
    const clean = nextPrefix.trim();
    setPrefix(clean);
    setPrefixInput(clean);
  }

  function toggleSelection(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelectAll() {
    if (objects.length === 0) return;
    if (selectedKeys.size === objects.length) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(objects.map((o) => o.key)));
    }
  }

  function handleFilePicked(file: File | null) {
    setUploadFile(file);
    setUploadError(null);
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError("File exceeds the 25 MiB Worker upload limit.");
      return;
    }
    const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
    setUploadKey(cleanPrefix ? `${cleanPrefix}/${file.name}` : file.name);
  }

  async function submitUpload(confirmProtected: boolean) {
    if (!selectedAccount || !uploadFile || uploading) return;
    if (uploadFile.size > MAX_UPLOAD_BYTES) {
      setUploadError("File exceeds the 25 MiB Worker upload limit.");
      return;
    }

    setUploading(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.set("accountId", selectedAccount.id);
      if (uploadKey.trim()) form.set("key", uploadKey.trim());
      if (prefix.trim()) form.set("prefix", prefix.trim());
      form.set("overwrite", uploadOverwrite ? "true" : "false");
      form.set("confirmProtected", confirmProtected ? "true" : "false");
      form.set("file", uploadFile);

      const res = await fetch("/admin/api/storage/files/upload", {
        method: "POST",
        credentials: "same-origin",
        body: form,
      });
      const body = (await res.json().catch(() => null)) as UploadResponse | null;
      if (res.status === 409 && body && !body.ok && body.reason === "protected-git-object") {
        setProtectedUploadConfirmOpen(true);
        return;
      }
      if (!res.ok || !body || !body.ok) {
        const msg = (body && !body.ok && body.error) || `Upload failed (HTTP ${res.status}).`;
        setUploadError(msg);
        showToast({ tone: "error", title: "Upload failed", message: msg });
        return;
      }

      setProtectedUploadConfirmOpen(false);
      setUploadFile(null);
      setUploadKey("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      showToast({
        tone: "success",
        title: "File uploaded",
        message: `${body.key} (${formatStorageBytes(body.size)})`,
      });
      await fetchFiles({ targetPrefix: prefix });
    } catch {
      setUploadError("Network error while uploading object.");
    } finally {
      setUploading(false);
    }
  }

  function requestDelete(keys: string[]) {
    if (keys.length === 0 || isReadOnlyPublic) return;
    const protectedKeys =
      selectedAccount?.id === BUILTIN_R2_STORAGE_ID ? keys.filter((k) => isProtectedGitKey(k)) : [];
    setDeleteError(null);
    setPendingDelete({ keys, protectedKeys });
  }

  async function executeDelete() {
    if (!selectedAccount || !pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch("/admin/api/storage/files", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: selectedAccount.id,
          keys: pendingDelete.keys,
          confirmProtected: pendingDelete.protectedKeys.length > 0,
        }),
      });
      const body = (await res.json().catch(() => null)) as DeleteResponse | null;
      if (res.status === 409 && body && !body.ok && body.reason === "protected-git-object") {
        setPendingDelete({
          keys: pendingDelete.keys,
          protectedKeys: body.protectedKeys ?? pendingDelete.keys,
        });
        setDeleteError(body.error ?? "Type CONFIRM GIT DO to delete protected Git objects.");
        return;
      }
      if (!res.ok || !body || !body.ok) {
        const msg = (body && !body.ok && body.error) || `Delete failed (HTTP ${res.status}).`;
        setDeleteError(msg);
        return;
      }

      const deletedSet = new Set(body.deletedKeys);
      setObjects((prev) => prev.filter((item) => !deletedSet.has(item.key)));
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const k of body.deletedKeys) next.delete(k);
        return next;
      });
      setPendingDelete(null);

      if (body.failed.length > 0) {
        showToast({
          tone: "error",
          title: `Deleted ${body.deletedKeys.length}, ${body.failed.length} failed`,
          message: body.failed[0]?.message ?? "Partial delete error",
        });
      } else {
        showToast({
          tone: "success",
          title: `Deleted ${body.deletedKeys.length} object(s)`,
        });
      }
    } catch {
      setDeleteError("Network error while deleting objects.");
    } finally {
      setDeleting(false);
    }
  }

  async function handleCopyDownloadLink(key: string) {
    if (!selectedAccount || presigningKey) return;
    setPresigningKey(key);
    try {
      const params = new URLSearchParams({
        accountId: selectedAccount.id,
        key,
        mode: "presign",
      });
      const res = await fetch(`/admin/api/storage/files/download?${params.toString()}`, {
        credentials: "same-origin",
      });
      const body = (await res.json().catch(() => null)) as PresignResponse | null;
      if (!res.ok || !body || !body.ok) {
        const msg =
          (body && !body.ok && body.error) || `Could not build download link (HTTP ${res.status}).`;
        showToast({ tone: "error", title: "Link failed", message: msg });
        return;
      }

      const targetUrl =
        body.url ??
        `${window.location.origin}/admin/api/storage/files/download?accountId=${encodeURIComponent(
          selectedAccount.id
        )}&key=${encodeURIComponent(key)}`;

      await copyToClipboard(targetUrl, {
        label: "download URL",
        successTitle:
          body.mode === "presigned"
            ? "Presigned link copied (5m)"
            : body.mode === "public"
              ? "Public download URL copied"
              : "Protected download link copied",
        successMessage: key,
      });
    } catch {
      showToast({ tone: "error", title: "Network error", message: "Could not generate link." });
    } finally {
      setPresigningKey(null);
    }
  }

  function handlePrefixSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (prefixInput !== prefix) {
      setPrefix(prefixInput);
    } else {
      void fetchFiles({ targetPrefix: prefix });
    }
  }

  return (
    <div className="space-y-3.5">
      {/* Top Account & Navigation Bar */}
      <div className="flex flex-col gap-2.5 border border-border bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="files-account-select" className="text-[12px] font-medium text-fgBody">
              Bucket Account
            </label>
            <select
              id="files-account-select"
              value={selectedAccount?.id ?? BUILTIN_R2_STORAGE_ID}
              onChange={(e) => {
                setPrefix("");
                setPrefixInput("");
                onSelectAccount(e.target.value);
              }}
              className={toolbarSelectClasses}
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id} disabled={!acc.enabled}>
                  {acc.name} ({acc.bucket}){!acc.enabled ? " [Disabled]" : ""}
                </option>
              ))}
            </select>

            {selectedAccount ? (
              <Badge variant={isReadOnlyPublic ? "warning" : "default"}>
                {isReadOnlyPublic
                  ? "Public Read-Only"
                  : selectedAccount.id === BUILTIN_R2_STORAGE_ID
                    ? "Git do/ Guard Active"
                    : selectedAccount.accessMode}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedKeys.size > 0 && !isReadOnlyPublic ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => requestDelete(Array.from(selectedKeys))}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Delete Selected ({selectedKeys.size})</span>
              </Button>
            ) : null}

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void fetchFiles({ targetPrefix: prefix })}
              disabled={loading}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{loading ? "Loading…" : "Refresh"}</span>
            </Button>

            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={isReadOnlyPublic || hasKeyMismatch || !selectedAccount?.enabled}
              onClick={() => setUploadOpen((cur) => !cur)}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{uploadOpen ? "Hide Upload" : "Upload File"}</span>
            </Button>
          </div>
        </div>

        {/* Breadcrumb + Prefix/Filter Controls */}
        <form
          onSubmit={handlePrefixSearchSubmit}
          className="flex flex-col gap-2 border-t border-borderSubtle pt-2.5 sm:flex-row sm:items-center"
        >
          <div className="flex flex-1 flex-wrap items-center gap-1 font-mono text-[11px] text-fgMuted">
            <button
              type="button"
              onClick={() => navigatePrefix("")}
              className="border border-border bg-canvas px-1.5 py-0.5 text-fgBody hover:bg-surfaceHover hover:text-fg"
            >
              Root
            </button>
            {breadcrumbs.map((crumb) => (
              <span key={crumb.prefix} className="inline-flex items-center gap-1">
                <ChevronRight className="h-3 w-3 text-fgMuted" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => navigatePrefix(crumb.prefix)}
                  className="border border-border bg-canvas px-1.5 py-0.5 text-fgBody hover:bg-surfaceHover hover:text-fg"
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={prefixInput}
              onChange={(e) => setPrefixInput(e.target.value)}
              placeholder="Prefix (e.g. notes/)"
              aria-label="Object key prefix"
              className={`${toolbarInputClasses} font-mono sm:w-44`}
            />
            <div className="relative w-full sm:w-44">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-fgMuted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter visible keys..."
                aria-label="Filter objects by key"
                className={`${toolbarInputClasses} pl-8`}
              />
            </div>
            <Button type="submit" variant="secondary" size="sm" disabled={loading}>
              Go
            </Button>
          </div>
        </form>
      </div>

      {/* Upload Drop/Form Panel */}
      {uploadOpen ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitUpload(false);
          }}
          className="space-y-3 border border-border bg-surface p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-[13px] font-semibold text-fg">
              Upload Object to {selectedAccount?.name}
            </h3>
            <span className="font-mono text-[11px] text-fgMuted">Max 25 MiB per file</span>
          </div>

          {uploadError ? <ErrorBanner>{uploadError}</ErrorBanner> : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="st-upload-file"
                className="mb-1 block text-[11px] font-medium text-fgBody"
              >
                Choose File
              </label>
              <input
                ref={fileInputRef}
                id="st-upload-file"
                type="file"
                required
                onChange={(e) => handleFilePicked(e.target.files?.[0] ?? null)}
                className="block w-full border border-border bg-canvas px-2 py-1.5 text-[12px] text-fgBody file:mr-2 file:border file:border-border file:bg-surface file:px-2 file:py-0.5 file:text-[11px] file:text-fg"
              />
            </div>

            <div>
              <label
                htmlFor="st-upload-key"
                className="mb-1 block text-[11px] font-medium text-fgBody"
              >
                Destination Object Key
              </label>
              <input
                id="st-upload-key"
                type="text"
                required
                value={uploadKey}
                onChange={(e) => setUploadKey(e.target.value)}
                placeholder="folder/filename.ext"
                className={`${inputClasses} h-9 font-mono text-[12px]`}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-[12px] text-fgBody">
              <input
                type="checkbox"
                checked={uploadOverwrite}
                onChange={(e) => setUploadOverwrite(e.target.checked)}
                className="h-3.5 w-3.5 rounded-none border-border bg-canvas accent-accent"
              />
              <span>Overwrite if object already exists</span>
            </label>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setUploadOpen(false)}
                disabled={uploading}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={uploading || !uploadFile || !uploadKey.trim()}
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{uploading ? "Uploading…" : "Upload Object"}</span>
              </Button>
            </div>
          </div>
        </form>
      ) : null}

      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      {/* Folders + Objects Table */}
      <div className="overflow-x-auto border border-border bg-surface">
        {loading && objects.length === 0 && folders.length === 0 ? (
          <div className="p-6 text-center text-[12px] text-fgMuted">
            Loading objects from bucket…
          </div>
        ) : folders.length === 0 && objects.length === 0 ? (
          <EmptyState
            icon={<Folder className="h-4 w-4" aria-hidden="true" />}
            title="No objects under this prefix"
            detail={
              prefix
                ? `No files or subfolders found under "${prefix}".`
                : "This bucket prefix currently has no objects."
            }
          />
        ) : (
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-border bg-canvas text-[11px] font-medium uppercase tracking-wider text-fgMuted">
                <th className="w-9 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label="Select all objects on page"
                    checked={objects.length > 0 && selectedKeys.size === objects.length}
                    onChange={toggleSelectAll}
                    disabled={objects.length === 0 || isReadOnlyPublic}
                    className="h-3.5 w-3.5 rounded-none border-border bg-surface accent-accent"
                  />
                </th>
                <th className="px-3 py-2">Key / Folder</th>
                <th className="w-24 px-3 py-2 text-right">Size</th>
                <th className="hidden w-32 px-3 py-2 sm:table-cell">Updated</th>
                <th className="w-44 px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-borderSubtle">
              {prefix ? (
                <tr className="hover:bg-surfaceHover/50">
                  <td className="px-3 py-2" />
                  <td colSpan={4} className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => {
                        const parts = prefix.replace(/^\/+|\/+$/g, "").split("/");
                        parts.pop();
                        navigatePrefix(parts.length > 0 ? `${parts.join("/")}/` : "");
                      }}
                      className="inline-flex items-center gap-1.5 font-mono text-[12px] text-fgBody hover:text-fg"
                    >
                      <ArrowLeft className="h-3.5 w-3.5 text-fgMuted" aria-hidden="true" />
                      <span>.. (Parent prefix)</span>
                    </button>
                  </td>
                </tr>
              ) : null}

              {folders.map((folderPrefix) => (
                <tr key={folderPrefix} className="hover:bg-surfaceHover/50">
                  <td className="px-3 py-2" />
                  <td colSpan={3} className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => navigatePrefix(folderPrefix)}
                      className="inline-flex items-center gap-2 font-mono text-[12px] font-medium text-accent hover:underline"
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{folderPrefix}</span>
                    </button>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => navigatePrefix(folderPrefix)}
                    >
                      Open
                    </Button>
                  </td>
                </tr>
              ))}

              {objects.map((obj) => {
                const isSelected = selectedKeys.has(obj.key);
                const downloadHref = `/admin/api/storage/files/download?accountId=${encodeURIComponent(
                  selectedAccount?.id ?? BUILTIN_R2_STORAGE_ID
                )}&key=${encodeURIComponent(obj.key)}`;

                return (
                  <tr key={obj.key} className="hover:bg-surfaceHover/50">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={isReadOnlyPublic}
                        aria-label={`Select ${obj.key}`}
                        onChange={() => toggleSelection(obj.key)}
                        className="h-3.5 w-3.5 rounded-none border-border bg-canvas accent-accent"
                      />
                    </td>
                    <td className="max-w-md px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <FileIcon
                          className="h-3.5 w-3.5 shrink-0 text-fgMuted"
                          aria-hidden="true"
                        />
                        <span className="break-all font-mono text-[12px] text-fg">{obj.key}</span>
                        {obj.protectedGit ? (
                          <Badge variant="warning">
                            <ShieldAlert className="mr-1 h-2.5 w-2.5" aria-hidden="true" />
                            Git do/
                          </Badge>
                        ) : obj.brandAsset ? (
                          <Badge variant="accent">Site Asset</Badge>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums text-fgBody">
                      {formatStorageBytes(obj.size)}
                    </td>
                    <td className="hidden px-3 py-2 text-[11px] text-fgMuted sm:table-cell">
                      {obj.lastModified ? formatRelativeTime(obj.lastModified) : "—"}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <a
                          href={downloadHref}
                          download
                          className="inline-flex h-7 items-center gap-1 rounded-none border border-border bg-canvas px-2 text-[11px] font-medium text-fgBody no-underline hover:bg-surfaceHover hover:text-fg"
                          title="Download object"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          <span>Get</span>
                        </a>

                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={presigningKey === obj.key}
                          onClick={() => void handleCopyDownloadLink(obj.key)}
                          title="Copy download / presigned URL"
                        >
                          <Link2 className="h-3 w-3" aria-hidden="true" />
                        </Button>

                        {!isReadOnlyPublic ? (
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            onClick={() => requestDelete([obj.key])}
                            title="Delete object"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {truncated && nextCursor ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loadingMore}
            onClick={() =>
              void fetchFiles({ targetPrefix: prefix, cursor: nextCursor, append: true })
            }
          >
            {loadingMore ? "Loading more…" : "Load More Objects"}
          </Button>
        </div>
      ) : null}

      {/* Delete Object / Git do/ Safety Confirmation Modal */}
      <ConfirmModal
        open={pendingDelete !== null}
        title={
          pendingDelete && pendingDelete.protectedKeys.length > 0
            ? "Protected Git Storage Override"
            : "Delete Storage Object(s)"
        }
        description={
          pendingDelete
            ? pendingDelete.protectedKeys.length > 0
              ? `WARNING: ${pendingDelete.protectedKeys.length} selected key(s) reside inside live Git-managed "do/" pack/loose storage:\n${pendingDelete.protectedKeys
                  .slice(0, 5)
                  .join(
                    "\n"
                  )}\n\nDeleting live Git packs can corrupt repository history unless they are orphaned prefixes.`
              : `Permanently delete ${pendingDelete.keys.length} selected object(s) from "${selectedAccount?.name}"?\n\n${pendingDelete.keys
                  .slice(0, 5)
                  .join("\n")}`
            : ""
        }
        confirmLabel={
          pendingDelete && pendingDelete.protectedKeys.length > 0
            ? "Delete Protected Git Objects"
            : "Delete Permanently"
        }
        variant="danger"
        requireText={
          pendingDelete && pendingDelete.protectedKeys.length > 0 ? "CONFIRM GIT DO" : undefined
        }
        busy={deleting}
        error={deleteError}
        onCancel={() => {
          if (!deleting) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
        onConfirm={executeDelete}
      />

      {/* Protected Upload Override Modal */}
      <ConfirmModal
        open={protectedUploadConfirmOpen}
        title="Confirm Overwrite Inside Git do/"
        description={`Destination key "${uploadKey}" writes inside live Git-managed "do/" object storage in REPO_BUCKET.\n\nType CONFIRM GIT DO if you intentionally want to write there.`}
        confirmLabel="Confirm Protected Upload"
        variant="danger"
        requireText="CONFIRM GIT DO"
        busy={uploading}
        error={uploadError}
        onCancel={() => {
          if (!uploading) setProtectedUploadConfirmOpen(false);
        }}
        onConfirm={() => submitUpload(true)}
      />
    </div>
  );
}
