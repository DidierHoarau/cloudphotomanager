import { Folder } from "../model/Folder";
import { ShareLink } from "../model/ShareLink";
import {
  FolderPathIsInSubtree,
  ShareScopeFilterFoldersInSubtree,
} from "./ShareScope";

function folder(accountId: string, folderpath: string): Folder {
  return new Folder(accountId, folderpath);
}

function folderShare(accountId: string, folderId: string): ShareLink {
  return {
    id: "share-1",
    accountId,
    scope: "folder",
    folderId,
    token: "token",
  } as unknown as ShareLink;
}

describe("ShareScopeFilterFoldersInSubtree", () => {
  const accountA = "account-a";
  const accountB = "account-b";
  const root = folder(accountA, "/");
  const shared = folder(accountA, "/2026");
  const nested = folder(accountA, "/2026/trip");
  const deep = folder(accountA, "/2026/trip/day1");
  const siblingPrefix = folder(accountA, "/2026x");
  const older = folder(accountA, "/2025");
  const otherAccount = folder(accountB, "/2026/trip");

  it("matches root shares against every folder of the account only", () => {
    const result = ShareScopeFilterFoldersInSubtree(
      folderShare(accountA, root.id),
      root,
      [root, shared, nested, siblingPrefix, older, otherAccount],
    );
    expect(result.map((f) => f.folderpath)).toEqual([
      "/",
      "/2026",
      "/2026/trip",
      "/2026x",
      "/2025",
    ]);
  });

  it("keeps the shared folder and its nested descendants", () => {
    const result = ShareScopeFilterFoldersInSubtree(
      folderShare(accountA, shared.id),
      shared,
      [root, shared, nested, deep, siblingPrefix, older],
    );
    expect(result.map((f) => f.folderpath)).toEqual([
      "/2026",
      "/2026/trip",
      "/2026/trip/day1",
    ]);
  });

  it("does not treat a sibling with a shared prefix as a descendant", () => {
    expect(FolderPathIsInSubtree("/2026x", "/2026")).toBe(false);
    const result = ShareScopeFilterFoldersInSubtree(
      folderShare(accountA, shared.id),
      shared,
      [siblingPrefix],
    );
    expect(result).toEqual([]);
  });

  it("excludes folders from another account even with the same path", () => {
    const result = ShareScopeFilterFoldersInSubtree(
      folderShare(accountA, shared.id),
      shared,
      [nested, otherAccount],
    );
    expect(result.map((f) => f.folderpath)).toEqual(["/2026/trip"]);
  });

  it("returns nothing for a non-folder share or a mismatched root folder", () => {
    const shareFolder = folderShare(accountA, shared.id);
    expect(
      ShareScopeFilterFoldersInSubtree(
        { ...shareFolder, scope: "album" } as unknown as ShareLink,
        shared,
        [shared, nested],
      ),
    ).toEqual([]);
    expect(
      ShareScopeFilterFoldersInSubtree(
        shareFolder,
        folder(accountB, "/2026"),
        [shared, nested],
      ),
    ).toEqual([]);
    expect(
      ShareScopeFilterFoldersInSubtree(shareFolder, undefined as any, [
        shared,
      ]),
    ).toEqual([]);
  });
});
