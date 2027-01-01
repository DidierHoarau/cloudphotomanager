import { ref } from "vue";
import { describe, expect, it } from "vitest";

import { useGalleryViewer } from "../composables/useGalleryViewer";

const imageA = { id: "a", filename: "a.jpg", mediaType: "image" };
const imageB = { id: "b", filename: "b.jpg", mediaType: "image" };
const unknown = { id: "u", filename: "notes.txt" };

describe("useGalleryViewer", () => {
  it("opens on a file and tracks its position", () => {
    const files = ref([imageA, imageB]);
    const viewer = useGalleryViewer(files);

    viewer.focusGalleryItem(imageB);

    expect(viewer.displayFullScreen.value).toBe(true);
    expect(viewer.positionFocus.value).toBe(1);
    expect(viewer.slideshowMode.value).toBe(false);
    expect(viewer.viewerFiles.value).toEqual([]);
  });

  it("closes when no file is provided or the file is unknown with skipUnknown", () => {
    const files = ref([imageA, unknown]);
    const viewer = useGalleryViewer(files, null, { skipUnknown: true });

    viewer.focusGalleryItem(imageA);
    expect(viewer.displayFullScreen.value).toBe(true);

    viewer.focusGalleryItem(unknown);
    expect(viewer.displayFullScreen.value).toBe(true);

    viewer.focusGalleryItem(null);
    expect(viewer.displayFullScreen.value).toBe(false);
  });

  it("allows unknown files without skipUnknown", () => {
    const files = ref([unknown]);
    const viewer = useGalleryViewer(files);

    viewer.focusGalleryItem(unknown);

    expect(viewer.displayFullScreen.value).toBe(true);
    expect(viewer.positionFocus.value).toBe(0);
  });

  it("starts a slideshow from the selection when present, otherwise all files", () => {
    const files = ref([imageA, unknown, imageB]);
    const selected = ref([imageB]);
    const viewer = useGalleryViewer(files, selected);

    viewer.clickedSlideshow();

    expect(viewer.displayFullScreen.value).toBe(true);
    expect(viewer.slideshowMode.value).toBe(true);
    expect(viewer.viewerFiles.value).toEqual([imageB]);
    expect(viewer.positionFocus.value).toBe(0);

    viewer.closeViewer();
    expect(viewer.displayFullScreen.value).toBe(false);
    expect(viewer.slideshowMode.value).toBe(false);
    expect(viewer.viewerFiles.value).toEqual([]);

    selected.value = [];
    viewer.clickedSlideshow();
    expect(viewer.viewerFiles.value).toEqual([imageA, imageB]);
  });

  it("uses a custom slideshow source and ignores an empty source", () => {
    const files = ref([imageA]);
    const custom = ref([imageB]);
    const viewer = useGalleryViewer(files, null, {
      getSlideshowFiles: () => custom.value,
    });

    viewer.clickedSlideshow();
    expect(viewer.viewerFiles.value).toEqual([imageB]);

    viewer.closeViewer();
    custom.value = [];
    viewer.clickedSlideshow();
    expect(viewer.displayFullScreen.value).toBe(false);
    expect(viewer.slideshowMode.value).toBe(false);
  });
});
