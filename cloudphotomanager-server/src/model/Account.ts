import { File } from "./File";
import { Span } from "@opentelemetry/sdk-trace";
import { AccountDefinition } from "./AccountDefinition";
import { Folder } from "./Folder";
import { AccountCapabilities } from "./AccountCapabilities";

export interface Account {
  validate(context: Span): Promise<boolean>;
  listFilesInFolder(
    context: Span,
    folder: Folder,
    signal?: AbortSignal,
  ): Promise<File[]>;
  listFoldersInFolder(
    context: Span,
    folder: Folder,
    signal?: AbortSignal,
  ): Promise<Folder[]>;
  downloadFile(
    context: Span,
    file: File,
    destinationFolderpath: string,
    destinationFilename: string,
    signal?: AbortSignal,
  ): Promise<void>;
  downloadPreview(
    context: Span,
    file: File,
    folder: string,
    filename: string,
  ): Promise<void>;
  downloadThumbnail(
    context: Span,
    file: File,
    folder: string,
    filename: string,
    signal?: AbortSignal,
  ): Promise<void>;
  getAccountDefinition(): AccountDefinition;
  updateFileMetadata(
    context: Span,
    file: File,
    signal?: AbortSignal,
  ): Promise<void>;
  moveFile(
    context: Span,
    file: File,
    folderpathDestination: string,
    signal?: AbortSignal,
  ): Promise<void>;
  deleteFile(context: Span, file: File, signal?: AbortSignal): Promise<void>;
  getFolder(context: Span, folder: Folder, signal?: AbortSignal): Promise<Folder>;
  getFolderByPath(
    context: Span,
    folderpath: string,
    signal?: AbortSignal,
  ): Promise<Folder>;
  getCapabilities(): AccountCapabilities;
  deleteFolder(
    context: Span,
    folder: Folder,
    signal?: AbortSignal,
  ): Promise<void>;
  renameFolder(
    context: Span,
    folder: Folder,
    newName: string,
    signal?: AbortSignal,
  ): Promise<void>;
  renameFile(
    context: Span,
    file: File,
    filename: string,
    signal?: AbortSignal,
  ): Promise<void>;
}
