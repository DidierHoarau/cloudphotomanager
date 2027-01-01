// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyText } from "../utils/Clipboard";

describe("copyText", () => {
  beforeEach(() => {
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: false,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("does nothing for empty input", async () => {
    const execCommand = vi.fn();
    document.execCommand = execCommand;
    await copyText("");
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("uses the clipboard API in a secure context", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    await copyText("hello");

    expect(writeText).toHaveBeenCalledWith("hello");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("falls back to a temporary textarea and removes it", async () => {
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand;

    await copyText("fallback");

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("throws and cleans up when the fallback copy fails", async () => {
    const execCommand = vi.fn(() => false);
    document.execCommand = execCommand;

    await expect(copyText("nope")).rejects.toThrow("Copy command failed");
    expect(document.querySelector("textarea")).toBeNull();
  });
});
