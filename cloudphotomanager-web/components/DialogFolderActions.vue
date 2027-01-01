<template>
  <dialog open @keydown="onKeydown">
    <article ref="dialogArticle" tabindex="-1">
      <header>
        <a
          href="#close"
          aria-label="Close"
          class="close"
          v-on:click="clickedClose()"
        ></a>
        Folder Actions
      </header>
      <fieldset>
        <legend>Refresh Options</legend>
        <button class="secondary outline" v-on:click="doRefreshFolder()">
          <i class="bi bi-arrow-clockwise"></i> Refresh (Current Folder)
        </button>
        <button class="secondary outline" v-on:click="doDeepRefresh()">
          <i class="bi bi-arrow-repeat"></i> Refresh All (Deep Scan)
        </button>
      </fieldset>
      <fieldset v-if="!isRoot">
        <legend>Rename Folder</legend>
        <div v-if="!renameMode">
          <button class="secondary outline" v-on:click="startRename()">
            <i class="bi bi-pencil"></i> Rename...
          </button>
        </div>
        <div v-else class="rename-form">
          <input
            ref="renameInput"
            v-model="newName"
            type="text"
            placeholder="New folder name"
            v-on:keyup.enter="doRename()"
          />
          <div class="rename-actions">
            <button class="secondary" v-on:click="doRename()">
              <i class="bi bi-check2"></i> Save
            </button>
            <button class="secondary outline" v-on:click="cancelRename()">
              Cancel
            </button>
          </div>
        </div>
      </fieldset>
      <fieldset v-if="folder && folder.accountId && folder.id">
        <legend>Share Links</legend>
        <p class="share-hint">
          <small>
            Read-only link to this folder and its sub-folders. Anyone with the
            link can browse and download without an account.
          </small>
        </p>
        <ShareLinksPanel
          mode="scoped"
          :account-id="folder.accountId"
          scope="folder"
          :scope-id="folder.id"
          :target-name="folder.name || ''"
          :is-admin="isAdmin"
        />
      </fieldset>
      <footer>
        <button class="secondary outline" v-on:click="clickedClose()">
          Close
        </button>
      </footer>
    </article>
  </dialog>
</template>

<script>
import { dialogFocusFirst, dialogTrapFocus } from "~~/utils/DialogFocus";

export default {
  props: {
    folder: {
      type: Object,
      required: true,
      default: () => ({}),
    },
  },
  data() {
    return {
      renameMode: false,
      newName: "",
      restoreFocusElement: null,
    };
  },
  computed: {
    isRoot() {
      return !this.folder || !this.folder.name || this.folder.parentIndex < 0;
    },
    isAdmin() {
      return AuthenticationStore().isAdmin;
    },
  },
  mounted() {
    if (typeof document !== "undefined") {
      this.restoreFocusElement =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    this.$nextTick(() => dialogFocusFirst(this.$refs.dialogArticle));
  },
  beforeUnmount() {
    if (
      this.restoreFocusElement &&
      document.contains(this.restoreFocusElement)
    ) {
      this.restoreFocusElement.focus();
    }
  },
  methods: {
    clickedClose() {
      this.$emit("onDone", {});
    },
    onKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        this.clickedClose();
        return;
      }
      dialogTrapFocus(event, this.$refs.dialogArticle);
    },
    doRefreshFolder() {
      this.$emit("onDone", { action: "refresh" });
    },
    doDeepRefresh() {
      this.$emit("onDone", { action: "deep-refresh" });
    },
    startRename() {
      this.newName = this.folder.name || "";
      this.renameMode = true;
      this.$nextTick(() => {
        if (this.$refs.renameInput) {
          this.$refs.renameInput.focus();
          this.$refs.renameInput.select?.();
        }
      });
    },
    cancelRename() {
      this.renameMode = false;
      this.newName = "";
    },
    doRename() {
      const trimmed = (this.newName || "").trim();
      if (!trimmed || trimmed === this.folder.name) {
        this.cancelRename();
        return;
      }
      if (trimmed.includes("/") || trimmed === "." || trimmed === "..") {
        return;
      }
      this.$emit("onDone", { action: "rename", newName: trimmed });
    },
  },
};
</script>

<style scoped>
fieldset {
  border: none;
  padding: var(--space-xs) 0;
}
button {
  display: block;
  margin-bottom: var(--space-sm);
  width: 100%;
}
.rename-form input {
  width: 100%;
  margin-bottom: var(--space-sm);
}
.rename-actions {
  display: flex;
  gap: var(--space-sm);
}
.rename-actions button {
  flex: 1;
  margin-bottom: 0;
}
footer {
  display: flex;
  gap: var(--space-sm);
  justify-content: flex-end;
  margin-top: var(--space-base);
}
.share-hint {
  margin: 0 0 var(--space-sm) 0;
}
</style>
