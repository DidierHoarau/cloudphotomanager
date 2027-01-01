// @vitest-environment jsdom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";

import DialogSelect from "../components/DialogSelect.vue";

const files = [
  {
    id: "a",
    filename: "a.jpg",
    dateMedia: "2026-01-02T10:00:00.000Z",
    mediaType: "image",
  },
  {
    id: "b",
    filename: "b.jpg",
    dateMedia: "2026-01-02T11:00:00.000Z",
    mediaType: "image",
  },
  {
    id: "c",
    filename: "c.mp4",
    dateMedia: "2025-12-31T11:00:00.000Z",
    mediaType: "video",
  },
];

describe("DialogSelect", () => {
  let wrapper: ReturnType<typeof mount> | null = null;

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
  });

  it("groups files once per day, month, year, and type", async () => {
    const selectedFiles: any[] = [];
    wrapper = mount(DialogSelect, {
      props: { files, selectedFiles, duplicateCounts: { a: 2 } },
    });
    await flushPromises();

    const vm = wrapper.vm as any;
    expect(vm.daySelections).toHaveLength(2);
    expect(vm.daySelections[0].dayKey).toBe("2026-01-02");
    expect(vm.daySelections[0].files.map((f: any) => f.id)).toEqual([
      "a",
      "b",
    ]);
    expect(vm.daySelections[1].dayKey).toBe("2025-12-31");
    expect(vm.monthSelections.map((m: any) => m.monthKey)).toEqual([
      "2026-01",
      "2025-12",
    ]);
    expect(vm.yearSelections.map((y: any) => y.yearKey)).toEqual([
      "2026",
      "2025",
    ]);
    expect(vm.typeSelections.map((t: any) => t.type)).toEqual([
      "image",
      "video",
    ]);
    expect(vm.duplicateSelections.map((d: any) => d.file.id)).toEqual(["a"]);
  });

  it("selects and unselects all without replacing the selectedFiles array", async () => {
    const selectedFiles: any[] = [];
    wrapper = mount(DialogSelect, {
      props: { files, selectedFiles },
    });
    await flushPromises();
    const original = wrapper.vm.selectedFiles;

    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("Select All"))!
      .trigger("click");
    expect(wrapper.vm.selectedFiles).toBe(original);
    expect(selectedFiles.map((f) => f.id)).toEqual(["a", "b", "c"]);

    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("Unselect All"))!
      .trigger("click");
    expect(wrapper.vm.selectedFiles).toBe(original);
    expect(selectedFiles).toEqual([]);
  });

  it("selects by year and type, and supports duplicate selection", async () => {
    const selectedFiles: any[] = [];
    wrapper = mount(DialogSelect, {
      props: { files, selectedFiles, duplicateCounts: { a: 3, b: 1 } },
    });
    await flushPromises();
    const vm = wrapper.vm as any;

    vm.onYearSelected({ yearKey: "2025", selected: true });
    expect(selectedFiles.map((f) => f.id)).toEqual(["c"]);

    vm.typeSelections.find((t: any) => t.type === "video").selected = false;
    vm.typeSelections.find((t: any) => t.type === "image").selected = true;
    vm.onTypeSelected();
    expect(selectedFiles.map((f) => f.id)).toEqual(["a", "b"]);

    vm.allDuplicatesSelected = true;
    vm.onAllDuplicatesSelected();
    expect(selectedFiles.map((f) => f.id)).toEqual(["a"]);
  });

  it("focuses the dialog, traps Tab, closes on Escape, and restores focus", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Open";
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    wrapper = mount(DialogSelect, {
      props: { files, selectedFiles: [] },
      attachTo: document.body,
    });
    await flushPromises();

    const article = wrapper.find("article").element as HTMLElement;
    expect(document.activeElement).toBe(article);

    const tabEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    article.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(true);

    await wrapper.find("dialog").trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("onDone")).toEqual([[{}]]);

    wrapper.unmount();
    wrapper = null;
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
