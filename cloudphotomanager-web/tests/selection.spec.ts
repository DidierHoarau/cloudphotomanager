import { describe, expect, it } from "vitest";

import { useSelection } from "../composables/useSelection";

const a = { id: "a", filename: "a.jpg" };
const b = { id: "b", filename: "b.jpg" };
const c = { id: "c", filename: "c.jpg" };

describe("useSelection", () => {
  it("toggles files by id while preserving the array identity", () => {
    const selection = useSelection();
    const array = selection.selectedFiles.value;

    selection.toggleSelection(a);
    selection.toggleSelection(b);
    expect(selection.selectedFiles.value).toBe(array);
    expect(selection.selectedFiles.value.map((f) => f.id)).toEqual(["a", "b"]);

    selection.toggleSelection(a);
    expect(selection.selectedFiles.value).toBe(array);
    expect(selection.selectedFiles.value.map((f) => f.id)).toEqual(["b"]);

    selection.toggleSelection(null);
    selection.toggleSelection({ filename: "missing-id.jpg" });
    expect(selection.selectedFiles.value.map((f) => f.id)).toEqual(["b"]);
  });

  it("exposes ids and membership queries", () => {
    const selection = useSelection();
    selection.toggleSelection(a);
    selection.toggleSelection(b);

    expect(Array.from(selection.selectedIds.value)).toEqual(["a", "b"]);
    expect(selection.isSelected(a)).toBe(true);
    expect(selection.isSelected("a")).toBe(true);
    expect(selection.isSelected(c)).toBe(false);
  });

  it("selects all, clears, and toggles all in place", () => {
    const selection = useSelection();
    const array = selection.selectedFiles.value;

    selection.selectAll([a, b, c]);
    expect(selection.selectedFiles.value).toBe(array);
    expect(selection.selectedFiles.value.map((f) => f.id)).toEqual([
      "a",
      "b",
      "c",
    ]);

    selection.toggleAll([a, b, c]);
    expect(selection.selectedFiles.value).toBe(array);
    expect(selection.selectedFiles.value).toEqual([]);

    selection.toggleAll([a, b]);
    expect(selection.selectedFiles.value.map((f) => f.id)).toEqual(["a", "b"]);
    expect(selection.selectedFiles.value).toBe(array);

    selection.clearSelection();
    expect(selection.selectedFiles.value).toBe(array);
    expect(selection.selectedFiles.value).toEqual([]);
  });

  it("removes selected files by id list or set", () => {
    const selection = useSelection();
    selection.selectAll([a, b, c]);
    const array = selection.selectedFiles.value;

    selection.removeByIds(["a", "c"]);
    expect(selection.selectedFiles.value).toBe(array);
    expect(selection.selectedFiles.value.map((f) => f.id)).toEqual(["b"]);

    selection.removeByIds(new Set(["b"]));
    expect(selection.selectedFiles.value).toBe(array);
    expect(selection.selectedFiles.value).toEqual([]);

    selection.selectAll([a]);
    selection.removeByIds(new Set());
    selection.removeByIds([]);
    expect(selection.selectedFiles.value.map((f) => f.id)).toEqual(["a"]);
  });
});
