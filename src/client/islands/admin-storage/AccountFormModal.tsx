/// <reference lib="dom" />

import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, PlugZap, X, XCircle } from "lucide-react";

import {
  defaultRegionForProvider,
  type StorageAccessMode,
  type StorageAccountSummary,
  type StorageProvider,
  type StorageTestConnectionResult,
} from "@/shared/storage/accounts";
import {
  Badge,
  Button,
  ErrorBanner,
  inputClasses,
  selectClasses,
  showToast,
  textareaClasses,
} from "@/client/components/ui";

type AccountFormModalProps = {
  open: boolean;
  editingAccount: StorageAccountSummary | null;
  onClose: () => void;
  onSaved: (account: StorageAccountSummary, mode: "created" | "updated") => void;
};

type AccountMutationResponse =
  { ok: true; account: StorageAccountSummary } | { ok: false; reason?: string; error?: string };

type AccountTestResponse =
  | { ok: true; accountId: string | null; result: StorageTestConnectionResult }
  | { ok: false; reason?: string; error?: string };

export function AccountFormModal({
  open,
  editingAccount,
  onClose,
  onSaved,
}: AccountFormModalProps) {
  const isEditing = editingAccount !== null;

  const [name, setName] = useState("");
  const [provider, setProvider] = useState<StorageProvider>("r2");
  const [accessMode, setAccessMode] = useState<StorageAccessMode>("private");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [region, setRegion] = useState("auto");
  const [bucket, setBucket] = useState("");
  const [basePrefix, setBasePrefix] = useState("");
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [forcePathStyle, setForcePathStyle] = useState(true);
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [clearCredentials, setClearCredentials] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<StorageTestConnectionResult | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingAccount) {
      setName(editingAccount.name);
      setProvider(editingAccount.provider);
      setAccessMode(editingAccount.accessMode);
      setEndpointUrl(editingAccount.endpointUrl);
      setRegion(editingAccount.region);
      setBucket(editingAccount.bucket);
      setBasePrefix(editingAccount.basePrefix);
      setPublicBaseUrl(editingAccount.publicBaseUrl);
      setForcePathStyle(editingAccount.forcePathStyle);
      setAccessKeyId("");
      setSecretAccessKey("");
      setClearCredentials(false);
      setEnabled(editingAccount.enabled);
      setNotes(editingAccount.notes);
    } else {
      setName("");
      setProvider("r2");
      setAccessMode("private");
      setEndpointUrl("");
      setRegion("auto");
      setBucket("");
      setBasePrefix("");
      setPublicBaseUrl("");
      setForcePathStyle(true);
      setAccessKeyId("");
      setSecretAccessKey("");
      setClearCredentials(false);
      setEnabled(true);
      setNotes("");
    }
    setFormError(null);
    setTestResult(null);
  }, [open, editingAccount]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !submitting && !testing) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, testing, onClose]);

  if (!open) return null;

  function handleProviderChange(nextProvider: StorageProvider) {
    setProvider(nextProvider);
    if (!isEditing && (region === "auto" || region === "us-east-1" || !region.trim())) {
      setRegion(defaultRegionForProvider(nextProvider));
    }
    setTestResult(null);
  }

  async function handleTestConnection() {
    if (testing || submitting) return;
    setTesting(true);
    setFormError(null);
    setTestResult(null);

    try {
      const payload: Record<string, unknown> = {
        provider,
        accessMode,
        endpointUrl: endpointUrl.trim(),
        region: region.trim() || defaultRegionForProvider(provider),
        bucket: bucket.trim(),
        basePrefix: basePrefix.trim(),
        publicBaseUrl: publicBaseUrl.trim(),
        forcePathStyle,
      };
      if (editingAccount) {
        payload.accountId = editingAccount.id;
      }
      if (accessKeyId.trim() || secretAccessKey.trim()) {
        payload.accessKeyId = accessKeyId.trim();
        payload.secretAccessKey = secretAccessKey.trim();
      }

      const res = await fetch("/admin/api/storage/accounts/test", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as AccountTestResponse | null;
      if (!res.ok || !body || !body.ok) {
        const msg =
          (body && !body.ok && body.error) || `Connection check failed (HTTP ${res.status}).`;
        setFormError(msg);
        showToast({ tone: "error", title: "Connection test failed", message: msg });
        return;
      }

      setTestResult(body.result);
      showToast({
        tone: body.result.ok ? "success" : "error",
        title: body.result.ok ? "Storage connection OK" : "Storage probe returned error",
        message: body.result.message,
      });
    } catch {
      const msg = "Network error while probing storage endpoint.";
      setFormError(msg);
      showToast({ tone: "error", title: "Connection test failed", message: msg });
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || testing) return;
    setSubmitting(true);
    setFormError(null);

    try {
      const url = isEditing
        ? `/admin/api/storage/accounts/${encodeURIComponent(editingAccount.id)}`
        : "/admin/api/storage/accounts";
      const method = isEditing ? "PATCH" : "POST";

      const payload: Record<string, unknown> = {
        name: name.trim(),
        provider,
        accessMode,
        endpointUrl: endpointUrl.trim(),
        region: region.trim() || defaultRegionForProvider(provider),
        bucket: bucket.trim(),
        basePrefix: basePrefix.trim(),
        publicBaseUrl: publicBaseUrl.trim(),
        forcePathStyle,
        enabled,
        notes: notes.trim(),
      };

      if (accessKeyId.trim() || secretAccessKey.trim()) {
        payload.accessKeyId = accessKeyId.trim();
        payload.secretAccessKey = secretAccessKey.trim();
      } else if (isEditing && clearCredentials) {
        payload.clearCredentials = true;
      }

      const res = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as AccountMutationResponse | null;
      if (!res.ok || !body || !body.ok) {
        const msg =
          (body && !body.ok && body.error) ||
          `Could not save storage account (HTTP ${res.status}).`;
        setFormError(msg);
        showToast({ tone: "error", title: "Save failed", message: msg });
        return;
      }

      onSaved(body.account, isEditing ? "updated" : "created");
    } catch {
      const msg = "Network error while saving storage account.";
      setFormError(msg);
      showToast({ tone: "error", title: "Save failed", message: msg });
    } finally {
      setSubmitting(false);
    }
  }

  const credentialsOptional = accessMode !== "private";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/80 p-3 backdrop-blur-xs sm:p-4"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting && !testing) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="storage-account-modal-title"
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-none border border-border bg-surface"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-surface px-4 py-3">
          <div>
            <h2 id="storage-account-modal-title" className="m-0 text-[14px] font-semibold text-fg">
              {isEditing ? `Edit Storage Account · ${editingAccount.name}` : "Add R2 / S3 Account"}
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-fgMuted">
              Connect Cloudflare R2, AWS S3, or public/private S3-compatible buckets. Credentials
              are sealed with AES-256-GCM before storing in D1.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting || testing}
            aria-label="Close storage account dialog"
            className="inline-flex h-7 w-7 items-center justify-center rounded-none border border-border bg-canvas text-fgMuted hover:bg-surfaceHover hover:text-fg disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3.5 p-4">
          {formError ? <ErrorBanner>{formError}</ErrorBanner> : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="st-account-name"
                className="mb-1 block text-[12px] font-medium text-fgBody"
              >
                Account Label
              </label>
              <input
                id="st-account-name"
                type="text"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Production R2 Archive"
                className={inputClasses}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor="st-account-provider"
                  className="mb-1 block text-[12px] font-medium text-fgBody"
                >
                  Provider
                </label>
                <select
                  id="st-account-provider"
                  value={provider}
                  onChange={(e) => handleProviderChange(e.target.value as StorageProvider)}
                  className={selectClasses}
                >
                  <option value="r2">Cloudflare R2</option>
                  <option value="s3">AWS S3</option>
                  <option value="s3-compatible">S3 Compatible</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="st-account-mode"
                  className="mb-1 block text-[12px] font-medium text-fgBody"
                >
                  Access Mode
                </label>
                <select
                  id="st-account-mode"
                  value={accessMode}
                  onChange={(e) => {
                    setAccessMode(e.target.value as StorageAccessMode);
                    setTestResult(null);
                  }}
                  className={selectClasses}
                >
                  <option value="private">Private (Signed)</option>
                  <option value="public">Public (Read-Only)</option>
                  <option value="public-write">Public (Read/Write)</option>
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_130px]">
            <div>
              <label
                htmlFor="st-account-endpoint"
                className="mb-1 block text-[12px] font-medium text-fgBody"
              >
                Endpoint URL
              </label>
              <input
                id="st-account-endpoint"
                type="url"
                required
                value={endpointUrl}
                onChange={(e) => {
                  setEndpointUrl(e.target.value);
                  setTestResult(null);
                }}
                placeholder={
                  provider === "r2"
                    ? "https://<account-id>.r2.cloudflarestorage.com"
                    : "https://s3.us-east-1.amazonaws.com"
                }
                className={`${inputClasses} font-mono text-[12px]`}
              />
            </div>
            <div>
              <label
                htmlFor="st-account-region"
                className="mb-1 block text-[12px] font-medium text-fgBody"
              >
                Region
              </label>
              <input
                id="st-account-region"
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                placeholder={defaultRegionForProvider(provider)}
                className={`${inputClasses} font-mono text-[12px]`}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="st-account-bucket"
                className="mb-1 block text-[12px] font-medium text-fgBody"
              >
                Bucket Name
              </label>
              <input
                id="st-account-bucket"
                type="text"
                required
                value={bucket}
                onChange={(e) => {
                  setBucket(e.target.value);
                  setTestResult(null);
                }}
                placeholder="my-storage-bucket"
                className={`${inputClasses} font-mono text-[12px]`}
              />
            </div>
            <div>
              <label
                htmlFor="st-account-prefix"
                className="mb-1 block text-[12px] font-medium text-fgBody"
              >
                Base Prefix (optional)
              </label>
              <input
                id="st-account-prefix"
                type="text"
                value={basePrefix}
                onChange={(e) => setBasePrefix(e.target.value)}
                placeholder="backups/ or leave empty"
                className={`${inputClasses} font-mono text-[12px]`}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="st-account-public-url"
              className="mb-1 block text-[12px] font-medium text-fgBody"
            >
              Public Download Base URL (optional CDN / custom domain)
            </label>
            <input
              id="st-account-public-url"
              type="url"
              value={publicBaseUrl}
              onChange={(e) => setPublicBaseUrl(e.target.value)}
              placeholder="https://cdn.example.com"
              className={`${inputClasses} font-mono text-[12px]`}
            />
          </div>

          <div className="space-y-2.5 border border-border bg-canvas p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-fg">
                API Credentials{" "}
                {credentialsOptional ? "(optional for public buckets)" : "(required)"}
              </span>
              {isEditing && editingAccount.hasCredentials ? (
                <Badge
                  variant={editingAccount.credentialStatus === "key_mismatch" ? "error" : "default"}
                >
                  {editingAccount.credentialStatus === "key_mismatch"
                    ? "Key mismatch · re-enter below"
                    : `Saved: ${editingAccount.accessKeyPreview || "encrypted"}`}
                </Badge>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="st-account-key"
                  className="mb-1 block text-[11px] font-medium text-fgMuted"
                >
                  Access Key ID {isEditing ? "(leave blank to keep)" : ""}
                </label>
                <input
                  id="st-account-key"
                  type="text"
                  autoComplete="off"
                  value={accessKeyId}
                  onChange={(e) => {
                    setAccessKeyId(e.target.value);
                    if (e.target.value) setClearCredentials(false);
                    setTestResult(null);
                  }}
                  placeholder={isEditing ? "Keep existing key" : "AKIA... or R2 Access Key"}
                  className={`${inputClasses} font-mono text-[12px]`}
                />
              </div>
              <div>
                <label
                  htmlFor="st-account-secret"
                  className="mb-1 block text-[11px] font-medium text-fgMuted"
                >
                  Secret Access Key {isEditing ? "(leave blank to keep)" : ""}
                </label>
                <input
                  id="st-account-secret"
                  type="password"
                  autoComplete="new-password"
                  value={secretAccessKey}
                  onChange={(e) => {
                    setSecretAccessKey(e.target.value);
                    if (e.target.value) setClearCredentials(false);
                    setTestResult(null);
                  }}
                  placeholder={isEditing ? "Keep existing secret" : "Secret key"}
                  className={`${inputClasses} font-mono text-[12px]`}
                />
              </div>
            </div>

            {isEditing && editingAccount.hasCredentials && credentialsOptional ? (
              <label className="flex items-center gap-2 text-[11px] text-fgMuted">
                <input
                  type="checkbox"
                  checked={clearCredentials}
                  onChange={(e) => {
                    setClearCredentials(e.target.checked);
                    if (e.target.checked) {
                      setAccessKeyId("");
                      setSecretAccessKey("");
                    }
                  }}
                  className="h-3.5 w-3.5 rounded-none border-border bg-surface accent-accent"
                />
                <span>Clear saved credentials (switch to unsigned public access)</span>
              </label>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[12px] text-fgBody">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={forcePathStyle}
                onChange={(e) => setForcePathStyle(e.target.checked)}
                className="h-3.5 w-3.5 rounded-none border-border bg-canvas accent-accent"
              />
              <span>Force path-style URLs (recommended for R2 / MinIO / B2)</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded-none border-border bg-canvas accent-accent"
              />
              <span>Account enabled</span>
            </label>
          </div>

          <div>
            <label
              htmlFor="st-account-notes"
              className="mb-1 block text-[12px] font-medium text-fgBody"
            >
              Notes (optional)
            </label>
            <textarea
              id="st-account-notes"
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Purpose, retention policy, or region notes..."
              className={`${textareaClasses} text-[12px]`}
            />
          </div>

          {testResult ? (
            <div
              className={`border px-3 py-2 text-[12px] ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-red-500/30 bg-red-500/10 text-red-300"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {testResult.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{testResult.ok ? "Connection verified" : "Connection check failed"}</span>
                </span>
                <span className="font-mono text-[11px] tabular-nums">
                  {testResult.httpStatus !== null ? `HTTP ${testResult.httpStatus} · ` : ""}
                  {testResult.latencyMs}ms · {testResult.sampleCount} sampled
                </span>
              </div>
              <p className="m-0 mt-1 text-[11px] opacity-90">{testResult.message}</p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-borderSubtle pt-3">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleTestConnection()}
              disabled={testing || submitting}
            >
              <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{testing ? "Testing…" : "Test Connection"}</span>
            </Button>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onClose}
                disabled={testing || submitting}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={submitting || testing}>
                {submitting ? "Saving…" : isEditing ? "Update & Save" : "Save Account"}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
