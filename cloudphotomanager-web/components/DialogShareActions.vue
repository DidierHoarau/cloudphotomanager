<template>
  <dialog open @keydown="onKeydown">
    <article ref="dialogArticle" tabindex="-1">
      <header>
        <a
          href="#close"
          aria-label="Close"
          class="close"
          @click="clickedClose()"
        ></a>
        Share {{ scopeLabel }}
      </header>
      <p class="share-hint">
        <small>
          Read-only public link{{ scope === "folder" ? " to this folder and its sub-folders" : "" }}.
          Anyone with the link can browse and download without an account.
        </small>
      </p>
      <ShareLinksPanel
        mode="scoped"
        :account-id="accountId"
        :scope="scope"
        :scope-id="scopeId"
        :target-name="targetName"
        :is-admin="isAdmin"
      />
      <footer>
        <button class="secondary outline" @click="clickedClose()">Close</button>
      </footer>
    </article>
  </dialog>
</template>

<script>
import { dialogFocusFirst, dialogTrapFocus } from "~~/utils/DialogFocus";

export default {
  props: {
    accountId: {
      type: String,
      required: true,
    },
    scope: {
      type: String,
      required: true,
      validator: (value) => ["folder", "album", "file"].includes(value),
    },
    scopeId: {
      type: String,
      required: true,
    },
    targetName: {
      type: String,
      default: "",
    },
  },
  data() {
    return {
      restoreFocusElement: null,
    };
  },
  computed: {
    isAdmin() {
      return AuthenticationStore().isAdmin;
    },
    scopeLabel() {
      if (this.scope === "album") {
        return this.targetName ? `album "${this.targetName}"` : "album";
      }
      if (this.scope === "file") {
        return this.targetName ? `file "${this.targetName}"` : "file";
      }
      return this.targetName ? `folder "${this.targetName}"` : "folder";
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
  },
};
</script>

<style scoped>
.share-hint {
  margin: 0 0 var(--space-sm) 0;
}
footer {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--space-base);
}
</style>
