import {
  BatchFileIdListValidate,
  BatchFileIdNamesValidate,
  MAX_BATCH_ITEMS,
} from "./BatchValidation";

describe("BatchValidation", () => {
  describe("BatchFileIdListValidate", () => {
    it.each([
      undefined,
      null,
      "nope",
      42,
      {},
      [],
    ])("rejects a missing, empty or non-array fileIdList (%p)", (value) => {
      expect(BatchFileIdListValidate(value)).toEqual({
        error: "Missing parameter: fileIdList",
      });
    });

    it("accepts up to MAX_BATCH_ITEMS non-empty string ids", () => {
      const list = Array.from(
        { length: MAX_BATCH_ITEMS },
        (_, i) => `file-${i}`,
      );
      expect(BatchFileIdListValidate(list)).toEqual({ fileIdList: list });
    });

    it("rejects lists above the cap", () => {
      const list = Array.from(
        { length: MAX_BATCH_ITEMS + 1 },
        (_, i) => `file-${i}`,
      );
      expect(BatchFileIdListValidate(list)).toEqual({
        error: `Too many files (max ${MAX_BATCH_ITEMS})`,
      });
    });

    it.each([42, null, {}, "", true, ["nested"]])(
      "rejects a non-string or empty element (%p)",
      (element) => {
        expect(BatchFileIdListValidate(["valid-id", element])).toEqual({
          error: "Invalid parameter: fileIdList",
        });
      },
    );
  });

  describe("BatchFileIdNamesValidate", () => {
    it.each([
      undefined,
      null,
      "nope",
      42,
      {},
      [],
    ])("rejects a missing, empty or non-array fileIdNames (%p)", (value) => {
      expect(BatchFileIdNamesValidate(value)).toEqual({
        error: "Missing parameter: fileIdNames",
      });
    });

    it("accepts up to MAX_BATCH_ITEMS entries", () => {
      const entries = Array.from(
        { length: MAX_BATCH_ITEMS },
        (_, i) => ({ id: `file-${i}`, filename: `file-${i}.jpg` }),
      );
      expect(BatchFileIdNamesValidate(entries)).toEqual({
        fileIdNames: entries,
      });
    });

    it("rejects lists above the cap", () => {
      const entries = Array.from(
        { length: MAX_BATCH_ITEMS + 1 },
        (_, i) => ({ id: `file-${i}`, filename: `file-${i}.jpg` }),
      );
      expect(BatchFileIdNamesValidate(entries)).toEqual({
        error: `Too many files (max ${MAX_BATCH_ITEMS})`,
      });
    });

    it.each([
      undefined,
      null,
      42,
      "nope",
      {},
      { filename: "a.jpg" },
      { id: "", filename: "a.jpg" },
      { id: 42, filename: "a.jpg" },
    ])("rejects an invalid entry (%p)", (entry) => {
      expect(
        BatchFileIdNamesValidate([{ id: "valid-id", filename: "a.jpg" }, entry]),
      ).toEqual({
        error: "Missing parameter: id",
      });
    });

    it("leaves filename validation to the caller", () => {
      expect(
        BatchFileIdNamesValidate([{ id: "file-1", filename: "a/b.jpg" }]),
      ).toEqual({
        fileIdNames: [{ id: "file-1", filename: "a/b.jpg" }],
      });
    });
  });
});
