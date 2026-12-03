<template>
  <div class="gallery-layout page">
    <div class="gallery-folders-mobile-wrapper">
      <button class="gallery-folders-toggle" @click="openListMenu">
        <span>Folders</span>
        <i :class="menuOpened ? 'bi bi-chevron-up' : 'bi bi-chevron-down'"></i>
      </button>
      <div
        class="gallery-folders"
        :class="{ 'gallery-folders-closed': !menuOpened }"
      >
        <FolderList monitorRoute="true" @onFolderSelected="onFolderSelected" />
      </div>
    </div>
    <div class="gallery-files-actions">
      <button
        v-if="files.length > 0 && authenticationStore.isAdmin"
        class="secondary outline"
        v-on:click="clickedSelect()"
      >
        <i class="bi bi-check2-square"></i> Select...
      </button>
      <kbd v-if="selectedFiles.length > 0"
        >Selected: {{ selectedFiles.length }}</kbd
      >
      <button
        v-if="selectedFiles.length > 0 && authenticationStore.isAdmin"
        class="secondary outline"
        v-on:click="clickedDelete()"
      >
        <i class="bi bi-trash-fill"></i> Trash
      </button>
      <button
        v-if="
          files.length == 0 &&
          folder.children == 0 &&
          folder.parentIndex >= 0 &&
          authenticationStore.isAdmin
        "
        class="secondary outline"
        v-on:click="clickedDeleteFolder()"
      >
        <i class="bi bi-trash-fill"></i> Del. Folder
      </button>
      <button
        v-if="selectedFiles.length > 0 && authenticationStore.isAdmin"
        class="secondary outline"
        :disabled="bulkDownloading"
        v-on:click="clickedDownload()"
      >
        <i class="bi bi-download"></i>
        {{ bulkDownloading ? "Zipping..." : "Download" }}
      </button>
      <button
        v-if="selectedFiles.length > 0 && authenticationStore.isAdmin"
        class="secondary outline"
        v-on:click="clickedMove()"
      >
        <i class="bi bi-arrows-move"></i> Move...
      </button>
      <button
        v-if="selectedFiles.length > 0 && authenticationStore.isAdmin"
        class="secondary outline"
        v-on:click="clickedAddToAlbum()"
      >
        <i class="bi bi-collection"></i> Add to Album...
      </button>
      <button
        v-if="authenticationStore.isAdmin"
        class="secondary outline"
        v-on:click="clickedMore()"
      >
        <i class="bi bi-three-dots"></i> More...
      </button>
      <button
        class="secondary outline"
        :class="{ 'favorites-toggle-active': favoriteOnly }"
        v-on:click="clickedToggleFavoriteOnly()"
        title="Show favorites only"
      >
        <i :class="favoriteOnly ? 'bi bi-star-fill' : 'bi bi-star'"></i>
        Favorites
      </button>
      <button class="secondary outline" v-on:click="clickedOptions()">
        <i class="bi bi-sliders"></i> Options...
      </button>
      <button
        v-if="files.length > 0"
        class="secondary outline"
        v-on:click="clickedSlideshow()"
      >
        <i class="bi bi-play-fill"></i> Slideshow
      </button>
    </div>
    <div class="gallery-outtakes-section" v-if="outtakesCount > 0">
      <label class="outtakes-checkbox">
        <input v-model="showOutakes" type="checkbox" />
        <span>OutTakes ({{ outtakesCount }})</span>
      </label>
    </div>
    <div ref="fileList" class="gallery-file-list">
      <Loading v-if="loading" />
      <template v-else>
        <Gallery
          :files="filterOuttakes(files)"
          :duplicateCounts="duplicateCounts"
          @focusGalleryItem="focusGalleryItem"
          @onFileSelected="onFileSelected"
          :selectedFiles="selectedFiles"
        />
        <div ref="sentinel" class="sentinel"></div>
        <Loading v-if="loadingMore" />
      </template>
    </div>
    <GalleryItemFocus
      v-if="displayFullScreen"
      :galleryFiles="slideshowMode ? viewerFiles : files"
      :initialPosition="positionFocus"
      :selectedFiles="selectedFiles"
      :slideshow="slideshowMode"
      class="gallery-item-focus"
      @onFileClosed="unFocusGalleryItem"
      @onFileSelected="onFileSelected"
    />
    <DialogConfirm
      v-if="activeOperation == 'confirm-delete'"
      title="Move to Trash"
      :message="confirmMessage"
      @onConfirm="executeDelete"
      @onCancel="activeOperation = ''"
    />
    <DialogConfirm
      v-if="activeOperation == 'confirm-delete-folder'"
      title="Delete Folder"
      :message="confirmMessage"
      @onConfirm="executeDeleteFolder"
      @onCancel="activeOperation = ''"
    />
    <DialogMove
      v-if="activeOperation == 'move'"
      :files="selectedFiles"
      @onDone="onOperationDone"
    />
    <DialogSelect
      v-if="activeOperation == 'select'"
      :selectedFiles="selectedFiles"
      :files="files"
      :duplicateCounts="duplicateCounts"
      @onDone="onDialogClosed"
    />
    <DialogAdvanced
      v-if="activeOperation == 'advanced'"
      :selectedFiles="selectedFiles"
      :files="selectedFiles"
      @onDone="onDialogClosed"
    />
    <DialogFolderActions
      v-if="activeOperation == 'folder-actions'"
      :folder="folder"
      @onDone="onFolderActionsDone"
    />
    <DialogGalleryOptions
      v-if="activeOperation == 'options'"
      :includeSubFolders="includeSubFolders"
      :sortOrder="sortOrder"
      @onSave="onOptionsSaved"
      @onClose="activeOperation = ''"
    />
    <DialogAddToAlbum
      v-if="activeOperation == 'add-to-album'"
      :files="selectedFiles"
      @onDone="onAddToAlbumDone"
    />
  </div>
</template>

<script setup>
const authenticationStore = AuthenticationStore();
</script>

<script>
import axios from "axios";
import { find, findIndex, filter } from "lodash";
import Config from "~~/services/Config.ts";
import { AuthService } from "~~/services/AuthService";
import { DuplicateCountService } from "~~/services/DuplicateCountService";
import { handleError, EventBus, EventTypes } from "~~/services/EventBus";
import { FileUtils } from "~~/services/FileUtils";
import { BulkDownloadService } from "~~/services/BulkDownloadService";
import { slideshowSourceFiles } from "~~/utils/Slideshow";
import { localCache, TTL } from "~~/services/LocalCache";
import { MediaUrls } from "~~/services/MediaUrls";

export default {
  data() {
    return {
      folder: {},
      files: [],
      menuOpened: (() => {
        try {
          const saved = localStorage.getItem("galleryFolderListOpen");
          if (saved !== null) return saved === "true";
        } catch (e) {
          /* ignore */
        }
        return true;
      })(),
      serverUrl: "",
      selectedFiles: [],
      _requestSeq: 0,
      currentAccountId: "",
      currentFolderId: "",
      loading: false,
      activeOperation: "",
      displayFullScreen: false,
      positionFocus: 0,
      viewerFiles: [],
      slideshowMode: false,
      showOutakes: false,
      outtakesCount: 0,
      includeSubFolders: false,
      sortOrder: "desc",
      favoriteOnly: false,
      currentPage: 0,
      pageSize: 60,
      hasMore: false,
      loadingMore: false,
      observer: null,
      duplicateCounts: {},
      _onFolderUpdated: null,
      _onFileUpdated: null,
      _onFolderSelected: null,
      _onOperationComplete: null,
      _onFolderCacheUpdated: null,
      confirmMessage: "",
      _pendingDeleteFolderParentId: "",
      bulkDownloading: false,
    };
  },
  async created() {
    this.serverUrl = Config.sync.SERVER_URL;
    try {
      const saved = localStorage.getItem("galleryOptions");
      if (saved) {
        const o = JSON.parse(saved);
        if (typeof o.includeSubFolders === "boolean") {
          this.includeSubFolders = o.includeSubFolders;
        }
        if (o.sortOrder === "asc" || o.sortOrder === "desc") {
          this.sortOrder = o.sortOrder;
        }
        if (typeof o.favoriteOnly === "boolean") {
          this.favoriteOnly = o.favoriteOnly;
        }
      }
    } catch (e) {
      // ignore
    }
    // FolderList.vue triggers ensureLoaded() — no need to duplicate here.
    // We only await it when there's no route target below.
    this._onFolderUpdated = (message) => {
      if (
        message.accountId === this.currentAccountId &&
        message.folderId === this.currentFolderId
      ) {
        this.fetchFiles(message.accountId, message.folderId, true);
      }
    };
    this._onFileUpdated = () => {
      // folder list refreshed by FOLDER_CACHE_UPDATED from server
    };
    this._onFolderSelected = (message) => {
      this.fetchFiles(message.accountId, message.folderId, true);
    };
    this._onFolderCacheUpdated = () => {
      FoldersStore().invalidateCache();
      FoldersStore().ensureLoaded();
    };
    this._onOperationComplete = (message) => {
      if (!this.currentAccountId || !this.currentFolderId) return;
      const affectedFileIds = message?.fileIds || [];
      const operationName = message?.operationName || "";

      // File removal operations: update local array without full refresh
      if (
        (operationName === "fileDelete" ||
          operationName === "folderMove" ||
          operationName === "fileTrash") &&
        affectedFileIds.length > 0
      ) {
        const removedSet = new Set(affectedFileIds);
        this.files = this.files.filter((f) => !removedSet.has(f.id));
        this.selectedFiles = this.selectedFiles.filter(
          (f) => !removedSet.has(f.id),
        );
        this.outtakesCount = this.files.filter((f) => f.isOuttake).length;
        DuplicateCountService.invalidate(
          this.currentAccountId,
          affectedFileIds,
        );
        this.duplicateCounts = Object.fromEntries(
          Object.entries(this.duplicateCounts).filter(
            ([id]) => !removedSet.has(id),
          ),
        );
        // Deleting a file can only lower the duplicate count of the files
        // that were its duplicates, so refetch only those still visible —
        // never the whole page (non-duplicates can never become duplicates).
        const visibleIds = new Set(this.files.map((f) => f.id));
        const stillDuplicateIds = Object.keys(this.duplicateCounts).filter(
          (id) => visibleIds.has(id),
        );
        if (stillDuplicateIds.length > 0) {
          this.refreshDuplicateCounts(stillDuplicateIds);
        }
        return;
      }

      // Filename changes or folder-level sync: silent refresh (no loading flash)
      if (
        operationName === "fileRename" ||
        operationName === "SyncInventorySyncFolder"
      ) {
        this.fetchFilesSilent();
        return;
      }

      // Thumbnail/preview operations: silent refresh only if affected files visible
      const refreshIfVisibleOps = [
        "syncThumbnail",
        "syncThumbnailFromVideoPreview",
        "syncPhotoFromFull",
        "syncVideoFromFull",
      ];
      if (
        refreshIfVisibleOps.includes(operationName) &&
        affectedFileIds.some((id) => this.files.some((f) => f.id === id))
      ) {
        this.fetchFilesSilent();
      }
    };
    EventBus.on(EventTypes.FOLDER_UPDATED, this._onFolderUpdated);
    EventBus.on(EventTypes.FILE_UPDATED, this._onFileUpdated);
    EventBus.on(EventTypes.FOLDER_SELECTED, this._onFolderSelected);
    EventBus.on(EventTypes.FOLDER_CACHE_UPDATED, this._onFolderCacheUpdated);
    EventBus.on(EventTypes.OPERATION_COMPLETE, this._onOperationComplete);
    const route = useRoute();
    if (route.query.accountId && route.query.folderId && route.query.fileId) {
      // Route has explicit target — fetch files immediately
      await this.fetchFiles(route.query.accountId, route.query.folderId);
      this.focusGalleryItem(find(this.files, { id: route.query.fileId }));
    } else if (route.query.accountId && route.query.folderId) {
      // Route has folder — fetch files immediately
      this.fetchFiles(route.query.accountId, route.query.folderId);
    } else {
      // No route target — ensure folders are loaded then navigate to first root
      await FoldersStore().ensureLoaded();
      const firstRoot = FoldersStore().folders.find(
        (f) => f.parentIndex === -1,
      );
      if (firstRoot) {
        useRouter().replace({
          query: { accountId: firstRoot.accountId, folderId: firstRoot.id },
        });
      }
    }
    watch(
      () => useRoute().query.folderId,
      () => {
        if (this.currentFolderId !== useRoute().query.folderId) {
          this.displayFullScreen = false;
          this.slideshowMode = false;
          this.viewerFiles = [];
          this.fetchFiles(
            useRoute().query.accountId,
            useRoute().query.folderId,
          );
        }
      },
    );
    watch(
      () => useRoute().query.fileId,
      () => {
        setTimeout(async () => {
          if (useRoute().query.fileId) {
            if (!this.displayFullScreen) {
              await this.fetchFiles(
                useRoute().query.accountId,
                useRoute().query.folderId,
              );
            }
            this.focusGalleryItem(
              find(this.files, { id: useRoute().query.fileId }),
            );
          } else {
            this.displayFullScreen = false;
            this.slideshowMode = false;
            this.viewerFiles = [];
          }
        }, 500);
      },
    );
  },
  mounted() {
    this.observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0].isIntersecting &&
          this.hasMore &&
          !this.loadingMore &&
          !this.loading
        ) {
          this.loadMoreFiles();
        }
      },
      { threshold: 0.1 },
    );
    this.observeSentinel();
  },
  watch: {
    // The sentinel sits behind <Loading v-if="loading"> and is re-created
    // after each full fetch — observe once when loading finishes instead of
    // on every DOM update.
    loading(to) {
      if (!to) {
        this.$nextTick(() => this.observeSentinel());
      }
    },
  },
  beforeUnmount() {
    if (this.observer) {
      this.observer.disconnect();
    }
    EventBus.off(EventTypes.FOLDER_UPDATED, this._onFolderUpdated);
    EventBus.off(EventTypes.FILE_UPDATED, this._onFileUpdated);
    EventBus.off(EventTypes.FOLDER_SELECTED, this._onFolderSelected);
    EventBus.off(EventTypes.FOLDER_CACHE_UPDATED, this._onFolderCacheUpdated);
    EventBus.off(EventTypes.OPERATION_COMPLETE, this._onOperationComplete);
  },
  methods: {
    observeSentinel() {
      // Observing the same element twice is a no-op, so this is idempotent.
      if (this.observer && this.$refs.sentinel) {
        this.observer.observe(this.$refs.sentinel);
      }
    },
    filterOuttakes(files) {
      if (!this.showOutakes) {
        return filter(files, { isOuttake: false });
      }
      return files;
    },
    _markOuttakes(files) {
      let count = 0;
      for (const file of files) {
        file.isOuttake = file.filename.indexOf("-outtake.") > 0;
        if (file.isOuttake) count++;
      }
      return count;
    },
    /** Build a deterministic cache key for a files-page request. */
    _filesPageKey(accountId, folderId, page, pageSize) {
      return `${accountId}:${folderId}:${this.includeSubFolders}:${this.sortOrder}:${this.favoriteOnly}:${page}:${pageSize}`;
    },
    async _requestFilesPage({ accountId, folderId, page, pageSize }) {
      const serverUrl = Config.sync.SERVER_URL;
      // Compute the cache key before awaiting: the filters it encodes can
      // change while the request is in flight, which would mis-key the entry.
      const pageKey = this._filesPageKey(accountId, folderId, page, pageSize);
      const params = new URLSearchParams({
        includeSubFolders: String(this.includeSubFolders),
        sortOrder: this.sortOrder,
        favoriteOnly: String(this.favoriteOnly),
        page: String(page),
        pageSize: String(pageSize),
      });
      const res = await axios.get(
        `${serverUrl}/accounts/${accountId}/folders/${folderId}/files-recursive?${params}`,
        await AuthService.getAuthHeader(),
      );
      const files = res.data.files || [];
      const total = res.data.total || 0;
      // Persist a copy without signed URLs: they expire after ~1 h while the
      // cache entry lives just as long, so rehydrated pages would show broken
      // images. The caller keeps the fresh URLs for the live UI.
      localCache
        .put("fileMetadata", pageKey, {
          files: MediaUrls.withoutSignedUrlsInFiles(files),
          total,
        })
        .catch(() => {});
      return { files, total };
    },
    scheduleDuplicateCountLoad(newFiles) {
      if (!this.currentAccountId || !newFiles || newFiles.length === 0) {
        return;
      }
      const accountId = this.currentAccountId;
      const idsToFetch = [];
      const cached = {};
      for (const file of newFiles) {
        const cachedCount = DuplicateCountService.getCached(accountId, file.id);
        if (cachedCount === undefined) {
          idsToFetch.push(file.id);
        } else if (cachedCount >= 2) {
          cached[file.id] = cachedCount;
        }
      }
      if (Object.keys(cached).length > 0) {
        this.duplicateCounts = { ...this.duplicateCounts, ...cached };
      }
      if (idsToFetch.length === 0) {
        return;
      }
      DuplicateCountService.request(accountId, idsToFetch).then((counts) => {
        if (this.currentAccountId !== accountId) return;
        if (!counts || Object.keys(counts).length === 0) return;
        this.duplicateCounts = { ...this.duplicateCounts, ...counts };
      });
    },
    refreshDuplicateCounts(fileIds) {
      if (!this.currentAccountId || !fileIds || fileIds.length === 0) return;
      DuplicateCountService.invalidate(this.currentAccountId, fileIds);
      const accountId = this.currentAccountId;
      DuplicateCountService.request(accountId, fileIds).then((counts) => {
        if (this.currentAccountId !== accountId) return;
        // Remove ids that no longer have duplicates, then merge new counts.
        const next = { ...this.duplicateCounts };
        for (const id of fileIds) {
          if (!(id in counts)) delete next[id];
        }
        this.duplicateCounts = { ...next, ...counts };
      });
    },
    async fetchFiles(accountId, folderId, forceLoading = false) {
      const seq = ++this._requestSeq;
      const isFolderChange =
        this.currentAccountId !== accountId ||
        this.currentFolderId !== folderId;
      if (forceLoading || isFolderChange) {
        this.currentAccountId = accountId;
        this.currentFolderId = folderId;
        this.selectedFiles = [];
        this.files = [];
        this.duplicateCounts = {};
        this.currentPage = 0;
        this.hasMore = false;
        this.loading = true;
        this.loadingMore = false;
        if (this.$refs.fileList) {
          this.$refs.fileList.scrollTop = 0;
        }
      }

      // Fire API request immediately — don't block on IndexedDB
      const apiPromise = this._requestFilesPage({
        accountId,
        folderId,
        page: 0,
        pageSize: this.pageSize,
      });

      // Race: hydrate from IDB cache in parallel (instant display if cached)
      if (isFolderChange || forceLoading) {
        const cached = await localCache.get(
          "fileMetadata",
          this._filesPageKey(accountId, folderId, 0, this.pageSize),
          TTL.FILE_METADATA,
        );
        if (cached && seq === this._requestSeq && this.files.length === 0) {
          // Legacy cache entries may still hold signed URLs: strip them.
          const cachedFiles = MediaUrls.withoutSignedUrlsInFiles(cached.files);
          this.outtakesCount = this._markOuttakes(cachedFiles);
          this.files = cachedFiles;
          this.currentPage = 0;
          this.hasMore = cached.total > this.pageSize;
          this.loading = false; // show cached files immediately
          this.scheduleDuplicateCountLoad(cachedFiles);
        }
      }

      // Wait for the API to finish (fresh data overwrites cache)
      try {
        const { files: newFiles, total } = await apiPromise;
        if (seq === this._requestSeq) {
          this.outtakesCount = this._markOuttakes(newFiles);
          this.files = newFiles;
          this.currentPage = 0;
          this.hasMore = total > (this.currentPage + 1) * this.pageSize;
          this.scheduleDuplicateCountLoad(newFiles);
        }
      } catch (err) {
        handleError(err);
      } finally {
        // Only the latest request may clear the loading flags: a stale
        // response must not reset the state of a newer fetch.
        if (seq === this._requestSeq) {
          this.loading = false;
          this.loadingMore = false;
        }
      }
      if (seq === this._requestSeq) {
        this.folder = find(FoldersStore().folders, { id: folderId }) || {};
      }
    },
    async loadMoreFiles() {
      if (!this.hasMore || this.loadingMore || this.loading) {
        return;
      }
      const seq = ++this._requestSeq;
      this.loadingMore = true;
      // Capture the request target so a refresh racing an append cannot
      // rewind currentPage or append to the wrong folder.
      const accountId = this.currentAccountId;
      const folderId = this.currentFolderId;
      const nextPage = this.currentPage + 1;
      try {
        const { files: newFiles, total } = await this._requestFilesPage({
          accountId,
          folderId,
          page: nextPage,
          pageSize: this.pageSize,
        });
        if (seq !== this._requestSeq) return;
        this.outtakesCount += this._markOuttakes(newFiles);
        this.files = [...this.files, ...newFiles];
        this.currentPage = nextPage;
        this.hasMore = total > (nextPage + 1) * this.pageSize;
        this.scheduleDuplicateCountLoad(newFiles);
      } catch (err) {
        handleError(err);
      } finally {
        if (seq === this._requestSeq) {
          this.loadingMore = false;
        }
      }
    },
    async fetchFilesSilent() {
      if (!this.currentAccountId || !this.currentFolderId) return;
      const seq = ++this._requestSeq;
      const accountId = this.currentAccountId;
      const folderId = this.currentFolderId;
      const lastPage = this.currentPage;
      try {
        // The server caps pageSize at 200: fetch the visible pages one by one
        // instead of asking for a growing unlimited page size.
        const newFiles = [];
        let total = 0;
        for (let page = 0; page <= lastPage; page++) {
          const result = await this._requestFilesPage({
            accountId,
            folderId,
            page,
            pageSize: this.pageSize,
          });
          if (seq !== this._requestSeq) return;
          newFiles.push(...result.files);
          total = result.total;
          if (result.files.length < this.pageSize) break;
        }
        this.outtakesCount = this._markOuttakes(newFiles);
        this.files = newFiles;
        this.hasMore = total > newFiles.length;
        this.scheduleDuplicateCountLoad(newFiles);
      } catch (err) {
        handleError(err);
      } finally {
        if (seq === this._requestSeq) {
          this.loading = false;
          this.loadingMore = false;
        }
      }
    },
    async clickedRefresh() {
      await axios
        .put(
          `${Config.sync.SERVER_URL}/accounts/${
            this.currentAccountId
          }/folders/${this.currentFolderId}/sync`,
          {},
          await AuthService.getAuthHeader(),
        )
        .catch(handleError);
      this.fetchFiles(this.currentAccountId, this.currentFolderId, true);
      EventBus.emit(EventTypes.FOLDER_UPDATED, {});
    },
    onFileSelected(file) {
      const selectedIndex = findIndex(this.selectedFiles, { id: file.id });
      if (selectedIndex < 0) {
        this.selectedFiles.push(file);
      } else {
        this.selectedFiles.splice(selectedIndex, 1);
      }
    },
    onFolderSelected(event) {
      useRouter().push({
        query: { accountId: event.folder.accountId, folderId: event.folder.id },
      });
    },
    focusGalleryItem(file) {
      if (!file) {
        this.displayFullScreen = false;
        this.slideshowMode = false;
        this.viewerFiles = [];
        return;
      }
      if (FileUtils.getType(file) === "unknown") {
        return;
      }
      this.slideshowMode = false;
      this.viewerFiles = [];
      this.displayFullScreen = true;
      this.positionFocus = findIndex(this.files, { id: file.id });
    },
    clickedSlideshow() {
      const source = slideshowSourceFiles(this.files, this.selectedFiles);
      if (source.length === 0) {
        return;
      }
      this.viewerFiles = source;
      this.positionFocus = 0;
      this.slideshowMode = true;
      this.displayFullScreen = true;
    },
    unFocusGalleryItem() {
      useRouter().push({
        query: {
          accountId: this.currentAccountId,
          folderId: this.currentFolderId,
        },
      });
      this.displayFullScreen = false;
      this.slideshowMode = false;
      this.viewerFiles = [];
    },
    openListMenu() {
      this.menuOpened = !this.menuOpened;
      try {
        localStorage.setItem("galleryFolderListOpen", String(this.menuOpened));
      } catch (e) {
        /* ignore */
      }
    },
    onDialogClosed(result) {
      this.activeOperation = "";
      if (result && result.status === "invalidated") {
        this.selectedFiles = [];
      }
    },
    onOperationDone() {
      this.selectedFiles = [];
      this.activeOperation = "";
    },
    onFolderActionsDone(result) {
      this.activeOperation = "";
      if (result && result.action === "refresh") {
        this.executeRefresh();
      } else if (result && result.action === "deep-refresh") {
        this.executeDeepRefresh();
      } else if (result && result.action === "rename" && result.newName) {
        this.executeRenameFolder(result.newName);
      }
    },
    clickedMove() {
      this.activeOperation = "move";
    },
    clickedAddToAlbum() {
      this.activeOperation = "add-to-album";
    },
    onAddToAlbumDone() {
      this.activeOperation = "";
      this.selectedFiles = [];
    },
    clickedSelect() {
      this.activeOperation = "select";
    },
    async clickedDownload() {
      if (this.bulkDownloading) return;
      this.bulkDownloading = true;
      try {
        await BulkDownloadService.downloadZip(
          this.currentAccountId,
          this.selectedFiles,
        );
        EventBus.emit(EventTypes.ALERT_MESSAGE, {
          text: "Download started",
        });
      } catch (err) {
        handleError(err);
      } finally {
        this.bulkDownloading = false;
      }
    },
    clickedMore() {
      if (this.selectedFiles.length > 0) {
        this.activeOperation = "advanced";
      } else {
        this.activeOperation = "folder-actions";
      }
    },
    clickedOptions() {
      this.activeOperation = "options";
    },
    /** Persist the current options merged into the saved ones. */
    _persistGalleryOptions() {
      try {
        const saved = localStorage.getItem("galleryOptions");
        const o = saved ? JSON.parse(saved) : {};
        o.includeSubFolders = this.includeSubFolders;
        o.sortOrder = this.sortOrder;
        o.favoriteOnly = this.favoriteOnly;
        localStorage.setItem("galleryOptions", JSON.stringify(o));
      } catch (e) {
        // ignore
      }
    },
    clickedToggleFavoriteOnly() {
      this.favoriteOnly = !this.favoriteOnly;
      this._persistGalleryOptions();
      if (this.currentAccountId && this.currentFolderId) {
        this.fetchFiles(this.currentAccountId, this.currentFolderId, true);
      }
    },
    onOptionsSaved(options) {
      this.includeSubFolders = options.includeSubFolders;
      this.sortOrder = options.sortOrder;
      this._persistGalleryOptions();
      this.activeOperation = "";
      if (this.currentAccountId && this.currentFolderId) {
        this.fetchFiles(this.currentAccountId, this.currentFolderId, true);
      }
    },
    clickedDelete() {
      if (this.selectedFiles.length === 1) {
        this.confirmMessage = `Move the file to Trash? (Restorable for 30 days)\nFile: ${this.selectedFiles[0].filename}`;
      } else {
        this.confirmMessage = `Move the ${this.selectedFiles.length} selected files to Trash? (Restorable for 30 days)`;
      }
      this.activeOperation = "confirm-delete";
    },
    async executeDelete() {
      this.activeOperation = "";
      const fileIdList = this.selectedFiles.map((f) => f.id);
      SyncStore().markFilesAsPending(fileIdList);
      SyncStore().markOperationInProgress();
      await axios
        .post(
          `${Config.sync.SERVER_URL}/accounts/${
            this.currentAccountId
          }/files/batch/operations/fileDelete`,
          {
            fileIdList,
          },
          await AuthService.getAuthHeader(),
        )
        .then(() => {
          this.selectedFiles = [];
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            text: "Moved to Trash",
          });
        })
        .catch((err) => {
          SyncStore().clearFilesAsPending(fileIdList);
          handleError(err);
        });
    },
    clickedDeleteFolder() {
      const parentFolder = FoldersStore().getParentFolder(this.folder);
      if (!parentFolder) return;
      this.confirmMessage = `Delete the current Folder? (Can't be undone!)`;
      this._pendingDeleteFolderParentId = parentFolder.id;
      this.activeOperation = "confirm-delete-folder";
    },
    async executeRefresh() {
      SyncStore().markOperationInProgress();
      await axios
        .put(
          `${Config.sync.SERVER_URL}/accounts/${
            this.currentAccountId
          }/folders/${this.currentFolderId}/sync`,
          {},
          await AuthService.getAuthHeader(),
        )
        .then(() => {
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            text: "Folder refresh queued — running in background",
          });
        })
        .catch(handleError);
      this.fetchFiles(this.currentAccountId, this.currentFolderId, true);
      EventBus.emit(EventTypes.FOLDER_UPDATED, {});
    },
    async executeDeepRefresh() {
      SyncStore().markOperationInProgress();
      await axios
        .put(
          `${Config.sync.SERVER_URL}/accounts/${
            this.currentAccountId
          }/folders/${this.currentFolderId}/deep-sync`,
          {},
          await AuthService.getAuthHeader(),
        )
        .then(() => {
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            text: "Deep refresh queued — running in background",
          });
        })
        .catch(handleError);
      this.fetchFiles(this.currentAccountId, this.currentFolderId, true);
      EventBus.emit(EventTypes.FOLDER_UPDATED, {});
    },
    async executeRenameFolder(newName) {
      if (!this.folder || !this.folder.id) return;
      const parentFolder = FoldersStore().getParentFolder(this.folder);
      const parentFolderId = parentFolder ? parentFolder.id : null;
      this.loading = true;
      SyncStore().markOperationInProgress();
      await axios
        .put(
          `${Config.sync.SERVER_URL}/accounts/${
            this.folder.accountId
          }/folders/${this.folder.id}/operations/rename`,
          { newName },
          await AuthService.getAuthHeader(),
        )
        .then(() => {
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            text: "Folder rename queued — running in background",
          });
          this.onOperationDone({ status: "invalidated" });
          if (parentFolderId) {
            useRouter().push({
              path: "/gallery",
              query: {
                accountId: this.folder.accountId,
                folderId: parentFolderId,
              },
            });
          }
        })
        .catch(handleError)
        .finally(() => {
          this.loading = false;
        });
    },
    async executeDeleteFolder() {
      this.activeOperation = "";
      const parentFolderId = this._pendingDeleteFolderParentId;
      this.loading = true;
      SyncStore().markOperationInProgress();
      await axios
        .delete(
          `${Config.sync.SERVER_URL}/accounts/${
            this.folder.accountId
          }/folders/${this.folder.id}/operations/delete`,
          await AuthService.getAuthHeader(),
        )
        .then((res) => {
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            text: "Folder deleted",
          });
          this.onOperationDone({ status: "invalidated" });
          useRouter().push({
            path: "/gallery",
            query: {
              accountId: this.folder.accountId,
              folderId: parentFolderId,
            },
          });
        })
        .catch(handleError)
        .finally(() => {
          this.loading = false;
        });
    },
  },
};
</script>

<style scoped>
.gallery-files-actions {
  padding-bottom: var(--space-xs);
}
.gallery-files-actions button,
.gallery-files-actions kbd {
  padding: var(--space-xs) var(--space-sm);
  margin-right: var(--space-sm);
  font-size: var(--font-base);
}

.gallery-files-actions kbd {
  height: 2.2em;
}

.favorites-toggle-active {
  color: var(--color-warning);
  border-color: var(--color-warning);
}

@media (min-width: 901px) {
  .gallery-folders-mobile-wrapper {
    display: contents;
  }
  .gallery-folders-toggle {
    display: none;
  }
  .gallery-layout {
    display: grid;
    grid-template-rows: auto auto 1fr;
    grid-template-columns: auto 1fr 1fr;
    column-gap: var(--space-base);
    overflow: hidden;
  }
  .gallery-files-actions {
    padding-top: var(--space-sm);
    grid-row: 1;
    grid-column-start: 2;
    grid-column-end: span 2;
  }
  .gallery-outtakes-section {
    grid-row: 2;
    grid-column-start: 2;
    grid-column-end: span 2;
    padding-top: 0;
  }
  .gallery-file-list {
    overflow: auto;
    grid-row: 3;
    grid-column-start: 2;
    grid-column-end: span 2;
  }
  .gallery-header {
    grid-row: 1;
    grid-column-start: 1;
    grid-column-end: span 2;
  }
  .gallery-folders {
    width: 30vw;
    max-width: 20em;
    overflow: auto;
    height: auto;
    grid-row-start: 1;
    grid-row-end: span 3;
    grid-column: 1;
  }
  .gallery-layout-actions-menu-toggle {
    visibility: hidden;
    font-size: 0px;
    padding: 0px;
    margin: 0px;
  }
}

@media (max-width: 900px) {
  .gallery-layout {
    display: grid;
    grid-template-rows: auto auto auto 1fr;
    grid-template-columns: minmax(0, 1fr);
    column-gap: var(--space-base);
    overflow: hidden;
  }
  .gallery-folders-mobile-wrapper {
    grid-row: 1;
    grid-column: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .gallery-folders-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: var(--space-sm) var(--space-md);
    font-size: var(--font-base);
    font-weight: 600;
    color: var(--color-text);
    cursor: pointer;
    user-select: none;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    opacity: 0.85;
    box-sizing: border-box;
    margin: 0;
    transition:
      opacity 0.2s ease,
      background-color 0.2s ease,
      border-color 0.2s ease;
  }
  .gallery-folders-toggle:hover {
    opacity: 1;
  }
  .gallery-folders-toggle:active {
    opacity: 0.95;
  }
  .gallery-folders-toggle i {
    transition: transform 0.3s ease;
    font-size: 1em;
  }
  .gallery-files-actions {
    padding-top: var(--space-sm);
    grid-row: 2;
    grid-column: 1;
  }
  .gallery-outtakes-section {
    grid-row: 3;
    grid-column: 1;
  }
  .gallery-file-list {
    overflow: auto;
    grid-row: 4;
    grid-column: 1;
  }
  .gallery-folders {
    overflow: auto;
    height: 25vh;
    transition:
      height 0.3s ease,
      opacity 0.3s ease;
    opacity: 1;
  }
  .gallery-folders-closed {
    height: 0px !important;
    opacity: 0;
    overflow: hidden;
  }
}

@media (prefers-color-scheme: dark) {
  .gallery-folders-toggle {
    background-color: var(--color-bg-secondary);
    border-color: var(--color-border);
  }
  .gallery-folders-toggle:hover {
    background-color: var(--color-bg-hover);
  }
  .gallery-folders {
    background-color: var(--color-bg);
    border-right: 1px solid var(--color-border-light);
  }
}
@media (prefers-color-scheme: light) {
  .gallery-folders-toggle {
    background-color: var(--color-bg-secondary);
    border-color: var(--color-border);
  }
  .gallery-folders-toggle:hover {
    background-color: var(--color-bg-hover);
  }
  .gallery-folders {
    background-color: var(--color-bg-secondary);
  }
}
.gallery-item-focus {
  background-color: black;
  position: fixed;
  top: 0em;
  right: 0;
  width: 100vw;
  height: 100vh;
}

.gallery-files-actions kbd {
  margin-right: var(--space-base);
}

.gallery-outtakes-section {
  display: flex;
  align-items: center;
  padding: var(--space-sm) var(--space-sm);
  font-size: var(--font-base);
  opacity: 0.85;
}

.outtakes-checkbox {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  cursor: pointer;
  user-select: none;
}

.outtakes-checkbox input[type="checkbox"] {
  cursor: pointer;
  width: 1em;
  height: 1em;
  margin: 0;
}

.sentinel {
  height: 1px;
  width: 100%;
}
</style>
