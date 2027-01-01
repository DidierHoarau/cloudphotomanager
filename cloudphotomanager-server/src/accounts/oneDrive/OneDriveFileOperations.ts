// https://learn.microsoft.com/en-us/onedrive/developer/?view=odsp-graph-online

import { Span } from "@opentelemetry/sdk-trace";
import axios, { AxiosError, AxiosResponse } from "axios";
import * as fs from "fs-extra";
import { File } from "../../model/File";
import { Folder } from "../../model/Folder";
import { OTelLogger, OTelTracer } from "../../OTelContext";
import { OneDriveAccount } from "./OneDriveAccount";
import { OneDriveInventoryGetFolderByPath } from "./OneDriveInventory";
import {
  abortError,
  graphRequest,
  waitForRetry,
} from "./OneDriveGraph";

const logger = OTelLogger().createModuleLogger("OneDriveFileOperations");

const DOWNLOAD_REQUEST_TIMEOUT_MS = 30000;
const DOWNLOAD_STREAM_TIMEOUT_MS = 300000;
const DOWNLOAD_MAX_ATTEMPTS = 3;
const DOWNLOAD_RETRY_BASE_DELAY_MS = 1000;
const RETRYABLE_STATUS_CODES = [429, 500, 502, 503, 504];
// The Graph thumbnail endpoints intermittently answer 406 (SubStreamCached
// failures) and 416 from the server side; unlike whole-file downloads these
// are transient there and worth retrying.
const THUMBNAIL_RETRYABLE_STATUS_CODES = [406, 416, ...RETRYABLE_STATUS_CODES];
const THUMBNAIL_UNAVAILABLE_STATUS_CODES = [406, 416];

export class ItemNotFoundError extends Error {
  public constructor(idCloud: string) {
    super(`Item not found in OneDrive: ${idCloud}`);
    this.name = "ItemNotFoundError";
  }
}

export class ThumbnailNotAvailableError extends Error {
  public constructor(idCloud: string, status?: number) {
    super(
      `Thumbnail not available in OneDrive for item ${idCloud}` +
        (status ? ` (HTTP ${status})` : ""),
    );
    this.name = "ThumbnailNotAvailableError";
  }
}

function isNotFoundError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 404;
}

function isThumbnailUnavailableError(error: unknown): error is AxiosError {
  return (
    axios.isAxiosError(error) &&
    error.response !== undefined &&
    THUMBNAIL_UNAVAILABLE_STATUS_CODES.includes(error.response.status)
  );
}

async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  label: string,
  retryableStatusCodes: number[] = RETRYABLE_STATUS_CODES,
  signal?: AbortSignal,
): Promise<T> {
  let attempt = 1;
  for (;;) {
    if (signal?.aborted) {
      throw abortError(signal);
    }
    try {
      return await fn();
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      if (
        status === undefined ||
        !retryableStatusCodes.includes(status) ||
        attempt >= DOWNLOAD_MAX_ATTEMPTS
      ) {
        throw error;
      }
      const delayMs = DOWNLOAD_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      logger.warn(
        `${label} failed with HTTP ${status} (attempt ${attempt}/${DOWNLOAD_MAX_ATTEMPTS}), retrying in ${delayMs}ms`,
      );
      attempt += 1;
      await waitForRetry(delayMs, signal);
    }
  }
}

async function pipeResponseToFileAndVerify(
  response: AxiosResponse,
  filePath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(filePath);
    let receivedBytes = 0;
    const contentLengthHeader = response.headers["content-length"];
    const expectedBytes = Number(contentLengthHeader);
    const hasExpectedBytes =
      contentLengthHeader !== undefined && Number.isFinite(expectedBytes);

    const fail = async (error: Error) => {
      response.data.destroy();
      writer.destroy();
      try {
        await fs.unlink(filePath);
      } catch (unlinkError) {
        logger.warn(
          `Could not delete partial download ${filePath}: ${unlinkError}`,
        );
      }
      reject(error);
    };

    response.data.on("data", (chunk: Buffer) => {
      receivedBytes += chunk.length;
    });
    response.data.on("error", (error: Error) => {
      void fail(error);
    });
    writer.on("error", (error: Error) => {
      void fail(error);
    });
    writer.on("finish", () => {
      if (hasExpectedBytes && receivedBytes !== expectedBytes) {
        void fail(
          new Error(
            `Truncated download of ${filePath}: expected ${expectedBytes} bytes, received ${receivedBytes}`,
          ),
        );
        return;
      }
      resolve();
    });
    response.data.pipe(writer);
  });
}

async function requestStreamAndPipeToFile(
  url: string,
  headers: Record<string, string> | undefined,
  filePath: string,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw abortError(signal);
  }
  const abortController = new AbortController();
  const abortTimeout = setTimeout(
    () => abortController.abort(),
    DOWNLOAD_STREAM_TIMEOUT_MS,
  );
  const onExternalAbort = () => abortController.abort();
  signal?.addEventListener("abort", onExternalAbort, { once: true });
  try {
    const response: AxiosResponse = await axios({
      url,
      method: "GET",
      responseType: "stream",
      headers,
      timeout: DOWNLOAD_REQUEST_TIMEOUT_MS,
      signal: abortController.signal,
    });
    await pipeResponseToFileAndVerify(response, filePath);
  } finally {
    clearTimeout(abortTimeout);
    signal?.removeEventListener("abort", onExternalAbort);
  }
}

export async function OneDriveFileOperationsDownloadFile(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  file: File,
  folder: string,
  filename: string,
  signal?: AbortSignal,
): Promise<void> {
  const span = OTelTracer().startSpan(
    "OneDriveFileOperations_downloadFile",
    context,
  );
  const filePath = `${folder}/${filename}`;
  try {
    await retryWithBackoff(
      async () =>
        requestStreamAndPipeToFile(
          `https://graph.microsoft.com/v1.0/me/drive/items/${file.idCloud}/content`,
          { Authorization: `Bearer ${await oneDriveAccount.getToken(context)}` },
          filePath,
          signal,
        ),
      `Download of ${filePath}`,
      RETRYABLE_STATUS_CODES,
      signal,
    ).catch((error) => {
      if (isNotFoundError(error)) {
        throw new ItemNotFoundError(file.idCloud);
      }
      throw error;
    });
  } finally {
    span.end();
  }
}

export async function OneDriveFileOperationsDownloadThumbnail(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  file: File,
  folder: string,
  filename: string,
  signal?: AbortSignal,
): Promise<void> {
  const span = OTelTracer().startSpan(
    "OneDriveFileOperations_downloadFile",
    context,
  );
  const filePath = `${folder}/${filename}`;
  try {
    let thumbnailUrl: string | undefined;
    let metadataFailed = false;
    try {
      const response1 = await graphRequest({
        method: "GET",
        url: `https://graph.microsoft.com/v1.0/me/drive/items/${file.idCloud}/thumbnails`,
        token: await oneDriveAccount.getToken(context),
        signal,
        maxAttempts: DOWNLOAD_MAX_ATTEMPTS,
        retryableStatuses: THUMBNAIL_RETRYABLE_STATUS_CODES,
        retryBaseDelayMs: DOWNLOAD_RETRY_BASE_DELAY_MS,
      });
      thumbnailUrl = response1.data?.value?.[0]?.large?.url;
    } catch (metadataError) {
      if (signal?.aborted) {
        throw metadataError;
      }
      if (isNotFoundError(metadataError)) {
        throw new ItemNotFoundError(file.idCloud);
      }
      if (isThumbnailUnavailableError(metadataError)) {
        metadataFailed = true;
        logger.warn(
          `Thumbnail metadata unavailable for item ${file.idCloud} (HTTP ${metadataError.response?.status}); trying the Graph content fallback`,
        );
      } else {
        throw metadataError;
      }
    }
    if (!metadataFailed && !thumbnailUrl) {
      throw new Error(
        `OneDrive returned no large thumbnail URL for item ${file.idCloud}`,
      );
    }
    // The pre-authenticated CDN URL rejects requests carrying an Authorization header (HTTP 406)
    if (thumbnailUrl) {
      try {
        await requestStreamAndPipeToFile(
          thumbnailUrl,
          { Accept: "*/*" },
          filePath,
          signal,
        );
        return;
      } catch (cdnError) {
        if (signal?.aborted) {
          throw cdnError;
        }
        logger.warn(
          `Thumbnail CDN download failed for item ${file.idCloud}, falling back to the Graph API: ${cdnError}`,
        );
      }
    }
    await retryWithBackoff(
      async () =>
        requestStreamAndPipeToFile(
          `https://graph.microsoft.com/v1.0/me/drive/items/${file.idCloud}/thumbnails/0/large/content`,
          { Authorization: `Bearer ${await oneDriveAccount.getToken(context)}` },
          filePath,
          signal,
        ),
      `Graph thumbnail content download for item ${file.idCloud}`,
      THUMBNAIL_RETRYABLE_STATUS_CODES,
      signal,
    ).catch((error) => {
      if (isNotFoundError(error)) {
        throw new ItemNotFoundError(file.idCloud);
      }
      if (isThumbnailUnavailableError(error)) {
        throw new ThumbnailNotAvailableError(
          file.idCloud,
          error.response?.status,
        );
      }
      throw error;
    });
  } finally {
    span.end();
  }
}

export async function OneDriveFileOperationsMoveFile(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  file: File,
  folderpathDestination: string,
  signal?: AbortSignal,
): Promise<void> {
  const parentFolder = await OneDriveFileOperationsEnsureFolder(
    context,
    oneDriveAccount,
    folderpathDestination,
    signal,
  );
  await graphRequest({
    method: "PATCH",
    url: `https://graph.microsoft.com/v1.0/me/drive/items/${file.idCloud}`,
    data: {
      parentReference: {
        id: parentFolder.idCloud,
      },
      name: file.filename,
    },
    token: await oneDriveAccount.getToken(context),
    signal,
  });
}

export async function OneDriveFileOperationsRenameFile(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  file: File,
  filename: string,
  signal?: AbortSignal,
): Promise<void> {
  await graphRequest({
    method: "PATCH",
    url: `https://graph.microsoft.com/v1.0/me/drive/items/${file.idCloud}`,
    data: {
      name: filename,
    },
    token: await oneDriveAccount.getToken(context),
    signal,
  });
}

export async function OneDriveFileOperationsDeleteFile(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  file: File,
  signal?: AbortSignal,
): Promise<void> {
  await graphRequest({
    method: "DELETE",
    url: `https://graph.microsoft.com/v1.0/me/drive/items/${file.idCloud}`,
    token: await oneDriveAccount.getToken(context),
    signal,
  });
}

export async function OneDriveFileOperationsDeleteFolder(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folder: Folder,
  signal?: AbortSignal,
): Promise<void> {
  await graphRequest({
    method: "DELETE",
    url: `https://graph.microsoft.com/v1.0/me/drive/items/${folder.idCloud}`,
    token: await oneDriveAccount.getToken(context),
    signal,
  });
}

export async function OneDriveFileOperationsRenameFolder(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folder: Folder,
  newName: string,
  signal?: AbortSignal,
): Promise<void> {
  await graphRequest({
    method: "PATCH",
    url: `https://graph.microsoft.com/v1.0/me/drive/items/${folder.idCloud}`,
    data: {
      name: newName,
    },
    token: await oneDriveAccount.getToken(context),
    signal,
  });
}

export async function OneDriveFileOperationsCreateFolder(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  parentFolder: Folder,
  foldername: string,
  signal?: AbortSignal,
): Promise<Folder> {
  const span = OTelTracer().startSpan(
    "OneDriveFileOperationsCreateFolder",
    context,
  );
  const absoluteFolderPath =
    `${oneDriveAccount.getAccountDefinition().rootpath}/${
      parentFolder.folderpath
    }/${foldername}`.replace(/\/+/g, "/");
  logger.info(
    `Creating folder: ${foldername} in ${parentFolder.folderpath} / ${absoluteFolderPath}`,
  );
  const folderRaw = (
    await graphRequest({
      method: "POST",
      url: `https://graph.microsoft.com/v1.0/me/drive/items/${parentFolder.idCloud}/children`,
      data: { name: foldername, folder: {} },
      token: await oneDriveAccount.getToken(span),
      signal,
      maxAttempts: 1,
    })
  ).data;
  const folder = new Folder(
    oneDriveAccount.getAccountDefinition().id,
    `${parentFolder.folderpath}/${foldername}`.replace(/\/+/g, "/"),
  );
  folder.idCloud = folderRaw.id;
  span.end();
  return folder;
}

export async function OneDriveFileOperationsEnsureFolder(
  context: Span,
  oneDriveAccount: OneDriveAccount,
  folderpath: string,
  signal?: AbortSignal,
): Promise<Folder> {
  let subfolderPath = "";
  let parentFolder = await OneDriveInventoryGetFolderByPath(
    context,
    oneDriveAccount,
    subfolderPath,
    signal,
  );
  for (const subFolderName of folderpath.split("/")) {
    if (subFolderName) {
      subfolderPath += `/${subFolderName}`;
      subfolderPath = subfolderPath.replace(/\/\//g, "/");
      let subFolder = await OneDriveInventoryGetFolderByPath(
        context,
        oneDriveAccount,
        subfolderPath,
        signal,
      );
      if (!subFolder) {
        subFolder = await OneDriveFileOperationsCreateFolder(
          context,
          oneDriveAccount,
          parentFolder,
          subFolderName,
          signal,
        );
      }
      parentFolder = subFolder;
    }
  }
  return parentFolder;
}
