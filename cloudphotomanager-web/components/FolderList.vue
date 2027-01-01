<template>
  <div class="folder-component-layout">
    <input
      v-model="folderFilter"
      type="search"
      name="search"
      placeholder="Filter Folder"
      aria-label="Search"
      class="folder-component-layout-filter"
    />
    <Loading v-if="foldersStore.loading" class="folder-component-layout-list" />
    <div v-else class="folder-component-layout-list">
      <template v-for="{ folder, index } in visibleFolders" :key="folder.id">
        <div
          class="folder-layout"
          :class="{ 'source-active': selectedFolderId == folder.id }"
          :ref="'folder-' + folder.id"
        >
          <button
            type="button"
            class="folder-layout-indent"
            :aria-label="
              folder.isCollapsed
                ? `Expand folder ${folder.name}`
                : `Collapse folder ${folder.name}`
            "
            :aria-expanded="!folder.isCollapsed"
            @click.stop="toggleFolderCollapsed(index)"
          >
            <span
              v-if="!folderFilter"
              class="folder-layout-indentation"
              :style="{ width: indentWidth(folder) }"
            ></span>
            <i v-if="folder.children === 0" class="bi bi-images"></i>
            <i v-else-if="folder.isCollapsed" class="bi bi-folder"></i>
            <i v-else class="bi bi-folder2-open"></i>
          </button>
          <button
            type="button"
            class="folder-layout-select"
            :aria-label="`Select folder ${folder.folderpath || folder.name}`"
            @click="selectFolder(folder)"
          >
            <span class="folder-layout-name">
              <span v-if="!folder.isLabel"
                ><i :class="'bi bi-' + folder.icon"></i>&nbsp;</span
              >
              <span v-if="!folderFilter">{{ folder.name }}</span>
              <span v-else>{{ folder.folderpath }}</span>
            </span>
            <span class="folder-layout-count">
              {{ folder.counts }}
            </span>
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
const foldersStore = FoldersStore();
</script>

<script>
import { EventBus, EventTypes } from "~~/services/EventBus";

export default {
  props: {
    accountId: {
      type: String,
      default: null,
    },
  },
  data() {
    return {
      folderFilter: "",
      selectedFolderId: null,
      _folderUpdatedHandler: null,
      _folderCacheUpdatedHandler: null,
      _routeWatcherStop: null,
      _scrollTimer: null,
      _unmounted: false,
    };
  },
  computed: {
    normalizedFilter() {
      return this.folderFilter.toLowerCase().trim();
    },
    /**
     * Pre-filtered list of visible folders. Computed so the filter
     * only re-evaluates when folders, accountId or filter actually change
     * — not on every render cycle.
     */
    visibleFolders() {
      const filter = this.normalizedFilter;
      const accountId = this.accountId;
      const folders = FoldersStore().folders;
      const result = [];
      for (let i = 0; i < folders.length; i++) {
        const folder = folders[i];
        if (accountId && accountId !== folder.accountId) continue;
        if (filter) {
          if (folder.folderpath.toLowerCase().includes(filter)) {
            result.push({ folder, index: i });
          }
          continue;
        }
        if (folder.folderpath === "/" || folder.isVisible) {
          result.push({ folder, index: i });
        }
      }
      return result;
    },
  },
  async created() {
    this._folderUpdatedHandler = () => FoldersStore().ensureLoaded();
    this._folderCacheUpdatedHandler = () => {
      FoldersStore().invalidateCache();
      FoldersStore().ensureLoaded();
    };
    EventBus.on(EventTypes.FOLDER_UPDATED, this._folderUpdatedHandler);
    EventBus.on(
      EventTypes.FOLDER_CACHE_UPDATED,
      this._folderCacheUpdatedHandler,
    );

    await FoldersStore().ensureLoaded();
    const initialFolderId = useRoute().query.folderId;
    if (initialFolderId) {
      this.activateFolder(initialFolderId);
    }

    this._routeWatcherStop = watch(
      () => useRoute().query.folderId,
      (folderId) => {
        this.selectedFolderId = folderId || null;
        if (folderId) {
          FoldersStore().expandToFolder(folderId);
        }
      },
    );
  },
  unmounted() {
    this._unmounted = true;
    if (this._scrollTimer) {
      clearTimeout(this._scrollTimer);
      this._scrollTimer = null;
    }
    if (this._folderUpdatedHandler) {
      EventBus.off(EventTypes.FOLDER_UPDATED, this._folderUpdatedHandler);
    }
    if (this._folderCacheUpdatedHandler) {
      EventBus.off(
        EventTypes.FOLDER_CACHE_UPDATED,
        this._folderCacheUpdatedHandler,
      );
    }
    if (this._routeWatcherStop) {
      this._routeWatcherStop();
    }
  },
  methods: {
    activateFolder(folderId) {
      this.selectedFolderId = folderId;
      FoldersStore().expandToFolder(folderId);
      this.$nextTick(() => {
        if (this._unmounted) return;
        if (this._scrollTimer) {
          clearTimeout(this._scrollTimer);
        }
        this._scrollTimer = setTimeout(() => {
          this._scrollTimer = null;
          if (this._unmounted) return;
          this.scrollToFolder(folderId);
        }, 300);
      });
    },
    scrollToFolder(folderId) {
      const element = this.$refs["folder-" + folderId];
      const el = Array.isArray(element) ? element[0] : element;
      if (el) {
        el.scrollIntoView({ behavior: "smooth" });
      }
    },
    selectFolder(folder) {
      this.$emit("onFolderSelected", { folder });
      this.selectedFolderId = folder.id;
    },
    /** One em per folder level, derived from the path so cached trees work. */
    indentWidth(folder) {
      const path = folder && folder.folderpath ? folder.folderpath : "";
      const slashes = (path.match(/\//g) || []).length;
      return `${Math.max(0, (slashes || 1) - 1)}em`;
    },
    toggleFolderCollapsed(index) {
      FoldersStore().toggleFolderCollapsed(index);
    },
  },
};
</script>

<style scoped>
.folder-component-layout-filter {
  --pico-border-radius: 0rem;
}
.source-active {
  background-color: var(--color-primary-focus-ring);
  border-radius: var(--radius-sm);
}

.folder-component-layout {
  display: grid;
  grid-template-rows: 1.6em 1fr;
  height: 100%;
}

.folder-component-layout-list {
  grid-row: 2;
  overflow-y: auto;
}

.folder-component-layout-filter {
  grid-row: 1;
  font-size: var(--font-xs);
  height: 100%;
}

.folder-layout {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  padding: var(--space-xs) var(--space-sm);
  max-width: 100%;
  text-align: left;
  border-radius: var(--radius-sm);
}
.folder-layout:hover {
  background-color: var(--color-primary-focus-ring);
}
.folder-layout-indent,
.folder-layout-select {
  background: transparent;
  border: none;
  box-shadow: none;
  color: inherit;
  font: inherit;
  margin: 0;
  padding: 0;
  cursor: pointer;
}
.folder-layout-indent {
  display: flex;
  align-items: center;
  padding-right: var(--space-sm);
  width: auto;
}
.folder-layout-indent:focus-visible,
.folder-layout-select:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
  border-radius: var(--radius-sm);
}
.folder-layout-indentation {
  display: inline-block;
  flex: none;
}
.folder-layout-select {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: var(--space-xs);
  width: 100%;
  text-align: left;
}
.folder-layout-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.folder-layout-count {
  opacity: 0.2;
  font-size: var(--font-body);
}
</style>
