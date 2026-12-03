import { Span } from "@opentelemetry/sdk-trace";
import axios from "axios";
import { Folder } from "../../model/Folder";
import { OneDriveInventoryListFilesInFolder } from "./OneDriveInventory";

jest.mock("axios", () => {
  const actual = jest.requireActual("axios");
  const axiosMock = Object.assign(jest.fn(), {
    isAxiosError: actual.isAxiosError,
    get: jest.fn(),
  });
  return { __esModule: true, default: axiosMock };
});

const mockSpan = { end: jest.fn() } as unknown as Span;

const mockedAxiosGet = axios.get as unknown as jest.Mock;

function mockOneDriveAccount(): {
  getAccountDefinition: () => { id: string; rootpath: string };
  getToken: jest.Mock;
} {
  return {
    getAccountDefinition: () => ({ id: "account-1", rootpath: "/cloud" }),
    getToken: jest.fn().mockResolvedValue("test-token"),
  };
}

function rawFileItem(name: string, hashes: Record<string, string>): any {
  return {
    id: `item-${name}`,
    name,
    size: 123,
    lastModifiedDateTime: "2026-09-18T00:00:00.000Z",
    fileSystemInfo: { createdDateTime: "2026-09-18T00:00:00.000Z" },
    file: { hashes },
  };
}

describe("OneDriveInventory", () => {
  let oneDriveAccount: ReturnType<typeof mockOneDriveAccount>;
  let folder: Folder;

  beforeEach(() => {
    jest.resetAllMocks();
    oneDriveAccount = mockOneDriveAccount();
    folder = new Folder("account-1", "/photos");
  });

  describe("OneDriveInventoryListFilesInFolder hash extraction", () => {
    it("prefers quickXorHash, the only hash guaranteed by Graph v1.0", async () => {
      mockedAxiosGet
        .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
        .mockResolvedValueOnce({
          data: {
            value: [
              rawFileItem("photo.jpg", {
                quickXorHash: "QUICKXORHASHVALUE",
                sha256Hash: "SHA256VALUE",
              }),
            ],
          },
        });

      const files = await OneDriveInventoryListFilesInFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
      );

      expect(files).toHaveLength(1);
      expect(files[0].hash).toBe("QUICKXORHASHVALUE");
    });

    it("falls back to sha256Hash when quickXorHash is absent", async () => {
      mockedAxiosGet
        .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
        .mockResolvedValueOnce({
          data: {
            value: [
              rawFileItem("photo.jpg", { sha256Hash: "SHA256VALUE" }),
            ],
          },
        });

      const files = await OneDriveInventoryListFilesInFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
      );

      expect(files).toHaveLength(1);
      expect(files[0].hash).toBe("SHA256VALUE");
    });

    it("never leaves hash undefined when the item reports no hashes", async () => {
      mockedAxiosGet
        .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
        .mockResolvedValueOnce({
          data: {
            value: [rawFileItem("photo.jpg", {})],
          },
        });

      const files = await OneDriveInventoryListFilesInFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
      );

      expect(files).toHaveLength(1);
      expect(files[0].hash).toBe("");
    });

    it("stores the video facet without clobbering the photo facet", async () => {
      const videoItem = {
        ...rawFileItem("clip.mp4", { quickXorHash: "VIDEOHASH" }),
        photo: { takenDateTime: "2026-01-01T00:00:00.000Z" },
        video: { width: 1920, height: 1080, duration: 30000 },
      };
      mockedAxiosGet
        .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
        .mockResolvedValueOnce({ data: { value: [videoItem] } });

      const files = await OneDriveInventoryListFilesInFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
      );

      expect(files).toHaveLength(1);
      // Regression: the video branch used to overwrite metadata.photo.
      expect(files[0].metadata.video).toEqual({
        width: 1920,
        height: 1080,
        duration: 30000,
      });
      expect(files[0].metadata.photo).toEqual({
        takenDateTime: "2026-01-01T00:00:00.000Z",
      });
      expect(files[0].dateMedia.toISOString()).toBe(
        "2026-01-01T00:00:00.000Z",
      );
    });

    it("keeps the video facet even when the item has no photo facet", async () => {
      const videoOnlyItem = {
        ...rawFileItem("clip-only.mp4", { quickXorHash: "VIDEOHASH" }),
        video: { width: 640, height: 480, duration: 1000 },
      };
      mockedAxiosGet
        .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
        .mockResolvedValueOnce({ data: { value: [videoOnlyItem] } });

      const files = await OneDriveInventoryListFilesInFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
      );

      expect(files[0].metadata.video).toEqual({
        width: 640,
        height: 480,
        duration: 1000,
      });
      expect(files[0].metadata.photo).toBeUndefined();
      // Without a photo facet the created date drives dateMedia.
      expect(files[0].dateMedia.toISOString()).toBe(
        new Date("2026-09-18T00:00:00.000Z").toISOString(),
      );
    });

    it("never leaves hash undefined when the item has no file facet", async () => {
      mockedAxiosGet
        .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
        .mockResolvedValueOnce({
          data: {
            value: [
              {
                id: "item-package",
                name: "note.one",
                size: 456,
                lastModifiedDateTime: "2026-09-18T00:00:00.000Z",
                fileSystemInfo: {
                  createdDateTime: "2026-09-18T00:00:00.000Z",
                },
              },
            ],
          },
        });

      const files = await OneDriveInventoryListFilesInFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
      );

      expect(files).toHaveLength(1);
      expect(files[0].hash).toBe("");
    });
  });

  describe("Graph request resilience", () => {
    it("retries a throttled request (429) with backoff and then succeeds", async () => {
      jest.useFakeTimers();
      try {
        mockedAxiosGet
          .mockRejectedValueOnce({ response: { status: 429 } })
          .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
          .mockResolvedValueOnce({ data: { value: [] } });

        const run = OneDriveInventoryListFilesInFolder(
          mockSpan,
          oneDriveAccount as never,
          folder,
        );
        await jest.advanceTimersByTimeAsync(1000);

        await expect(run).resolves.toEqual([]);
        expect(mockedAxiosGet).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it("does not retry a non-retryable status like 404", async () => {
      mockedAxiosGet.mockRejectedValueOnce({ response: { status: 404 } });

      await expect(
        OneDriveInventoryListFilesInFolder(
          mockSpan,
          oneDriveAccount as never,
          folder,
        ),
      ).rejects.toMatchObject({ response: { status: 404 } });
      expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
    });

    it("gives up after the maximum attempts on persistent 503", async () => {
      jest.useFakeTimers();
      try {
        mockedAxiosGet.mockRejectedValue({ response: { status: 503 } });

        const run = OneDriveInventoryListFilesInFolder(
          mockSpan,
          oneDriveAccount as never,
          folder,
        );
        const assertion = expect(run).rejects.toMatchObject({
          response: { status: 503 },
        });
        await jest.advanceTimersByTimeAsync(5000);
        await assertion;
        expect(mockedAxiosGet).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it("stops instead of retrying once the caller aborts", async () => {
      jest.useFakeTimers();
      try {
        const controller = new AbortController();
        mockedAxiosGet.mockRejectedValue({ response: { status: 503 } });

        const run = OneDriveInventoryListFilesInFolder(
          mockSpan,
          oneDriveAccount as never,
          folder,
          controller.signal,
        );
        // Enter the retry backoff, then abort: the pending retry must be
        // cancelled rather than firing another HTTP request.
        await jest.advanceTimersByTimeAsync(100);
        controller.abort();

        await expect(run).rejects.toBeInstanceOf(Error);
        expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it("bounds each Graph call with a timeout and forwards the signal", async () => {
      mockedAxiosGet
        .mockResolvedValueOnce({ data: { id: "folder-cloud-id" } })
        .mockResolvedValueOnce({ data: { value: [] } });
      const controller = new AbortController();

      await OneDriveInventoryListFilesInFolder(
        mockSpan,
        oneDriveAccount as never,
        folder,
        controller.signal,
      );

      expect(mockedAxiosGet).toHaveBeenCalledTimes(2);
      for (const call of mockedAxiosGet.mock.calls) {
        expect(call[1]).toMatchObject({
          timeout: 30000,
          signal: controller.signal,
        });
        expect(call[1].headers.Authorization).toBe("Bearer test-token");
      }
    });
  });
});
