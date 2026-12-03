import { Span } from "@opentelemetry/sdk-trace";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import * as path from "path";
import { Folder } from "../../model/Folder";
import { AwsS3Account } from "./AwsS3Account";
import { File } from "../../model/File";

const dateEmptyFolder = new Date("1900-01-01 00:00:00");

export async function AwsS3AccountInventoryGetFolder(
  context: Span,
  awsS3Account: AwsS3Account,
  s3: S3Client,
  folder: Folder
): Promise<Folder> {
  return AwsS3AccountInventoryGetFolderByPath(context, awsS3Account, s3, folder.idCloud);
}

export async function AwsS3AccountInventoryGetFolderByPath(
  context: Span,
  awsS3Account: AwsS3Account,
  s3: S3Client,
  folderpath: string
): Promise<Folder> {
  let isTruncated = true;
  let continuationToken;
  const folder = AwsS3AccountInventoryFolderFromPath(awsS3Account, folderpath);
  while (isTruncated) {
    const params = {
      Bucket: awsS3Account.getAccountDefinition().infoPrivate.bucket,
      Prefix: toAwsFolderPath(folder.idCloud),
      ContinuationToken: continuationToken,
      Delimiter: "/",
    };

    const response = await s3.send(new ListObjectsV2Command(params));
    (response.Contents || []).forEach((item) => {
      if (!folder.dateUpdated || folder.dateUpdated < new Date(item.LastModified))
        folder.dateUpdated = new Date(item.LastModified);
    });
    isTruncated = response.IsTruncated;
    continuationToken = response.NextContinuationToken;
  }
  return folder;
}

export async function AwsS3AccountInventoryListFoldersInFolder(
  context: Span,
  awsS3Account: AwsS3Account,
  s3: S3Client,
  folder: Folder
): Promise<Folder[]> {
  const folders: Folder[] = [];
  let isTruncated = true;
  let continuationToken;
  while (isTruncated) {
    const params = {
      Bucket: awsS3Account.getAccountDefinition().infoPrivate.bucket,
      Prefix: toAwsFolderPath(folder.idCloud),
      ContinuationToken: continuationToken,
      Delimiter: "/",
    };

    const response = await s3.send(new ListObjectsV2Command(params));
    // Build each subfolder from the CommonPrefix the parent listing already
    // returned: a per-prefix listing would re-list every child subtree.
    for (const rawChildFolder of response.CommonPrefixes || []) {
      folders.push(
        AwsS3AccountInventoryFolderFromPath(awsS3Account, rawChildFolder.Prefix)
      );
    }
    isTruncated = response.IsTruncated;
    continuationToken = response.NextContinuationToken;
  }
  return folders;
}

export async function AwsS3AccountInventoryListFilesInFolder(
  context: Span,
  awsS3Account: AwsS3Account,
  s3: S3Client,
  folder: Folder
): Promise<File[]> {
  const files: File[] = [];
  let isTruncated = true;
  let continuationToken;
  while (isTruncated) {
    const params = {
      Bucket: awsS3Account.getAccountDefinition().infoPrivate.bucket,
      Prefix: toAwsFolderPath(folder.idCloud),
      ContinuationToken: continuationToken,
      Delimiter: "/",
    };

    const response = await s3.send(new ListObjectsV2Command(params));
    (response.Contents || []).forEach((item) => {
      if (item.Key !== folder.folderpath && !item.Key.endsWith("/")) {
        const file = new File(awsS3Account.getAccountDefinition().id, folder.id, path.basename(item.Key));
        file.dateSync = new Date();
        file.dateUpdated = new Date(item.LastModified);
        file.idCloud = item.Key;
        files.push(file);
      }
    });

    isTruncated = response.IsTruncated;
    continuationToken = response.NextContinuationToken;
  }
  return files;
}

// Private Function

// Shared derivation for a folder created from a key path or a listing
// CommonPrefix: application path, S3 idCloud (account root + path) and the
// informational timestamps. Mirrors what GetFolderByPath returned before the
// per-prefix listing was removed.
function AwsS3AccountInventoryFolderFromPath(
  awsS3Account: AwsS3Account,
  folderpathIn: string
): Folder {
  const folderpath = folderpathIn.replace(/\/$/, "");
  const folder = new Folder(awsS3Account.getAccountDefinition().id, folderpath);
  folder.idCloud = path.join(awsS3Account.getAccountDefinition().rootpath, folderpath).replace(/^\/+/, "");
  folder.folderpath = toApplicationPath(awsS3Account.getAccountDefinition().rootpath, folderpath);
  folder.dateSync = new Date();
  folder.dateUpdated = dateEmptyFolder;
  return folder;
}

function toAwsFolderPath(pathInput: string): string {
  if (pathInput === "/" || pathInput === "") {
    return "";
  }
  pathInput = pathInput.startsWith("/") ? pathInput.slice(1) : pathInput;
  return pathInput.endsWith("/") ? pathInput : pathInput + "/";
}

function toApplicationPath(accountRoot: string, pathInput: string): string {
  if (pathInput === "/" || pathInput === "") {
    return "/";
  }
  pathInput = pathInput.startsWith("/") ? pathInput : "/" + pathInput;
  return pathInput;
}
