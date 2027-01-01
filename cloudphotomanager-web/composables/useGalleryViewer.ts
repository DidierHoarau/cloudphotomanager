import { ref } from "vue";
import type { Ref } from "vue";
import { FileUtils } from "~~/services/FileUtils";
import { slideshowSourceFiles } from "~~/utils/Slideshow";

export interface GalleryViewerOptions {
  skipUnknown?: boolean;
  getSlideshowFiles?: () => any[];
}

export function useGalleryViewer(
  files: Ref<any[]>,
  selectedFiles?: Ref<any[]> | null,
  options: GalleryViewerOptions = {},
) {
  const displayFullScreen = ref(false);
  const positionFocus = ref(0);
  const viewerFiles = ref<any[]>([]);
  const slideshowMode = ref(false);

  function closeViewer() {
    displayFullScreen.value = false;
    slideshowMode.value = false;
    viewerFiles.value = [];
  }

  function focusGalleryItem(file: any) {
    if (!file) {
      closeViewer();
      return;
    }
    if (options.skipUnknown && FileUtils.getType(file) === "unknown") {
      return;
    }
    slideshowMode.value = false;
    viewerFiles.value = [];
    displayFullScreen.value = true;
    const list = files.value || [];
    positionFocus.value = list.findIndex((entry) => entry.id === file.id);
  }

  function clickedSlideshow() {
    const source = options.getSlideshowFiles
      ? options.getSlideshowFiles() || []
      : slideshowSourceFiles(files.value || [], selectedFiles?.value ?? []);
    if (source.length === 0) {
      return;
    }
    viewerFiles.value = source;
    positionFocus.value = 0;
    slideshowMode.value = true;
    displayFullScreen.value = true;
  }

  return {
    displayFullScreen,
    positionFocus,
    viewerFiles,
    slideshowMode,
    focusGalleryItem,
    clickedSlideshow,
    closeViewer,
  };
}
