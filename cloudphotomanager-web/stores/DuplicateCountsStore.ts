import { defineStore, acceptHMRUpdate } from "pinia";
import { DuplicateCountService } from "~~/services/DuplicateCountService";

interface LoadArgs {
  accountId: string;
  folderId: string;
  files: any[];
}

interface RefreshArgs {
  accountId: string;
  folderId: string;
  fileIds: string[];
}

export const DuplicateCountsStore = defineStore("DuplicateCountsStore", {
  state: () => ({
    counts: {} as Record<string, number>,
    accountId: "",
    folderId: "",
    requestSeq: 0,
  }),

  actions: {
    resetFor(accountId: string, folderId: string) {
      this.counts = {};
      this.accountId = accountId || "";
      this.folderId = folderId || "";
      this.requestSeq++;
    },

    async scheduleLoad({ accountId, folderId, files }: LoadArgs) {
      if (!accountId || !folderId || !files || files.length === 0) {
        return;
      }
      if (this.accountId !== accountId || this.folderId !== folderId) {
        this.resetFor(accountId, folderId);
      }
      const seq = this.requestSeq;
      const idsToFetch: string[] = [];
      const cached: Record<string, number> = {};
      for (const file of files) {
        if (!file || !file.id) continue;
        const cachedCount = DuplicateCountService.getCached(
          accountId,
          file.id,
        );
        if (cachedCount === undefined) {
          idsToFetch.push(file.id);
        } else if (cachedCount >= 2) {
          cached[file.id] = cachedCount;
        }
      }
      if (Object.keys(cached).length > 0) {
        this.counts = { ...this.counts, ...cached };
      }
      if (idsToFetch.length === 0) {
        return;
      }
      const counts = await DuplicateCountService.request(
        accountId,
        idsToFetch,
      );
      if (seq !== this.requestSeq) return;
      if (this.accountId !== accountId || this.folderId !== folderId) return;
      if (!counts || Object.keys(counts).length === 0) return;
      this.counts = { ...this.counts, ...counts };
    },

    async refresh({ accountId, folderId, fileIds }: RefreshArgs) {
      if (!accountId || !folderId || !fileIds || fileIds.length === 0) {
        return;
      }
      if (this.accountId !== accountId || this.folderId !== folderId) {
        return;
      }
      const seq = ++this.requestSeq;
      DuplicateCountService.invalidate(accountId, fileIds);
      const counts = await DuplicateCountService.request(accountId, fileIds);
      if (seq !== this.requestSeq) return;
      if (this.accountId !== accountId || this.folderId !== folderId) return;
      const next = { ...this.counts };
      for (const id of fileIds) {
        if (!counts || !(id in counts)) {
          delete next[id];
        }
      }
      if (counts && Object.keys(counts).length > 0) {
        Object.assign(next, counts);
      }
      this.counts = next;
    },

    removeFiles(ids: string[] | Set<string>) {
      if (!ids) return;
      const list = ids instanceof Set ? Array.from(ids) : ids;
      if (!list || list.length === 0) return;
      this.requestSeq++;
      const next = { ...this.counts };
      let changed = false;
      for (const id of list) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      if (changed) {
        this.counts = next;
      }
    },
  },
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(DuplicateCountsStore, import.meta.hot));
}
