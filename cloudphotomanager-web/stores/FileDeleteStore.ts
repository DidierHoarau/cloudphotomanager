import { defineStore, acceptHMRUpdate } from "pinia";
import axios from "axios";
import { AuthService } from "~~/services/AuthService";
import { handleError, EventBus, EventTypes } from "~~/services/EventBus";
import { SyncStore } from "./SyncStore";

export interface PendingDelete {
  accountId: string;
  fileIds: string[];
  message: string;
}

export const FileDeleteStore = defineStore("FileDeleteStore", {
  state: () => ({
    pending: null as PendingDelete | null,
  }),

  getters: {
    confirmMessage(state): string {
      return state.pending ? state.pending.message : "";
    },
  },

  actions: {
    requestDelete(accountId: string, files: any[]) {
      if (!accountId || !files || files.length === 0) {
        return;
      }
      const message =
        files.length === 1
          ? `Move the file to Trash? (Restorable for 30 days)\nFile: ${files[0].filename}`
          : `Move the ${files.length} selected files to Trash? (Restorable for 30 days)`;
      this.pending = {
        accountId,
        fileIds: files.map((file) => file.id),
        message,
      };
    },

    cancelDelete() {
      this.pending = null;
    },

    async deleteFiles({
      accountId,
      fileIds,
      serverUrl,
    }: {
      accountId: string;
      fileIds: string[];
      serverUrl: string;
    }): Promise<boolean> {
      if (!accountId || !fileIds || fileIds.length === 0) {
        return false;
      }
      SyncStore().markFilesAsPending(fileIds);
      SyncStore().markOperationInProgress();
      try {
        await axios.post(
          `${serverUrl}/accounts/${accountId}/files/batch/operations/fileDelete`,
          { fileIdList: fileIds },
          await AuthService.getAuthHeader(),
        );
        EventBus.emit(EventTypes.ALERT_MESSAGE, { text: "Moved to Trash" });
        return true;
      } catch (err) {
        SyncStore().clearFilesAsPending(fileIds);
        handleError(err);
        return false;
      }
    },

    async confirmPending({ serverUrl }: { serverUrl: string }): Promise<boolean> {
      const pending = this.pending;
      this.pending = null;
      if (!pending) {
        return false;
      }
      return this.deleteFiles({
        accountId: pending.accountId,
        fileIds: pending.fileIds,
        serverUrl,
      });
    },
  },
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(FileDeleteStore, import.meta.hot));
}
