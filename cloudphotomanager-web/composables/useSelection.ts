import { computed, ref } from "vue";

export function useSelection() {
  const selectedFiles = ref<any[]>([]);
  const selectedIds = computed(
    () => new Set(selectedFiles.value.map((file) => file.id)),
  );

  function isSelected(fileOrId: any): boolean {
    const id =
      fileOrId && typeof fileOrId === "object" ? fileOrId.id : fileOrId;
    return selectedIds.value.has(id);
  }

  function toggleSelection(file: any) {
    if (!file || !file.id) return;
    const index = selectedFiles.value.findIndex(
      (entry) => entry.id === file.id,
    );
    if (index < 0) {
      selectedFiles.value.push(file);
    } else {
      selectedFiles.value.splice(index, 1);
    }
  }

  function selectAll(files: any[]) {
    selectedFiles.value.splice(
      0,
      selectedFiles.value.length,
      ...(files || []),
    );
  }

  function clearSelection() {
    selectedFiles.value.splice(0, selectedFiles.value.length);
  }

  function toggleAll(files: any[]) {
    const list = files || [];
    const allSelected =
      list.length > 0 && list.every((file) => selectedIds.value.has(file.id));
    if (allSelected) {
      clearSelection();
    } else {
      selectAll(list);
    }
  }

  function removeByIds(ids: string[] | Set<string>) {
    if (!ids) return;
    const remove = ids instanceof Set ? ids : new Set(ids);
    if (remove.size === 0) return;
    for (let i = selectedFiles.value.length - 1; i >= 0; i--) {
      if (remove.has(selectedFiles.value[i].id)) {
        selectedFiles.value.splice(i, 1);
      }
    }
  }

  return {
    selectedFiles,
    selectedIds,
    isSelected,
    toggleSelection,
    selectAll,
    clearSelection,
    toggleAll,
    removeByIds,
  };
}
