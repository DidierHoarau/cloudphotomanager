import { describe, expect, it } from "vitest";
import { MediaUrls } from "../services/MediaUrls";

describe("MediaUrls", () => {
  it("prefers the signed media URLs returned by the API", () => {
    const file = {
      id: "file-1",
      thumbnailUrl: "/api/media/a/f/thumbnail.webp?exp=1&sig=s",
      previewUrl: "/api/media/a/f/preview.webp?exp=1&sig=s",
      videoPreviewUrl: "/api/media/a/f/preview.mp4?exp=1&sig=s",
    };
    expect(MediaUrls.thumbnail(file)).toBe(file.thumbnailUrl);
    expect(MediaUrls.imagePreview(file)).toBe(file.previewUrl);
    expect(MediaUrls.videoPreview(file)).toBe(file.videoPreviewUrl);
  });

  it("falls back to the authenticated legacy endpoints for thumbnails and previews", () => {
    const file = { id: "a/b" };
    expect(MediaUrls.thumbnail(file)).toBe(
      "/api/files/a%2Fb/thumbnail",
    );
    expect(MediaUrls.imagePreview(file)).toBe("/api/files/a%2Fb/preview");
    // No legacy endpoint serves video previews: never point at an unrelated URL.
    expect(MediaUrls.videoPreview(file)).toBe("");
  });

  it("returns empty strings for missing files", () => {
    expect(MediaUrls.thumbnail(null)).toBe("");
    expect(MediaUrls.imagePreview(undefined)).toBe("");
    expect(MediaUrls.videoPreview(null)).toBe("");
  });

  it("withoutSignedUrls strips expiring URLs without mutating the input", () => {
    const file = {
      id: "file-1",
      filename: "photo.jpg",
      thumbnailUrl: "/api/media/a/f/thumbnail.webp?exp=1&sig=s",
      previewUrl: "/api/media/a/f/preview.webp?exp=1&sig=s",
      videoPreviewUrl: "/api/media/a/f/preview.mp4?exp=1&sig=s",
    };

    const stripped = MediaUrls.withoutSignedUrls(file);

    expect(stripped).toEqual({ id: "file-1", filename: "photo.jpg" });
    expect(stripped).not.toBe(file);
    // The original object is left untouched for the live in-memory list.
    expect(file.thumbnailUrl).toBe("/api/media/a/f/thumbnail.webp?exp=1&sig=s");
  });

  it("withoutSignedUrlsInFiles strips every file's expiring URLs", () => {
    const files = [
      { id: "1", thumbnailUrl: "/t?exp=1" },
      { id: "2", previewUrl: "/p?exp=1" },
    ];

    expect(MediaUrls.withoutSignedUrlsInFiles(files)).toEqual([
      { id: "1" },
      { id: "2" },
    ]);
    // Inputs are not mutated.
    expect(files[0].thumbnailUrl).toBe("/t?exp=1");
  });

  it("withoutSignedUrlsInAlbum strips the cover's expiring URLs", () => {
    const album = {
      id: "album-1",
      name: "Trip",
      cover: { id: "c1", thumbnailUrl: "/t?exp=1", previewUrl: "/p?exp=1" },
    };

    const stripped = MediaUrls.withoutSignedUrlsInAlbum(album);

    expect(stripped.cover).toEqual({ id: "c1" });
    expect(stripped.name).toBe("Trip");
    expect(album.cover.thumbnailUrl).toBe("/t?exp=1");
  });
});
