import { desc, eq } from "drizzle-orm";

import type { StorageAccountStatus } from "@/shared/storage/accounts";
import type { Db } from "@/worker/db/d1/client";
import {
  type NewStorageAccountRow,
  type StorageAccountRow,
  storageAccounts,
} from "@/worker/db/d1/schema/storageAccounts";

export type UpdateStorageAccountPatch = Partial<
  Pick<
    StorageAccountRow,
    | "name"
    | "provider"
    | "accessMode"
    | "endpointUrl"
    | "region"
    | "bucket"
    | "basePrefix"
    | "publicBaseUrl"
    | "forcePathStyle"
    | "accessKeyIdEnc"
    | "secretAccessKeyEnc"
    | "accessKeyPreview"
    | "enabled"
    | "notes"
    | "lastStatus"
    | "lastCheckedAt"
    | "lastLatencyMs"
    | "lastError"
  >
> & {
  updatedAt: number;
};

export async function listStorageAccounts(db: Db): Promise<StorageAccountRow[]> {
  return db.select().from(storageAccounts).orderBy(desc(storageAccounts.updatedAt));
}

export async function findStorageAccountById(
  db: Db,
  id: string
): Promise<StorageAccountRow | undefined> {
  const rows = await db.select().from(storageAccounts).where(eq(storageAccounts.id, id)).limit(1);
  return rows[0];
}

export async function findStorageAccountByName(
  db: Db,
  name: string
): Promise<StorageAccountRow | undefined> {
  const rows = await db
    .select()
    .from(storageAccounts)
    .where(eq(storageAccounts.name, name))
    .limit(1);
  return rows[0];
}

export async function insertStorageAccount(
  db: Db,
  row: NewStorageAccountRow
): Promise<StorageAccountRow | undefined> {
  const inserted = await db.insert(storageAccounts).values(row).onConflictDoNothing().returning();
  return inserted[0];
}

export async function updateStorageAccount(
  db: Db,
  id: string,
  patch: UpdateStorageAccountPatch
): Promise<StorageAccountRow | undefined> {
  const updated = await db
    .update(storageAccounts)
    .set(patch)
    .where(eq(storageAccounts.id, id))
    .returning();
  return updated[0];
}

export async function updateStorageAccountCheckStatus(
  db: Db,
  id: string,
  status: {
    lastStatus: StorageAccountStatus;
    lastCheckedAt: number;
    lastLatencyMs: number | null;
    lastError: string;
  }
): Promise<StorageAccountRow | undefined> {
  const updated = await db
    .update(storageAccounts)
    .set({
      lastStatus: status.lastStatus,
      lastCheckedAt: status.lastCheckedAt,
      lastLatencyMs: status.lastLatencyMs,
      lastError: status.lastError,
      updatedAt: status.lastCheckedAt,
    })
    .where(eq(storageAccounts.id, id))
    .returning();
  return updated[0];
}

export async function deleteStorageAccountById(
  db: Db,
  id: string
): Promise<StorageAccountRow | undefined> {
  const deleted = await db.delete(storageAccounts).where(eq(storageAccounts.id, id)).returning();
  return deleted[0];
}
