import { Span } from "@opentelemetry/sdk-trace";
import { File } from "../../model/File";
import { Folder } from "../../model/Folder";
import { OneDriveAccount } from "./OneDriveAccount";
import { FileMediaType } from "../../model/FileMediaType";
import { graphErrorStatus, graphGetJson } from "./OneDriveGraph";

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
