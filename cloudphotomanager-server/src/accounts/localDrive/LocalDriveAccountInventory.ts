import { Span } from "@opentelemetry/sdk-trace";
import * as path from "path";
import { readdir, stat } from "fs-extra";
import { Folder } from "../../model/Folder";
import { LocalAccount } from "./LocalDriveAccount";
import { File } from "../../model/File";
import * as fs from "fs";
import * as crypto from "crypto";
import { PathIsInsideRoot } from "../../files/PathValidation";

const dateEmptyFolder = new Date("1900-01-01 00:00:00");

export async function LocalAccountInventoryGetFolder(
  context: Span,
  localAccount: LocalAccount,
  folder: Folder
): Promise<Folder> {
  return LocalAccountInventoryGetFolderByPath(
    context,
    localAccount,
    folder.folderpath
  );
}

export async function LocalAccountInventoryGetFolderByPath(
  context: Span,
  localAccount: LocalAccount,
  folderpath: string
): Promise<Folder> {
  const folder = new Folder(localAccount.getAccountDefinition().id, folderpath);
  folder.idCloud = path.join(
    localAccount.getAccountDefinition().rootpath,
    folderpath
  );
  if (
    !PathIsInsideRoot(
      localAccount.getAccountDefinition().rootpath,
      folder.idCloud
    )
  ) {
    throw new Error("Path outside account root");
  }
  folder.folderpath = folderpath;
  folder.dateSync = new Date();
  folder.dateUpdated = dateEmptyFolder;
  const items = await readdir(folder.idCloud);
  for (const item of items) {
    const stats = await stat(path.join(folder.idCloud, item));
    if (!stats.isDirectory()) {
      if (folder.dateUpdated < new Date(stats.mtimeMs)) {
        folder.dateUpdated = new Date(stats.mtimeMs);
      }
    }
  }
  return folder;
}

export async function LocalAccountInventoryListFoldersInFolder(
  context: Span,
  localAccount: LocalAccount,
  folder: Folder
): Promise<Folder[]> {
  const folderAccountId = localAccount.getAccountDefinition().id;
  const rootpath = localAccount.getAccountDefinition().rootpath;
  const folders: Folder[] = [];
  // One readdir pass: the previous version stat'ed every entry and then
  // re-listed every subfolder just to compute its dateUpdated, which made a
  // deep scan O(folders x children). The folder's own sync refreshes its
  // dateUpdated, so new folders start from the empty date.
  const entries = await readdir(folder.idCloud, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const folderpath = path.join(folder.folderpath, entry.name);
    const newFolder = new Folder(folderAccountId, folderpath);
    newFolder.idCloud = path.join(rootpath, folderpath);
    if (!PathIsInsideRoot(rootpath, newFolder.idCloud)) {
      throw new Error("Path outside account root");
    }
    newFolder.folderpath = folderpath;
    newFolder.dateSync = new Date();
    newFolder.dateUpdated = dateEmptyFolder;
    folders.push(newFolder);
  }
  return folders;
}

// (size, mtimeMs) identifies a file version; the sha256 is only recomputed
// when either changes, so an unchanged library is not re-hashed on every
// inventory pass. Bounded so a huge library cannot grow it without limit.
const FILE_HASH_CACHE_MAX_ENTRIES = 20_000;
const fileHashCache = new Map<
  string,
  { size: number; mtimeMs: number; hash: string }
>();

export function LocalAccountInventoryClearHashCache(): void {
  fileHashCache.clear();
}

function rememberHash(
  filePath: string,
  entry: { size: number; mtimeMs: number; hash: string }
): void {
  // Refresh recency for LRU eviction.
  fileHashCache.delete(filePath);
  fileHashCache.set(filePath, entry);
  while (fileHashCache.size > FILE_HASH_CACHE_MAX_ENTRIES) {
    const oldest = fileHashCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    fileHashCache.delete(oldest);
  }
}

async function calculateFileHash(filePath: string): Promise<string> {
  const stats = await stat(filePath);
  const cached = fileHashCache.get(filePath);
  if (
    cached &&
    cached.size === stats.size &&
    cached.mtimeMs === stats.mtimeMs
  ) {
    rememberHash(filePath, cached);
    return cached.hash;
  }
  const hash = await hashFileContent(filePath);
  rememberHash(filePath, {
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    hash,
  });
  return hash;
}

function hashFileContent(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export async function LocalAccountInventoryListFilesInFolder(
  context: Span,
  localAccount: LocalAccount,
  folder: Folder
): Promise<File[]> {
  const files: File[] = [];
  const entries = await readdir(folder.idCloud, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      continue;
    }
    const filePath = path.join(folder.idCloud, entry.name);
    const stats = await stat(filePath);
    const file = new File(
      localAccount.getAccountDefinition().id,
      folder.id,
      entry.name
    );
    file.dateSync = new Date();
    file.dateUpdated = new Date(stats.mtimeMs);
    file.idCloud = filePath;
    file.hash = await calculateFileHash(file.idCloud);
    files.push(file);
  }
  return files;
}
