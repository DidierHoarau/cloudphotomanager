// https://learn.microsoft.com/en-us/onedrive/developer/?view=odsp-graph-online

import { Span } from "@opentelemetry/sdk-trace";
import { File } from "../../model/File";
import axios from "axios";
import { Folder } from "../../model/Folder";
import { OneDriveAccount } from "./OneDriveAccount";
import { FileMediaType } from "../../model/FileMediaType";

// Graph requests must not hang the sync workers: every call is bounded, and
// transient provider/throttling errors are retried with exponential backoff.
const GRAPH_REQUEST_TIMEOUT_MS = 30_000;
const GRAPH_MAX_ATTEMPTS = 3;
const GRAPH_RETRY_BACKOFF_MS = 500;
const GRAPH_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

function graphErrorStatus(err: unknown): number | undefined {
  return (err as { response?: { status?: number } })?.response?.status;
}

function isRetryableGraphError(err: unknown): boolean {
  const status = graphErrorStatus(err);
  // No HTTP response means a network/transport failure: worth a retry.
  return status === undefined || GRAPH_RETRYABLE_STATUSES.has(status);
}

function abortError(signal: AbortSignal): Error {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason instanceof Error) {
    return reason;
  }
  return new Error("The operation was aborted");
}

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const handle = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(handle);
      reject(abortError(signal));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// Bounded, retrying GET for the Graph JSON API. Never retries after the
// caller aborted: the abort is propagated immediately so a timed-out queue
// item does not keep issuing requests.
async function graphGetJson<T = any>(
  url: string,
  token: string,
  signal?: AbortSignal,
): Promise<T> {
  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      throw abortError(signal);
    }
    attempt += 1;
    try {
      const response = await axios.get(url, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: GRAPH_REQUEST_TIMEOUT_MS,
        signal,
      });
      return response.data as T;
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      if (attempt >= GRAPH_MAX_ATTEMPTS || !isRetryableGraphError(err)) {
        throw err;
      }
      await waitForRetry(GRAPH_RETRY_BACKOFF_MS * 2 ** (attempt - 1), signal);
    }
  }
}

export async function OneDriveInventoryListFilesInFolder(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folder: Folder,
  signal?: AbortSignal
): Promise<File[]> {
  const absoluteFolderPath = `${oneDriveAccount.getAccountDefinition().rootpath}/${folder.folderpath}`.replace(
    "//",
    "/"
  );
  const token = await oneDriveAccount.getToken(context);
  const folderId = (
    await graphGetJson(
      `https://graph.microsoft.com/v1.0/me/drive/root:${encodeURI(absoluteFolderPath)}`,
      token,
      signal
    )
  ).id;
  const files: File[] = [];
  let queryUrl = `https://graph.microsoft.com/v1.0/me/drive/items/${folderId}/children`;
  do {
    const children = await graphGetJson(queryUrl, token, signal);
    for (const child of children.value) {
      if (!child.folder || File.getMediaType(child.name) !== FileMediaType.unknown) {
        files.push(fileFromRaw(child, folderId, oneDriveAccount));
      }
    }
    queryUrl = children["@odata.nextLink"];
  } while (queryUrl);
  return files;
}

export async function OneDriveInventoryListFoldersInFolder(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folder: Folder,
  signal?: AbortSignal
): Promise<Folder[]> {
  const token = await oneDriveAccount.getToken(context);
  let queryUrl = `https://graph.microsoft.com/v1.0/me/drive/items/${folder.idCloud}/children`;
  const folders: Folder[] = [];
  do {
    const children = await graphGetJson(queryUrl, token, signal);
    for (const child of children.value) {
      if (child.folder) {
        folders.push(folderFromRaw(child, oneDriveAccount));
      }
    }
    queryUrl = children["@odata.nextLink"];
  } while (queryUrl);
  return folders;
}

export async function OneDriveInventoryListFolders(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folderId: string,
  folders: Folder[],
  signal?: AbortSignal
): Promise<void> {
  const token = await oneDriveAccount.getToken(context);
  const children = (
    await graphGetJson(
      `https://graph.microsoft.com/v1.0/me/drive/items/${folderId}/children`,
      token,
      signal
    )
  ).value;
  for (const child of children) {
    if (child.folder) {
      folders.push(folderFromRaw(child, oneDriveAccount));
      await OneDriveInventoryListFolders(
        context,
        oneDriveAccount,
        child.id,
        folders,
        signal
      );
    }
  }
}

export async function OneDriveInventoryGetFolderByPath(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folderpath: string,
  signal?: AbortSignal
): Promise<Folder> {
  const absoluteFolderPath = `${oneDriveAccount.getAccountDefinition().rootpath}/${folderpath.replace(
    /\/+$/,
    ""
  )}`.replace(/\/+/g, "/");
  const token = await oneDriveAccount.getToken(context);
  const folderRaw = await graphGetJson(
    `https://graph.microsoft.com/v1.0/me/drive/root:${encodeURI(absoluteFolderPath)}`,
    token,
    signal
  ).catch((err) => {
    if (graphErrorStatus(err) !== 404) {
      throw err;
    }
    return {} as any;
  });
  if (!folderRaw.id) {
    return null;
  }
  return folderFromRaw(folderRaw, oneDriveAccount);
}

export async function OneDriveInventoryGetFolder(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folderIn: Folder,
  signal?: AbortSignal
): Promise<Folder> {
  const token = await oneDriveAccount.getToken(context);
  const folderRaw = await graphGetJson(
    `https://graph.microsoft.com/v1.0/me/drive/items/${folderIn.idCloud}`,
    token,
    signal
  );
  return folderFromRaw(folderRaw, oneDriveAccount);
}

// Private Functions

function folderFromRaw(data: any, oneDriveAccount: OneDriveAccount): Folder {
  const folder = new Folder(
    oneDriveAccount.getAccountDefinition().id,
    oneDriveAccount.folderToDecodedRelative(`${data.parentReference.path}/${data.name}`)
  );
  folder.idCloud = data.id;
  folder.dateSync = new Date();
  folder.dateUpdated = new Date(data.lastModifiedDateTime);
  return folder;
}

function fileFromRaw(data: any, folderId: string, oneDriveAccount: OneDriveAccount): File {
  const file = new File(oneDriveAccount.getAccountDefinition().id, folderId, data.name);
  file.idCloud = data.id;
  file.dateSync = new Date();
  file.dateUpdated = new Date(data.lastModifiedDateTime);
  if (data.photo && data.photo.takenDateTime) {
    file.dateMedia = new Date(data.photo.takenDateTime);
  } else {
    file.dateMedia = new Date(data.fileSystemInfo.createdDateTime);
  }
  file.info = {
    size: data.size,
  };
  file.metadata = {};
  if (data.photo) {
    file.metadata.photo = data.photo;
  }
  if (data.video) {
    file.metadata.video = data.video;
  }
  if (data.image) {
    file.metadata.image = data.image;
  }
  // Graph v1.0 no longer returns sha256Hash; quickXorHash is the only hash
  // guaranteed for both OneDrive Personal and Business.
  file.hash = data.file?.hashes?.quickXorHash || data.file?.hashes?.sha256Hash || "";
  return file;
}
