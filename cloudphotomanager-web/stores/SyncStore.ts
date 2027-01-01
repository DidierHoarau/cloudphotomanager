import { defineStore, acceptHMRUpdate } from "pinia";
import { AuthService } from "~~/services/AuthService";
import Config from "~~/services/Config";
import { buildSyncWebSocketUrl } from "~~/services/WebSocketUrl";
import { handleError, EventBus, EventTypes } from "~~/services/EventBus";
import { syncOperationLabel } from "~~/utils/SyncOperationLabels";
import axios from "axios";

// Client-side history of recently completed priority-1 operations (delete,
// trash, restore, move, rename) shown in the notification center. It lives
// only in memory: it intentionally does not survive a page reload, unlike the
// persistent failures which the server keeps for 24 h.
const MAX_RECENT_OPERATIONS = 10;

// Pending ids (files that show a greyed "processing" state while the server
// works on them) must not live forever: a dropped WebSocket message or a
// failed POST/401 would otherwise leave them greyed and grow the list
// unbounded. Ids expire after this TTL; a sweep prunes them periodically.
const PENDING_TTL_MS = 60_000;
const PENDING_SWEEP_MS = 5_000;

export interface RecentSyncOperation {
  operationName: string;
  label: string;
  fileCount: number;
  date: string;
}

export const SyncStore = defineStore("SyncStore", {
  state: () => ({
    countTotal: 0,
    countBlocking: 0,
    counts: [] as { type: string; count: number }[],
    processingFileIds: [] as string[],
    pendingFileIds: [] as string[],
    queueItems: [] as any[],
    queueTotalItems: 0,
    queueTruncated: false,
    failures: [] as any[],
    failuresCount: 0,
    recentOperations: [] as RecentSyncOperation[],
    monitoring: false,
    wsConnected: false,
    // Fallback polling state
    checkFrequencyMin: 800,
    checkFrequency: 5000,
    checkFrequencyMax: 30000,
    checking: false,
    lastUpdate: new Date(),
    _ws: null as WebSocket | null,
    _reconnectTimeout: null as ReturnType<typeof setTimeout> | null,
    _reconnectDelay: 1000,
    _pendingAt: {} as Record<string, number>,
    _pendingSweep: null as ReturnType<typeof setInterval> | null,
  }),

  getters: {
    isFileProcessing:
      (state) =>
      (fileId: string): boolean => {
        return (
          state.processingFileIds.includes(fileId) ||
          state.pendingFileIds.includes(fileId)
        );
      },
  },

  actions: {
    async monitor() {
      if (this.monitoring) {
        return;
      }
      this.monitoring = true;
      await this._connectWebSocket();
    },

    async _connectWebSocket() {
      if (!this.monitoring) {
        return;
      }
      const config = await Config.get();
      // Authentication happens through the httpOnly session cookie, which
      // the browser sends automatically with the same-origin WS handshake.
      const fullWsUrl = buildSyncWebSocketUrl(config.SERVER_URL);

      let ws: WebSocket;
      try {
        ws = new WebSocket(fullWsUrl);
      } catch {
        this._scheduleReconnect();
        return;
      }
      this._ws = ws;

      ws.onopen = () => {
        this.wsConnected = true;
        this._reconnectDelay = 1000;
        // Ids marked pending while disconnected will never receive their
        // operation_complete: drop them so the UI stops greying them out.
        this._clearPending();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "queue_update") {
            this.processingFileIds = msg.processingFileIds || [];
            this.counts = msg.counts || [];
            this.queueItems = msg.items || [];
            let total = 0;
            for (const c of this.counts) {
              total += c.count;
            }
            this.countTotal = total;
            this.queueTotalItems =
              typeof msg.totalItems === "number" ? msg.totalItems : total;
            this.queueTruncated = !!msg.truncated;
            if (typeof msg.failuresCount === "number") {
              this.failuresCount = msg.failuresCount;
            }
          } else if (msg.type === "failures_update") {
            this.failuresCount =
              typeof msg.count === "number"
                ? msg.count
                : (msg.items || []).length;
            this.failures = msg.items || [];
          } else if (msg.type === "folder_cache_updated") {
            EventBus.emit(EventTypes.FOLDER_CACHE_UPDATED);
          } else if (msg.type === "operation_complete") {
            const completedIds = msg.fileIds || [];
            if (completedIds.length > 0) {
              const completedSet = new Set(completedIds);
              this.pendingFileIds = this.pendingFileIds.filter(
                (id) => !completedSet.has(id),
              );
              for (const id of completedIds) {
                delete this._pendingAt[id];
              }
              if (this.pendingFileIds.length === 0) {
                this._stopPendingSweep();
              }
            }
            EventBus.emit(EventTypes.OPERATION_COMPLETE, {
              operationName: msg.operationName,
              fileIds: msg.fileIds || [],
              priority: msg.priority,
            });
            // Only show toast and history entry for interactive operations
            // (priority 1: delete/trash/restore/move/rename)
            if (msg.priority === 1) {
              const text = syncOperationLabel(msg.operationName);
              this.recentOperations.unshift({
                operationName: msg.operationName,
                label: text,
                fileCount: (msg.fileIds || []).length,
                date: new Date().toISOString(),
              });
              if (this.recentOperations.length > MAX_RECENT_OPERATIONS) {
                this.recentOperations.length = MAX_RECENT_OPERATIONS;
              }
              EventBus.emit(EventTypes.ALERT_MESSAGE, { type: "info", text });
            }
          }
        } catch {
          // ignore parse errors
        }
      };

      ws.onerror = () => {
        this.wsConnected = false;
      };

      ws.onclose = (event) => {
        this.wsConnected = false;
        this._ws = null;
        // 1008 (policy violation) is how the sync server rejects an
        // unauthorized handshake or a revoked session: reconnecting would
        // loop forever against a 401, so stop monitoring instead.
        if (event?.code === 1008) {
          this.monitoring = false;
          return;
        }
        this._scheduleReconnect();
      };
    },

    disconnect() {
      this.monitoring = false;
      if (this._reconnectTimeout) {
        clearTimeout(this._reconnectTimeout);
        this._reconnectTimeout = null;
      }
      if (this._ws) {
        this._ws.onclose = null;
        this._ws.close();
        this._ws = null;
      }
      this.wsConnected = false;
      this._clearPending();
    },

    _scheduleReconnect() {
      if (!this.monitoring) {
        return;
      }
      if (this._reconnectTimeout) {
        clearTimeout(this._reconnectTimeout);
      }
      this._reconnectTimeout = setTimeout(() => {
        this._reconnectTimeout = null;
        this._connectWebSocket();
      }, this._reconnectDelay);
      // Exponential backoff capped at 30s
      this._reconnectDelay = Math.min(30000, this._reconnectDelay * 2);
    },

    markOperationInProgress() {
      this.countTotal++;
    },

    _ensurePendingSweep() {
      if (this._pendingSweep) {
        return;
      }
      this._pendingSweep = setInterval(
        () => this._pruneExpiredPending(),
        PENDING_SWEEP_MS,
      );
    },

    _stopPendingSweep() {
      if (this._pendingSweep) {
        clearInterval(this._pendingSweep);
        this._pendingSweep = null;
      }
    },

    /** Drop pending ids older than the TTL; stop the sweep when none remain. */
    _pruneExpiredPending(now = Date.now()) {
      if (this.pendingFileIds.length === 0) {
        this._stopPendingSweep();
        return;
      }
      const expired = this.pendingFileIds.filter((id) => {
        const at = this._pendingAt[id];
        return at === undefined || now - at >= PENDING_TTL_MS;
      });
      if (expired.length === 0) {
        return;
      }
      const expiredSet = new Set(expired);
      this.pendingFileIds = this.pendingFileIds.filter(
        (id) => !expiredSet.has(id),
      );
      for (const id of expired) {
        delete this._pendingAt[id];
      }
      if (this.pendingFileIds.length === 0) {
        this._stopPendingSweep();
      }
    },

    _clearPending() {
      this.pendingFileIds = [];
      this._pendingAt = {};
      this._stopPendingSweep();
    },

    markFilesAsPending(fileIds: string[]) {
      this._pruneExpiredPending();
      for (const id of fileIds) {
        if (!this.pendingFileIds.includes(id)) {
          this.pendingFileIds.push(id);
        }
        this._pendingAt[id] = Date.now();
      }
      if (this.pendingFileIds.length > 0) {
        this._ensurePendingSweep();
      }
    },

    /** Drop pending ids whose operation failed (POST error / 401) or was lost. */
    clearFilesAsPending(fileIds: string[]) {
      if (!fileIds || fileIds.length === 0) {
        return;
      }
      const remove = new Set(fileIds);
      this.pendingFileIds = this.pendingFileIds.filter(
        (id) => !remove.has(id),
      );
      for (const id of fileIds) {
        delete this._pendingAt[id];
      }
      if (this.pendingFileIds.length === 0) {
        this._stopPendingSweep();
      }
    },

    async fetchFailures(options: { background?: boolean } = {}) {
      try {
        const config = await Config.get();
        const res = await axios.get(
          `${config.SERVER_URL}/sync/failures/`,
          await AuthService.getAuthHeader(),
        );
        this.failures = res.data.items || [];
        this.failuresCount =
          typeof res.data.count === "number"
            ? res.data.count
            : this.failures.length;
      } catch (err) {
        if (!options.background) {
          handleError(err);
        }
      }
    },

    async retryFailure(id: string) {
      try {
        const config = await Config.get();
        await axios.post(
          `${config.SERVER_URL}/sync/failures/${encodeURIComponent(id)}/retry`,
          {},
          await AuthService.getAuthHeader(),
        );
        await this.fetchFailures();
      } catch (err) {
        handleError(err);
      }
    },

    async cancelFailure(id: string) {
      try {
        const config = await Config.get();
        await axios.post(
          `${config.SERVER_URL}/sync/failures/${encodeURIComponent(id)}/cancel`,
          {},
          await AuthService.getAuthHeader(),
        );
        await this.fetchFailures();
      } catch (err) {
        handleError(err);
      }
    },

    async resolveFailure(id: string, action: "replace" | "deleteSource") {
      try {
        const config = await Config.get();
        await axios.post(
          `${config.SERVER_URL}/sync/failures/${encodeURIComponent(id)}/resolve`,
          { action },
          await AuthService.getAuthHeader(),
        );
        await this.fetchFailures();
      } catch (err) {
        handleError(err);
      }
    },

    async retryAllFailures() {
      try {
        const config = await Config.get();
        await axios.post(
          `${config.SERVER_URL}/sync/failures/retry-all`,
          {},
          await AuthService.getAuthHeader(),
        );
        await this.fetchFailures();
      } catch (err) {
        handleError(err);
      }
    },

    async resolveAllFailures(action: "replace" | "deleteSource") {
      try {
        const config = await Config.get();
        await axios.post(
          `${config.SERVER_URL}/sync/failures/resolve-all`,
          { action },
          await AuthService.getAuthHeader(),
        );
        await this.fetchFailures();
      } catch (err) {
        handleError(err);
      }
    },

    async cancelAllFailures() {
      try {
        const config = await Config.get();
        await axios.post(
          `${config.SERVER_URL}/sync/failures/cancel-all`,
          {},
          await AuthService.getAuthHeader(),
        );
        await this.fetchFailures();
      } catch (err) {
        handleError(err);
      }
    },
  },
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(SyncStore, import.meta.hot));
}
