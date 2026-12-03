import Config from "./Config";

// Media assets are served through short-lived signed URLs minted by the API
// (file.thumbnailUrl / file.previewUrl / file.videoPreviewUrl). Files without
// URLs (e.g. sync-failure panels) fall back to the authenticated legacy
// endpoints.
export class MediaUrls {
  //
  public static thumbnail(file: any): string {
    if (!file) return "";
    if (file.thumbnailUrl) return file.thumbnailUrl;
    return `${Config.sync.SERVER_URL}/files/${encodeURIComponent(file.id)}/thumbnail`;
  }

  public static imagePreview(file: any): string {
    if (!file) return "";
    if (file.previewUrl) return file.previewUrl;
    return `${Config.sync.SERVER_URL}/files/${encodeURIComponent(file.id)}/preview`;
  }

  public static videoPreview(file: any): string {
    if (!file) return "";
    return file.videoPreviewUrl || "";
  }

  /**
   * Returns a shallow copy of the file with the signed media URLs removed.
   * Those URLs expire (~1 h); persisting them in IndexedDB would serve stale
   * links on the next visit, so only URL-free metadata is cached. The caller's
   * object is never mutated — the live UI keeps its fresh URLs.
   */
  public static withoutSignedUrls(file: any): any {
    if (!file) return file;
    const copy = { ...file };
    delete copy.thumbnailUrl;
    delete copy.previewUrl;
    delete copy.videoPreviewUrl;
    return copy;
  }

  public static withoutSignedUrlsInFiles(files: any[]): any[] {
    if (!Array.isArray(files)) return files;
    return files.map((file) => MediaUrls.withoutSignedUrls(file));
  }

  public static withoutSignedUrlsInAlbum(album: any): any {
    if (!album) return album;
    return { ...album, cover: MediaUrls.withoutSignedUrls(album.cover) };
  }
}
