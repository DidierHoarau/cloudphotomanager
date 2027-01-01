<template>
  <div class="failures-panel">
    <div v-if="showConfirm" class="confirm-overlay">
      <DialogConfirm
        :title="confirmTitle"
        :message="confirmMessage"
        @onConfirm="onConfirmConfirm"
        @onCancel="onConfirmCancel"
      />
    </div>

    <div class="failures-toolbar">
      <div class="failures-toolbar-info">
        <strong>{{ failures.length }}</strong>
        failed {{ failures.length === 1 ? "action" : "actions" }}
        <small class="retention-hint"> (kept for 24 h, max 500) </small>
      </div>
      <div class="failures-toolbar-actions">
        <button
          class="secondary outline"
          :disabled="failures.length === 0 || busy"
          @click="clickedRetryAll"
          title="Retry all failed actions"
        >
          <i class="bi bi-arrow-repeat"></i> Retry all
        </button>
        <button
          class="secondary outline"
          :disabled="failures.length === 0 || busy"
          @click="clickedCancelAll"
          title="Remove all failures"
        >
          <i class="bi bi-x-lg"></i> Cancel all
        </button>
        <button
          class="secondary outline"
          :disabled="replaceableCount === 0 || busy"
          @click="clickedReplaceAll"
          title="Delete the existing target file of every conflict, then move the source in its place"
        >
          <i class="bi bi-arrow-repeat"></i> Replace all Targets
        </button>
        <button
          class="secondary outline"
          :disabled="deletableSourceCount === 0 || busy"
          @click="clickedDeleteAllSources"
          title="Delete the source file of every conflict"
        >
          <i class="bi bi-trash"></i> Remove all Source files
        </button>
      </div>
    </div>

    <div v-if="failures.length === 0" class="empty-state">
      <i class="bi bi-check2-circle"></i>
      <p>No failed actions</p>
    </div>

    <ul v-else class="failures-list">
      <li
        v-for="failure in failures"
        :key="failure.id"
        class="failure-card"
        :class="{
          'failure-card-conflict': failure.kind === 'conflict',
          'failure-card-error': failure.kind === 'error',
        }"
      >
        <div class="failure-header">
          <kbd class="badge" :class="'kind-' + failure.kind">
            {{ failure.kind === "conflict" ? "Name conflict" : "Error" }}
          </kbd>
          <code class="failure-function">{{ failure.functionName }}</code>
          <span class="failure-date">{{
            formatDate(failure.dateCreated)
          }}</span>
        </div>

        <!-- Conflict layout -->
        <div
          v-if="failure.kind === 'conflict' && failure.conflict"
          class="conflict-body"
        >
          <div class="conflict-pair">
            <div class="conflict-side">
              <div class="conflict-side-label">Source (being moved)</div>
              <div class="conflict-thumb">
                <LazyMediaThumbnail
                  v-if="sourceFile(failure)"
                  :file="sourceFile(failure)"
                />
                <div v-else class="conflict-thumb-placeholder">
                  <i class="bi bi-question-circle"></i>
                </div>
              </div>
              <div class="conflict-meta">
                <div class="conflict-meta-name">
                  {{ failure.conflict.source.filename }}
                </div>
                <div class="conflict-meta-path">
                  {{ failure.conflict.source.folderpath || "-" }}
                </div>
                <div class="conflict-meta-stats">
                  <span>{{
                    formatDate(failure.conflict.source.dateMedia)
                  }}</span>
                  <span>{{ formatSize(failure.conflict.source.size) }}</span>
                </div>
              </div>
            </div>

            <div class="conflict-arrow"><i class="bi bi-arrow-right"></i></div>

            <div class="conflict-side">
              <div class="conflict-side-label">Target (existing)</div>
              <div class="conflict-thumb">
                <LazyMediaThumbnail
                  v-if="targetFile(failure)"
                  :file="targetFile(failure)"
                />
                <div v-else class="conflict-thumb-placeholder">
                  <i class="bi bi-question-circle"></i>
                </div>
              </div>
              <div class="conflict-meta">
                <div class="conflict-meta-name">
                  {{ failure.conflict.target.filename }}
                </div>
                <div class="conflict-meta-path">
                  {{ failure.conflict.target.folderpath || "-" }}
                </div>
                <div class="conflict-meta-stats">
                  <span>{{
                    formatDate(failure.conflict.target.dateMedia)
                  }}</span>
                  <span>{{ formatSize(failure.conflict.target.size) }}</span>
                </div>
              </div>
            </div>
          </div>

          <div class="failure-actions">
            <button
              class="action-btn action-replace"
              :disabled="busy || !failure.conflict.targetFileId"
              @click="clickedReplace(failure)"
              :title="
                failure.conflict.targetFileId
                  ? 'Delete the existing target file, then move the source in its place'
                  : 'Target file id not available'
              "
            >
              <i class="bi bi-arrow-repeat"></i> Replace Target
            </button>
            <button
              class="action-btn action-delete-source"
              :disabled="busy"
              @click="clickedDeleteSource(failure)"
              title="Delete the source file being moved"
            >
              <i class="bi bi-trash"></i> Remove Source file
            </button>
            <button
              class="action-btn"
              :disabled="busy"
              @click="clickedRetry(failure)"
              title="Re-queue the move"
            >
              <i class="bi bi-arrow-clockwise"></i> Retry
            </button>
            <button
              class="action-btn secondary"
              :disabled="busy"
              @click="clickedCancel(failure)"
              title="Dismiss this failure"
            >
              <i class="bi bi-x-lg"></i> Cancel
            </button>
          </div>
        </div>

        <!-- Error layout -->
        <div v-else class="error-body">
          <div class="error-label">{{ describeError(failure) }}</div>
          <div v-if="failure.humanCause" class="error-human-cause">
            {{ failure.humanCause }}
          </div>
          <div v-if="failure.suggestedAction" class="error-suggested-action">
            <strong>What you can do:</strong> {{ failure.suggestedAction }}
          </div>
          <div v-if="failure.accountName" class="error-context">
            Account: {{ failure.accountName }}
          </div>
          <div v-if="failure.errorMessage" class="error-message">
            {{ failure.errorMessage }}
          </div>
          <div class="failure-actions">
            <button
              class="action-btn"
              :disabled="busy"
              @click="clickedRetry(failure)"
            >
              <i class="bi bi-arrow-clockwise"></i> Retry
            </button>
            <button
              class="action-btn secondary"
              :disabled="busy"
              @click="clickedCancel(failure)"
            >
              <i class="bi bi-x-lg"></i> Cancel
            </button>
          </div>
        </div>
      </li>
    </ul>
  </div>
</template>

<script>
import { countApplicableConflicts } from "~~/utils/SyncFailureActions";
import { formatDate as formatDateValue } from "~~/utils/Format";
import { formatSize as formatSizeValue } from "~~/utils/Format";

export default {
  props: {
    failures: {
      type: Array,
      required: true,
    },
  },
  data() {
    return {
      busy: false,
      showConfirm: false,
      confirmTitle: "Confirm",
      confirmMessage: "",
      pendingAction: null,
    };
  },
  computed: {
    // How many conflict cards each bulk action would consume; non-conflicts
    // and conflicts missing the file id the action needs are not counted.
    replaceableCount() {
      return countApplicableConflicts(this.failures, "replace");
    },
    deletableSourceCount() {
      return countApplicableConflicts(this.failures, "deleteSource");
    },
  },
  methods: {
    sourceFile(failure) {
      const c = failure.conflict;
      if (!c || !c.sourceFileId) return null;
      return {
        id: c.sourceFileId,
        accountId: failure.accountId,
        filename: c.source.filename,
      };
    },
    targetFile(failure) {
      const c = failure.conflict;
      if (!c || !c.targetFileId) return null;
      return {
        id: c.targetFileId,
        accountId: failure.accountId,
        filename: c.target.filename,
      };
    },
    formatDate(date) {
      return formatDateValue(date, { empty: "Unknown" });
    },
    formatSize(bytes) {
      return formatSizeValue(bytes, { empty: "Unknown" });
    },
    describeError(failure) {
      const d = failure.data || {};
      const fn = failure.functionName;
      const FILE_SYNC_OPS = [
        "syncPhotoFromFull",
        "syncThumbnail",
        "syncVideoFromFull",
        "syncPhotoKeyWords",
        "syncThumbnailFromVideoPreview",
      ];
      if (FILE_SYNC_OPS.includes(fn)) {
        const target = failure.filePath || d.fileId || "";
        return target ? `Sync: ${target}` : fn;
      }
      if (fn === "fileDelete")
        return `Delete: ${failure.filePath || d.fileId || ""}`;
      if (fn === "fileRename")
        return `Rename: ${failure.filePath || d.filename || d.fileId || ""}`;
      if (fn === "folderMove")
        return `Move: ${failure.filePath || d.fileId || ""}${d.folderpath ? " \u2192 " + d.folderpath : ""}`;
      if (fn === "fileCacheRebuild")
        return `Rebuild cache: ${failure.filePath || d.fileId || ""}`;
      return fn;
    },
    askConfirm(title, message, action) {
      this.confirmTitle = title;
      this.confirmMessage = message;
      this.pendingAction = action;
      this.showConfirm = true;
    },
    onConfirmCancel() {
      this.showConfirm = false;
      this.pendingAction = null;
    },
    async onConfirmConfirm() {
      this.showConfirm = false;
      const action = this.pendingAction;
      this.pendingAction = null;
      if (!action) return;
      this.busy = true;
      try {
        await action();
      } finally {
        this.busy = false;
      }
    },
    clickedRetry(failure) {
      this.askConfirm(
        "Retry action",
        `Re-queue this ${failure.functionName} operation?`,
        () => SyncStore().retryFailure(failure.id),
      );
    },
    clickedCancel(failure) {
      this.askConfirm(
        "Cancel action",
        "Dismiss this failure? The original operation will not be retried.",
        () => SyncStore().cancelFailure(failure.id),
      );
    },
    clickedReplace(failure) {
      const c = failure.conflict;
      this.askConfirm(
        "Replace Target",
        `Delete the existing target file and move the source in its place?\nTarget: ${c.target.filename} in ${c.targetFolderpath}`,
        () => SyncStore().resolveFailure(failure.id, "replace"),
      );
    },
    clickedDeleteSource(failure) {
      const c = failure.conflict;
      this.askConfirm(
        "Remove Source file",
        `Delete the source file being moved? (Can't be undone!)\nFile: ${c.source.filename}`,
        () => SyncStore().resolveFailure(failure.id, "deleteSource"),
      );
    },
    clickedRetryAll() {
      this.askConfirm(
        "Retry all",
        "Re-queue all failed actions? Conflicts that still exist will be recorded again.",
        () => SyncStore().retryAllFailures(),
      );
    },
    clickedCancelAll() {
      this.askConfirm(
        "Cancel all",
        "Dismiss all failures? None of the original operations will be retried.",
        () => SyncStore().cancelAllFailures(),
      );
    },
    clickedReplaceAll() {
      this.askConfirm(
        "Replace all Targets",
        `Delete the existing target file of ${this.replaceableCount} conflict(s) and move the sources in their place? (Can't be undone!)`,
        () => SyncStore().resolveAllFailures("replace"),
      );
    },
    clickedDeleteAllSources() {
      this.askConfirm(
        "Remove all Source files",
        `Delete the source files of ${this.deletableSourceCount} conflict(s)? (Can't be undone!)`,
        () => SyncStore().resolveAllFailures("deleteSource"),
      );
    },
  },
};
</script>

<style scoped>
.failures-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-base);
}

.failures-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-md);
  align-items: center;
  justify-content: space-between;
  padding: var(--space-sm) 0;
}
.failures-toolbar-info {
  font-size: var(--font-body);
}
.retention-hint {
  opacity: 0.6;
  margin-left: var(--space-xs);
}
.failures-toolbar-actions {
  display: flex;
  gap: var(--space-sm);
  flex-wrap: wrap;
}
.failures-toolbar-actions button {
  padding: var(--space-xs) var(--space-base);
  font-size: var(--font-body);
}

.empty-state {
  text-align: center;
  padding: var(--space-3xl) var(--space-base);
  opacity: 0.6;
}
.empty-state i {
  font-size: var(--icon-size-lg);
  margin-bottom: var(--space-sm);
  color: var(--color-success);
}

.failures-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.failure-card {
  border-radius: var(--radius-md);
  padding: var(--space-base) var(--space-base);
  border: 1px solid var(--color-neutral-border);
  background: var(--color-neutral-bg-subtle);
}
.failure-card-conflict {
  border-left: 4px solid var(--color-warning);
}
.failure-card-error {
  border-left: 4px solid var(--color-danger);
}

.failure-header {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-md);
  margin-bottom: var(--space-sm);
  font-size: var(--font-base);
}
.failure-header .badge {
  display: inline-block;
  justify-self: start;
  padding: var(--space-xs) var(--space-md);
  border-radius: var(--radius-sm);
  font-size: var(--font-sm);
  font-weight: 600;
}
.kind-conflict {
  background: var(--color-warning-bg);
  color: var(--color-warning);
}
.kind-error {
  background: var(--color-danger-bg-strong);
  color: var(--color-danger);
}
.failure-function {
  background: var(--color-surface-muted);
  padding: var(--space-xs) var(--space-xs);
  border-radius: var(--radius-sm);
  font-size: var(--font-base);
  min-width: 0;
  overflow-wrap: anywhere;
}
.failure-date {
  margin-left: 0;
  justify-self: end;
  opacity: 0.65;
  font-size: var(--font-base);
}

.conflict-pair {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  grid-template-rows: repeat(5, auto);
  gap: var(--space-sm) var(--space-md);
  align-items: stretch;
}
.conflict-side {
  grid-row: 1 / -1;
  display: grid;
  grid-template-rows: subgrid;
  /* Ignored on the subgridded rows (the parent's row-gap applies); kept so the
     sides still stack sanely in browsers without subgrid support. */
  gap: var(--space-sm);
  padding: var(--space-md);
  background: var(--color-surface-subtle);
  border-radius: var(--radius-md);
  min-width: 0;
}
.conflict-side-label {
  font-size: var(--font-base);
  opacity: 0.7;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.conflict-thumb {
  position: relative;
  width: var(--thumb-size-lg);
  height: var(--thumb-size-lg);
  flex-shrink: 0;
  background: var(--color-neutral-bg);
  border-radius: var(--radius-sm);
  overflow: hidden;
}
.conflict-thumb-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.4;
  font-size: var(--icon-size-sm);
}
.conflict-meta {
  grid-row: span 3;
  display: grid;
  grid-template-rows: subgrid;
  /* Same as .conflict-side: the parent's row-gap applies to subgridded rows. */
  gap: var(--space-xs);
  min-width: 0;
}
.conflict-meta-name {
  font-weight: 600;
  word-break: break-all;
}
.conflict-meta-path {
  font-size: var(--font-base);
  opacity: 0.75;
  word-break: break-all;
}
.conflict-meta-stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-md);
  font-size: var(--font-base);
  opacity: 0.75;
}
.conflict-arrow {
  grid-row: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.4;
  font-size: var(--font-xl);
}

.error-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}
.error-label {
  font-weight: 500;
  word-break: break-all;
}
.error-context {
  font-size: var(--font-base);
  opacity: 0.75;
  word-break: break-all;
}
.error-human-cause {
  font-size: var(--font-body);
}
.error-suggested-action {
  font-size: var(--font-base);
  opacity: 0.85;
}
.error-message {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: var(--font-base);
  background: var(--color-danger-bg);
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-sm);
  word-break: break-word;
  white-space: pre-wrap;
}

.failure-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
  margin-top: var(--space-md);
}
.action-btn {
  padding: var(--space-xs) var(--space-base);
  font-size: var(--font-body);
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.action-replace {
  background: var(--color-warning);
  color: var(--color-text-inverse);
  border-color: var(--color-warning);
}
.action-delete-source {
  background: var(--color-danger);
  color: var(--color-text-inverse);
  border-color: var(--color-danger);
}

@media (max-width: 40em) {
  .conflict-thumb {
    width: var(--thumb-size-sm);
    height: var(--thumb-size-sm);
  }
  .failure-header {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .failure-date {
    grid-column: 1 / -1;
    justify-self: start;
  }
}
</style>
