import { describe, expect, it } from "vitest";

import { formatDate, formatSize } from "../utils/Format";

describe("formatDate", () => {
  it("returns the configured empty value for missing input", () => {
    expect(formatDate(null)).toBe("");
    expect(formatDate(undefined, { empty: "unknown" })).toBe("unknown");
    expect(formatDate("", { empty: "Unknown" })).toBe("Unknown");
  });

  it("treats epoch zero as empty only when requested", () => {
    expect(formatDate(0, { epochIsEmpty: true, empty: "-" })).toBe("-");
    expect(formatDate("0", { epochIsEmpty: true, empty: "-" })).toBe("-");
    expect(formatDate(0)).not.toBe("");
  });

  it("handles invalid dates as empty or raw depending on options", () => {
    expect(formatDate("not-a-date", { empty: "invalid" })).toBe("invalid");
    expect(
      formatDate("not-a-date", { empty: "fallback", invalid: "bad" }),
    ).toBe("bad");
    expect(
      formatDate("not-a-date", { invalidRaw: true, empty: "fallback" }),
    ).toBe("not-a-date");
  });

  it("supports date-only and relative-today formatting", () => {
    const value = "2026-03-04T12:00:00.000Z";
    const date = new Date(value);
    expect(formatDate(value, { dateOnly: true })).toBe(
      date.toLocaleDateString(),
    );

    const now = new Date();
    expect(formatDate(now.toISOString(), { relativeToday: true })).toBe(
      now.toLocaleTimeString(),
    );
    const older = new Date(now.getFullYear() - 1, 0, 2, 12, 0, 0);
    expect(formatDate(older.toISOString(), { relativeToday: true })).toBe(
      older.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    );
  });
});

describe("formatSize", () => {
  it("returns empty for missing or non-finite values", () => {
    expect(formatSize(null)).toBe("");
    expect(formatSize(undefined, { empty: "Unknown" })).toBe("Unknown");
    expect(formatSize("")).toBe("");
    expect(formatSize("abc", { empty: "-" })).toBe("-");
  });

  it("handles zero and binary units", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(0, { zeroAsEmpty: true })).toBe("");
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(1024)).toBe("1.0 KB");
    expect(formatSize(1024 * 1024 * 1.5)).toBe("1.5 MB");
    expect(formatSize(1024 * 1024 * 1024 * 2)).toBe("2.00 GB");
  });

  it("parses numeric strings", () => {
    expect(formatSize("1536")).toBe("1.5 KB");
  });
});
