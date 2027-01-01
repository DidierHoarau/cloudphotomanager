import { Span } from "@opentelemetry/sdk-trace";
import axios from "axios";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { PassThrough } from "stream";
import { File } from "../../model/File";
import { Folder } from "../../model/Folder";
import {
  ItemNotFoundError,
  OneDriveFileOperationsCreateFolder,
  OneDriveFileOperationsDeleteFile,
  OneDriveFileOperationsDeleteFolder,
  OneDriveFileOperationsDownloadFile,
  OneDriveFileOperationsDownloadThumbnail,
  OneDriveFileOperationsEnsureFolder,
  OneDriveFileOperationsMoveFile,
  OneDriveFileOperationsRenameFile,
  OneDriveFileOperationsRenameFolder,
  ThumbnailNotAvailableError,
} from "./OneDriveFileOperations";
import { OneDriveInventoryGetFolderByPath } from "./OneDriveInventory";

jest.mock("./OneDriveInventory", () => ({
  OneDriveInventoryGetFolderByPath: jest.fn(),
}));

jest.mock("axios", () => {
  const actual = jest.requireActual("axios");
  const axiosMock: any = jest.fn();
  axiosMock.isAxiosError = actual.isAxiosError;
  axiosMock.get = jest.fn();
  axiosMock.post = jest.fn();
  axiosMock.patch = jest.fn();
  axiosMock.delete = jest.fn();
  return { __esModule: true, default: axiosMock };
});

jest.mock("../../OTelContext", () => ({
  OTelLogger: () => ({
    createModuleLogger: () => ({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
  OTelTracer: () => ({
    startSpan: () => mockSpan,
  }),
}));

const mockSpan = { end: jest.fn() } as unknown as Span;

const mockedAxios = axios as unknown as jest.Mock;
const mockedAxiosGet = axios.get as unknown as jest.Mock;

const THUMBNAIL_CDN_URL = "https://onedrivecdn.example/thumbnails/large.jpg";
const GRAPH_FALLBACK_THUMBNAIL_URL =
  "https://graph.microsoft.com/v1.0/me/drive/items/item-123/thumbnails/0/large/content";

function axiosErrorWithStatus(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true,
    response: { status },
  });
}

function streamResponse(contentLength?: string): {
  data: PassThrough;
  headers: Record<string, string>;
} {
  const data = new PassThrough();
  const headers: Record<string, string> = {};
  if (contentLength !== undefined) {
    headers["content-length"] = contentLength;
  }
  return { data, headers };
}

function mockOneDriveAccount(): { getToken: jest.Mock } {
  return {
    getToken: jest.fn().mockResolvedValue("test-token"),
  };
}

describe("OneDriveFileOperations", () => {
  let tempDir: string;
  let file: File;
  let oneDriveAccount: { getToken: jest.Mock };

  beforeEach(() => {
    jest.resetAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedrive-fileops-"));
    file = new File("account-1", "folder-1", "photo.jpg");
    file.idCloud = "item-123";
    oneDriveAccount = mockOneDriveAccount();
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe("OneDriveFileOperationsDownloadThumbnail", () => {
    const metadataFor = (url: string = THUMBNAIL_CDN_URL) => ({
      data: { value: [{ large: { url } }] },
    });

    it("downloads the large thumbnail from the CDN without an Authorization header", async () => {
      const cdnResponse = streamResponse();
      cdnResponse.data.end("thumbnail-bytes");
      mockedAxiosGet.mockResolvedValueOnce(metadataFor());
      mockedAxios.mockResolvedValueOnce(cdnResponse);

      await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      );

      expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
      expect(mockedAxios.mock.calls[0][0].url).toBe(THUMBNAIL_CDN_URL);
      expect(mockedAxios).toHaveBeenCalledTimes(1);
      const metadataConfig = mockedAxiosGet.mock.calls[0][1];
      expect(mockedAxiosGet.mock.calls[0][0]).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/item-123/thumbnails",
      );
      expect(metadataConfig.headers.Authorization).toBe("Bearer test-token");
      expect(metadataConfig.timeout).toBe(30000);
      const cdnConfig = mockedAxios.mock.calls[0][0];
      expect(cdnConfig.url).toBe(THUMBNAIL_CDN_URL);
      expect(cdnConfig.headers?.Authorization).toBeUndefined();
      expect(cdnConfig.headers.Accept).toBe("*/*");
      expect(
        fs.readFileSync(path.join(tempDir, "thumb.jpg"), "utf-8"),
      ).toBe("thumbnail-bytes");
    });

    it("throws a clear error when OneDrive returns no thumbnail", async () => {
      mockedAxiosGet.mockResolvedValueOnce({ data: { value: [] } });

      await expect(
        OneDriveFileOperationsDownloadThumbnail(
          mockSpan,
          oneDriveAccount as never,
          file,
          tempDir,
          "thumb.jpg",
        ),
      ).rejects.toThrow(/no large thumbnail/i);
      expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
      expect(mockedAxios).not.toHaveBeenCalled();
    });

    it("maps a 404 on the thumbnail metadata endpoint to ItemNotFoundError", async () => {
      mockedAxiosGet.mockRejectedValueOnce(axiosErrorWithStatus(404));

      const error = await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      ).catch((caught) => caught);

      expect(error).toBeInstanceOf(ItemNotFoundError);
      expect(error.name).toBe("ItemNotFoundError");
      expect(error.message).toContain("item-123");
      expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
      expect(mockedAxios).not.toHaveBeenCalled();
    });

    it("maps a 404 on the Graph fallback thumbnail download to ItemNotFoundError", async () => {
      mockedAxiosGet.mockResolvedValueOnce(metadataFor());
      mockedAxios
        .mockRejectedValueOnce(axiosErrorWithStatus(406))
        .mockRejectedValueOnce(axiosErrorWithStatus(404));

      const error = await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      ).catch((caught) => caught);

      expect(error).toBeInstanceOf(ItemNotFoundError);
      expect(error.name).toBe("ItemNotFoundError");
      expect(error.message).toContain("item-123");
      expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
      expect(mockedAxios).toHaveBeenCalledTimes(2);
    });

    it("falls back to the Graph API thumbnail content endpoint when the CDN download fails", async () => {
      const fallbackResponse = streamResponse();
      fallbackResponse.data.end("fallback-bytes");
      mockedAxiosGet.mockResolvedValueOnce(metadataFor());
      mockedAxios
        .mockRejectedValueOnce(axiosErrorWithStatus(406))
        .mockResolvedValueOnce(fallbackResponse);

      await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      );

      expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
      expect(mockedAxios).toHaveBeenCalledTimes(2);
      const fallbackConfig = mockedAxios.mock.calls[1][0];
      expect(fallbackConfig.url).toBe(GRAPH_FALLBACK_THUMBNAIL_URL);
      expect(fallbackConfig.headers.Authorization).toBe("Bearer test-token");
      expect(
        fs.readFileSync(path.join(tempDir, "thumb.jpg"), "utf-8"),
      ).toBe("fallback-bytes");
    });

    it("retries a transient 406 on the thumbnail metadata request", async () => {
      const cdnResponse = streamResponse();
      cdnResponse.data.end("thumbnail-bytes");
      mockedAxiosGet
        .mockRejectedValueOnce(axiosErrorWithStatus(406))
        .mockResolvedValueOnce(metadataFor());
      mockedAxios.mockResolvedValueOnce(cdnResponse);

      await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      );

      expect(mockedAxiosGet).toHaveBeenCalledTimes(2);
      expect(mockedAxios).toHaveBeenCalledTimes(1);
      expect(
        fs.readFileSync(path.join(tempDir, "thumb.jpg"), "utf-8"),
      ).toBe("thumbnail-bytes");
    }, 10000);

    it("falls back to the Graph content endpoint when the metadata request keeps returning 406", async () => {
      const fallbackResponse = streamResponse();
      fallbackResponse.data.end("fallback-bytes");
      mockedAxiosGet
        .mockRejectedValueOnce(axiosErrorWithStatus(406))
        .mockRejectedValueOnce(axiosErrorWithStatus(406))
        .mockRejectedValueOnce(axiosErrorWithStatus(406));
      mockedAxios.mockResolvedValueOnce(fallbackResponse);

      await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      );

      expect(mockedAxiosGet).toHaveBeenCalledTimes(3);
      expect(mockedAxios).toHaveBeenCalledTimes(1);
      const fallbackConfig = mockedAxios.mock.calls[0][0];
      expect(fallbackConfig.url).toBe(GRAPH_FALLBACK_THUMBNAIL_URL);
      expect(fallbackConfig.headers.Authorization).toBe("Bearer test-token");
      expect(
        fs.readFileSync(path.join(tempDir, "thumb.jpg"), "utf-8"),
      ).toBe("fallback-bytes");
    }, 15000);

    it("throws ThumbnailNotAvailableError when metadata and the Graph fallback keep returning 406", async () => {
      for (let i = 0; i < 3; i++) {
        mockedAxiosGet.mockRejectedValueOnce(axiosErrorWithStatus(406));
      }
      for (let i = 0; i < 3; i++) {
        mockedAxios.mockRejectedValueOnce(axiosErrorWithStatus(406));
      }

      const error = await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      ).catch((caught) => caught);

      expect(error).toBeInstanceOf(ThumbnailNotAvailableError);
      expect(error.name).toBe("ThumbnailNotAvailableError");
      expect(error.message).toContain("item-123");
      expect(error.message).toContain("406");
      expect(mockedAxiosGet).toHaveBeenCalledTimes(3);
      expect(mockedAxios).toHaveBeenCalledTimes(3);
    }, 20000);

    it("throws ThumbnailNotAvailableError when the Graph fallback keeps returning 416", async () => {
      mockedAxiosGet.mockResolvedValueOnce(metadataFor());
      mockedAxios
        .mockRejectedValueOnce(axiosErrorWithStatus(500))
        .mockRejectedValueOnce(axiosErrorWithStatus(416))
        .mockRejectedValueOnce(axiosErrorWithStatus(416))
        .mockRejectedValueOnce(axiosErrorWithStatus(416));

      const error = await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
      ).catch((caught) => caught);

      expect(error).toBeInstanceOf(ThumbnailNotAvailableError);
      expect(error.name).toBe("ThumbnailNotAvailableError");
      expect(error.message).toContain("item-123");
      expect(error.message).toContain("416");
      expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
      expect(mockedAxios).toHaveBeenCalledTimes(4);
    }, 20000);

    it("does not fall back to the Graph endpoint when the CDN attempt is aborted", async () => {
      const controller = new AbortController();
      mockedAxiosGet.mockResolvedValueOnce(metadataFor());
      const abortError = Object.assign(new Error("canceled"), {
        code: "ERR_CANCELED",
      });
      mockedAxios.mockImplementationOnce(async (config: any) => {
        controller.abort();
        throw abortError;
      });

      const error = await OneDriveFileOperationsDownloadThumbnail(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "thumb.jpg",
        controller.signal,
      ).catch((caught) => caught);

      expect(error).toBe(abortError);
      expect(mockedAxios).toHaveBeenCalledTimes(1);
    });
  });

  describe("OneDriveFileOperationsDownloadFile", () => {
    it("downloads the file to the target path and verifies the content length", async () => {
      const response = streamResponse("11");
      response.data.end("photo-bytes");
      mockedAxios.mockResolvedValueOnce(response);

      await OneDriveFileOperationsDownloadFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "photo.jpg",
      );

      expect(mockedAxios).toHaveBeenCalledTimes(1);
      const config = mockedAxios.mock.calls[0][0];
      expect(config.url).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/item-123/content",
      );
      expect(config.headers.Authorization).toBe("Bearer test-token");
      expect(
        fs.readFileSync(path.join(tempDir, "photo.jpg"), "utf-8"),
      ).toBe("photo-bytes");
    });

    it("rejects and deletes the partial file when the source stream errors", async () => {
      const response = streamResponse();
      mockedAxios.mockResolvedValueOnce(response);
      response.data.write("partial-data");

      const download = OneDriveFileOperationsDownloadFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "photo.jpg",
      );
      await new Promise((resolve) => setImmediate(resolve));
      response.data.destroy(new Error("stream failure"));

      await expect(download).rejects.toThrow("stream failure");
      expect(fs.existsSync(path.join(tempDir, "photo.jpg"))).toBe(false);
    });

    it("rejects and deletes the partial file when the download is truncated", async () => {
      const response = streamResponse("100");
      response.data.end("short");
      mockedAxios.mockResolvedValueOnce(response);

      await expect(
        OneDriveFileOperationsDownloadFile(
          mockSpan,
          oneDriveAccount as never,
          file,
          tempDir,
          "photo.jpg",
        ),
      ).rejects.toThrow(/Truncated download/);
      expect(fs.existsSync(path.join(tempDir, "photo.jpg"))).toBe(false);
    });

    it("retries a transient 503 and succeeds", async () => {
      const response = streamResponse();
      response.data.end("photo-bytes");
      mockedAxios
        .mockRejectedValueOnce(axiosErrorWithStatus(503))
        .mockResolvedValueOnce(response);

      await OneDriveFileOperationsDownloadFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "photo.jpg",
      );

      expect(mockedAxios).toHaveBeenCalledTimes(2);
      expect(
        fs.readFileSync(path.join(tempDir, "photo.jpg"), "utf-8"),
      ).toBe("photo-bytes");
    }, 10000);

    it("does not retry a non-retryable error", async () => {
      mockedAxios.mockRejectedValueOnce(axiosErrorWithStatus(401));

      await expect(
        OneDriveFileOperationsDownloadFile(
          mockSpan,
          oneDriveAccount as never,
          file,
          tempDir,
          "photo.jpg",
        ),
      ).rejects.toThrow("HTTP 401");
      expect(mockedAxios).toHaveBeenCalledTimes(1);
    });

    it("maps a 404 to ItemNotFoundError without retrying", async () => {
      mockedAxios.mockRejectedValueOnce(axiosErrorWithStatus(404));

      const error = await OneDriveFileOperationsDownloadFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "photo.jpg",
      ).catch((caught) => caught);

      expect(error).toBeInstanceOf(ItemNotFoundError);
      expect(error.name).toBe("ItemNotFoundError");
      expect(error.message).toContain("item-123");
      expect(mockedAxios).toHaveBeenCalledTimes(1);
    });
    it("forwards the abort signal and rejects immediately when already aborted", async () => {
      const controller = new AbortController();
      controller.abort();

      await expect(
        OneDriveFileOperationsDownloadFile(
          mockSpan,
          oneDriveAccount as never,
          file,
          tempDir,
          "photo.jpg",
          controller.signal,
        ),
      ).rejects.toThrow();
      expect(mockedAxios).not.toHaveBeenCalled();
    });

    it("forwards the abort signal to the stream request", async () => {
      const controller = new AbortController();
      const response = streamResponse();
      response.data.end("photo-bytes");
      mockedAxios.mockResolvedValueOnce(response);

      await OneDriveFileOperationsDownloadFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        tempDir,
        "photo.jpg",
        controller.signal,
      );

      expect(mockedAxios.mock.calls[0][0].signal).toBeDefined();
      expect(mockedAxios.mock.calls[0][0].signal.aborted).toBe(false);
    });
  });

  describe("move, rename and folder operations", () => {
    const getFolderByPathMock =
      OneDriveInventoryGetFolderByPath as unknown as jest.Mock;
    const patchMock = (axios as any).patch as jest.Mock;
    const deleteMock = (axios as any).delete as jest.Mock;
    const postMock = (axios as any).post as jest.Mock;

    it("moves a file by patching its parent and name", async () => {
      const destination = new Folder("account-1", "/b");
      destination.idCloud = "folder-b";
      getFolderByPathMock.mockResolvedValue(destination);
      patchMock.mockResolvedValueOnce({ data: {} });

      await OneDriveFileOperationsMoveFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        "/b",
      );

      expect(getFolderByPathMock).toHaveBeenCalled();
      expect(patchMock).toHaveBeenCalledTimes(1);
      const [url, body, config] = patchMock.mock.calls[0];
      expect(url).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/item-123",
      );
      expect(body).toEqual({
        parentReference: { id: "folder-b" },
        name: "photo.jpg",
      });
      expect(config.headers.Authorization).toBe("Bearer test-token");
      expect(config.timeout).toBe(30000);
      expect(config.signal).toBeUndefined();
    });

    it("renames a file in place", async () => {
      patchMock.mockResolvedValueOnce({ data: {} });

      await OneDriveFileOperationsRenameFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        "renamed.jpg",
      );

      expect(patchMock).toHaveBeenCalledTimes(1);
      const [url, body, config] = patchMock.mock.calls[0];
      expect(url).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/item-123",
      );
      expect(body).toEqual({ name: "renamed.jpg" });
      expect(config.timeout).toBe(30000);
    });

    it("deletes a file with timeout and a forwarded signal", async () => {
      const controller = new AbortController();
      deleteMock.mockResolvedValueOnce({ data: {} });

      await OneDriveFileOperationsDeleteFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        controller.signal,
      );

      expect(deleteMock).toHaveBeenCalledTimes(1);
      expect(deleteMock.mock.calls[0][0]).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/item-123",
      );
      expect(deleteMock.mock.calls[0][1]).toMatchObject({
        headers: { Authorization: "Bearer test-token" },
        timeout: 30000,
        signal: controller.signal,
      });
    });

    it("deletes a folder", async () => {
      const folder = new Folder("account-1", "/b");
      folder.idCloud = "folder-b";
      deleteMock.mockResolvedValueOnce({ data: {} });

      await OneDriveFileOperationsDeleteFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
      );

      expect(deleteMock).toHaveBeenCalledTimes(1);
      expect(deleteMock.mock.calls[0][0]).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/folder-b",
      );
      expect(deleteMock.mock.calls[0][1]).toMatchObject({
        headers: { Authorization: "Bearer test-token" },
        timeout: 30000,
      });
    });

    it("renames a folder", async () => {
      const folder = new Folder("account-1", "/b");
      folder.idCloud = "folder-b";
      patchMock.mockResolvedValueOnce({ data: {} });

      await OneDriveFileOperationsRenameFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
        "renamed",
      );

      expect(patchMock).toHaveBeenCalledTimes(1);
      const [url, body] = patchMock.mock.calls[0];
      expect(url).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/folder-b",
      );
      expect(body).toEqual({ name: "renamed" });
    });

    it("retries a transient 503 on a mutation and succeeds", async () => {
      jest.useFakeTimers();
      try {
        patchMock
          .mockRejectedValueOnce(axiosErrorWithStatus(503))
          .mockResolvedValueOnce({ data: {} });

        const promise = OneDriveFileOperationsRenameFile(
          mockSpan,
          oneDriveAccount as never,
          file,
          "renamed.jpg",
        );
        await jest.advanceTimersByTimeAsync(500);
        await promise;

        expect(patchMock).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it("does not retry a non-retryable 404 on a mutation", async () => {
      patchMock.mockRejectedValueOnce(axiosErrorWithStatus(404));

      await expect(
        OneDriveFileOperationsRenameFile(
          mockSpan,
          oneDriveAccount as never,
          file,
          "renamed.jpg",
        ),
      ).rejects.toThrow("HTTP 404");
      expect(patchMock).toHaveBeenCalledTimes(1);
    });

    it("rejects immediately when the caller signal is already aborted", async () => {
      const controller = new AbortController();
      controller.abort();

      await expect(
        OneDriveFileOperationsRenameFile(
          mockSpan,
          oneDriveAccount as never,
          file,
          "renamed.jpg",
          controller.signal,
        ),
      ).rejects.toThrow();
      expect(patchMock).not.toHaveBeenCalled();
    });

    it("stops retrying when aborted during backoff", async () => {
      const controller = new AbortController();
      patchMock.mockRejectedValueOnce(axiosErrorWithStatus(429));

      const promise = OneDriveFileOperationsRenameFile(
        mockSpan,
        oneDriveAccount as never,
        file,
        "renamed.jpg",
        controller.signal,
      );
      await new Promise((resolve) => setImmediate(resolve));
      controller.abort();

      await expect(promise).rejects.toThrow();
      expect(patchMock).toHaveBeenCalledTimes(1);
    });

    it("creates a folder with timeout/signal and does not retry", async () => {
      const controller = new AbortController();
      const accountWithRoot = {
        getToken: jest.fn().mockResolvedValue("test-token"),
        getAccountDefinition: jest.fn().mockReturnValue({
          id: "account-1",
          rootpath: "/root",
        }),
      };
      const parent = new Folder("account-1", "/");
      parent.idCloud = "root-id";
      postMock.mockRejectedValueOnce(axiosErrorWithStatus(503));

      await expect(
        OneDriveFileOperationsCreateFolder(
          mockSpan,
          accountWithRoot as never,
          parent,
          "new-folder",
          controller.signal,
        ),
      ).rejects.toThrow("HTTP 503");
      expect(postMock).toHaveBeenCalledTimes(1);
      const [url, body, config] = postMock.mock.calls[0];
      expect(url).toBe(
        "https://graph.microsoft.com/v1.0/me/drive/items/root-id/children",
      );
      expect(body).toEqual({ name: "new-folder", folder: {} });
      expect(config.timeout).toBe(30000);
      expect(config.signal).toBe(controller.signal);
    });

    it("forwards the signal through EnsureFolder lookups and creation", async () => {
      const controller = new AbortController();
      const accountWithRoot = {
        getToken: jest.fn().mockResolvedValue("test-token"),
        getAccountDefinition: jest.fn().mockReturnValue({
          id: "account-1",
          rootpath: "/root",
        }),
      };
      const rootFolder = new Folder("account-1", "/");
      rootFolder.idCloud = "root-id";
      const created = new Folder("account-1", "/sub");
      created.idCloud = "sub-id";
      getFolderByPathMock
        .mockResolvedValueOnce(rootFolder)
        .mockResolvedValueOnce(null);
      postMock.mockResolvedValueOnce({ data: { id: "sub-id" } });

      const result = await OneDriveFileOperationsEnsureFolder(
        mockSpan,
        accountWithRoot as never,
        "/sub",
        controller.signal,
      );

      expect(result.idCloud).toBe("sub-id");
      expect(getFolderByPathMock.mock.calls[0][3]).toBe(controller.signal);
      expect(getFolderByPathMock.mock.calls[1][3]).toBe(controller.signal);
      expect(postMock.mock.calls[0][2].signal).toBe(controller.signal);
    });
  });
});
