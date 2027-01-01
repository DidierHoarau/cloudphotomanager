// @vitest-environment jsdom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ShareLinksPanel from "../components/ShareLinksPanel.vue";
import { EventBus, EventTypes } from "../services/EventBus";
import { ShareService } from "../services/ShareService";

function share(overrides: Record<string, unknown> = {}) {
  return {
    id: "s1",
    accountId: "a1",
    scope: "folder",
    scopeId: "f1",
    targetName: "Trips",
    ownerUserId: "u1",
    ownerName: "Alice",
    dateCreated: "2026-01-02T03:04:05.000Z",
    dateExpires: "2026-02-02T03:04:05.000Z",
    lastAccessDate: null,
    legacy: false,
    sharePath: "/share?t=tok1",
    ...overrides,
  };
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(ShareLinksPanel, {
    props: {
      isAdmin: true,
      accounts: [{ id: "a1", name: "Main" }],
      ...props,
    },
    global: {
      stubs: { Loading: true },
    },
  });
}

describe("ShareLinksPanel", () => {
  let writeText: ReturnType<typeof vi.fn>;
  let emitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: true,
    });
    writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    emitSpy = vi.spyOn(EventBus, "emit");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides management controls for non-admin users", async () => {
    const listAll = vi.spyOn(ShareService, "listAll").mockResolvedValue([]);
    const wrapper = mountPanel({ isAdmin: false });

    await flushPromises();

    expect(listAll).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("Only administrators");
    wrapper.unmount();
  });

  it("loads global shares with filters and reloads when filters change", async () => {
    const listAll = vi
      .spyOn(ShareService, "listAll")
      .mockResolvedValue([share()]);
    const wrapper = mountPanel({ mode: "global" });

    await flushPromises();
    expect(listAll).toHaveBeenCalledWith({
      accountId: undefined,
      scope: undefined,
    });
    expect(wrapper.text()).toContain("Trips");
    expect(wrapper.text()).toContain("Main");
    expect(wrapper.text()).toContain("Alice");

    await wrapper.setProps({ accountId: "a1", scope: "album" });
    await flushPromises();
    expect(listAll).toHaveBeenLastCalledWith({
      accountId: "a1",
      scope: "album",
    });
    wrapper.unmount();
  });

  it("loads scoped shares for the target and copies a share URL", async () => {
    const listAll = vi
      .spyOn(ShareService, "listAll")
      .mockResolvedValue([share()]);
    vi.spyOn(ShareService, "parseShareToken").mockReturnValue("tok1");
    const build = vi
      .spyOn(ShareService, "buildShareUrl")
      .mockReturnValue("https://photos.test/share?t=tok1");

    const wrapper = mountPanel({
      accountId: "a1",
      scope: "folder",
      scopeId: "f1",
      targetName: "Trips",
    });
    await flushPromises();

    expect(listAll).toHaveBeenCalledWith({
      accountId: "a1",
      scope: "folder",
      scopeId: "f1",
    });
    const copyButton = wrapper
      .findAll("button")
      .find((button) => button.text().includes("Copy"));
    expect(copyButton).toBeTruthy();
    await copyButton!.trigger("click");
    await flushPromises();

    expect(build).toHaveBeenCalledWith("tok1");
    expect(writeText).toHaveBeenCalledWith("https://photos.test/share?t=tok1");
    expect(emitSpy).toHaveBeenCalledWith(EventTypes.ALERT_MESSAGE, {
      text: "Share link copied",
    });
    wrapper.unmount();
  });

  it("creates a link, reloads the list, shows the URL, and copies it", async () => {
    const created = share({ id: "s2", sharePath: "/share?t=new" });
    const listAll = vi
      .spyOn(ShareService, "listAll")
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([created]);
    const create = vi
      .spyOn(ShareService, "createForScope")
      .mockResolvedValue({
        shareId: "s2",
        sharePath: "/share?t=new",
        dateExpires: null,
      });
    vi.spyOn(ShareService, "parseShareToken").mockReturnValue("new");
    vi.spyOn(ShareService, "buildShareUrl").mockReturnValue(
      "https://photos.test/share?t=new",
    );

    const wrapper = mountPanel({
      accountId: "a1",
      scope: "folder",
      scopeId: "f1",
      targetName: "Trips",
    });
    await flushPromises();

    const createButton = wrapper
      .findAll("button")
      .find((button) => button.text().includes("Create Link"));
    await createButton!.trigger("click");
    await flushPromises();

    expect(create).toHaveBeenCalledWith({
      accountId: "a1",
      scope: "folder",
      scopeId: "f1",
      expiresInDays: 30,
    });
    expect(listAll).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted("onChanged")).toBeTruthy();
    const input = wrapper.find(".share-created input");
    expect((input.element as HTMLInputElement).value).toBe(
      "https://photos.test/share?t=new",
    );

    const copyButton = wrapper
      .findAll("button")
      .find((button) => button.text().includes("Copy URL"));
    await copyButton!.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("https://photos.test/share?t=new");
    wrapper.unmount();
  });

  it("rotates a legacy global link, copies it, and reloads", async () => {
    const legacy = share({ sharePath: null, legacy: true });
    const listAll = vi
      .spyOn(ShareService, "listAll")
      .mockResolvedValueOnce([legacy])
      .mockResolvedValueOnce([share({ id: "s3", legacy: false })]);
    const rotate = vi.spyOn(ShareService, "rotate").mockResolvedValue({
      shareId: "s3",
      sharePath: "/share?t=rotated",
      dateExpires: null,
    });
    vi.spyOn(ShareService, "parseShareToken").mockReturnValue("rotated");
    vi.spyOn(ShareService, "buildShareUrl").mockReturnValue(
      "https://photos.test/share?t=rotated",
    );

    const wrapper = mountPanel({ mode: "global" });
    await flushPromises();

    const rotateButton = wrapper
      .findAll("button")
      .find((button) => button.text().includes("Rotate"));
    await rotateButton!.trigger("click");
    await flushPromises();

    expect(rotate).toHaveBeenCalledWith("s1");
    expect(listAll).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenCalledWith(
      "https://photos.test/share?t=rotated",
    );
    expect(emitSpy).toHaveBeenCalledWith(EventTypes.ALERT_MESSAGE, {
      text: "Link rotated and copied",
    });
    expect(wrapper.emitted("onChanged")).toBeTruthy();
    wrapper.unmount();
  });

  it("revokes a share and removes it from the list", async () => {
    vi.spyOn(ShareService, "listAll").mockResolvedValue([share()]);
    const revoke = vi
      .spyOn(ShareService, "revokeById")
      .mockResolvedValue(undefined);

    const wrapper = mountPanel({ mode: "global" });
    await flushPromises();

    const revokeButton = wrapper
      .findAll("button")
      .find((button) => button.text().includes("Revoke"));
    await revokeButton!.trigger("click");
    await flushPromises();

    expect(revoke).toHaveBeenCalledWith("s1");
    expect(wrapper.text()).not.toContain("Trips");
    expect(wrapper.text()).toContain("No active share links.");
    expect(emitSpy).toHaveBeenCalledWith(EventTypes.ALERT_MESSAGE, {
      text: "Share link revoked",
    });
    wrapper.unmount();
  });

  it("reports load errors", async () => {
    vi.spyOn(ShareService, "listAll").mockRejectedValue(new Error("offline"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const wrapper = mountPanel({ mode: "global" });
    await flushPromises();

    expect(emitSpy).toHaveBeenCalledWith(
      EventTypes.ALERT_MESSAGE,
      expect.objectContaining({ type: "error", text: "offline" }),
    );
    logSpy.mockRestore();
    wrapper.unmount();
  });
});
