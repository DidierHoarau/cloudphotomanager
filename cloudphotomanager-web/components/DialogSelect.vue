<template>
  <dialog open @keydown="onKeydown">
    <article ref="dialogArticle" tabindex="-1" class="dialog-standard dialog-select">
      <header>
        <a
          href="#close"
          aria-label="Close"
          class="close"
          v-on:click="clickedClose()"
        ></a>
        Selection
      </header>
      <div class="dialog-standard-body">
        <div class="select-mode">
          <label>
            <input v-model="selectionMode" type="radio" value="basic" /> Basic
          </label>
          <label>
            <input v-model="selectionMode" type="radio" value="date" /> Dates
          </label>
          <label>
            <input v-model="selectionMode" type="radio" value="type" /> Type
          </label>
          <label>
            <input v-model="selectionMode" type="radio" value="duplicates" />
            Duplicates
          </label>
        </div>

        <fieldset v-if="selectionMode === 'basic'">
          <legend>Basic</legend>
          <div class="basic-actions">
            <button
              class="secondary outline"
              v-on:click="doActionUnSelectAll()"
            >
              Unselect All
            </button>
            <button class="secondary" v-on:click="doActionSelectAll()">
              Select All
            </button>
          </div>
        </fieldset>

        <fieldset v-if="selectionMode === 'date'">
          <legend>By date</legend>

          <details class="select-shortcuts" open>
            <summary>Year shortcuts</summary>
            <label
              v-for="yearSelection in yearSelections"
              :key="yearSelection.yearKey"
            >
              <input
                v-model="yearSelection.selected"
                type="checkbox"
                @change="onYearSelected(yearSelection)"
              />
              {{ yearSelection.label }} ({{ yearSelection.files.length }} files)
            </label>
          </details>

          <details class="select-shortcuts" open>
            <summary>Month shortcuts</summary>
            <label
              v-for="monthSelection in monthSelections"
              :key="monthSelection.monthKey"
            >
              <input
                v-model="monthSelection.selected"
                type="checkbox"
                @change="onMonthSelected(monthSelection)"
              />
              {{ monthSelection.label }} ({{ monthSelection.files.length }}
              files)
            </label>
          </details>

          <details class="select-dates" open>
            <summary>Dates</summary>
            <label
              v-for="daySelection in daySelections"
              :key="daySelection.dayKey"
            >
              <input
                v-model="daySelection.selected"
                type="checkbox"
                @change="onDaySelected()"
              />
              {{ daySelection.label }} ({{ daySelection.files.length }} files)
            </label>
          </details>
        </fieldset>

        <fieldset v-if="selectionMode === 'type'">
          <legend>By type</legend>
          <label
            v-for="typeSelection in typeSelections"
            :key="typeSelection.type"
          >
            <input
              v-model="typeSelection.selected"
              type="checkbox"
              @change="onTypeSelected()"
            />
            {{ typeSelection.label }} ({{ typeSelection.files.length }} files)
          </label>
        </fieldset>

        <fieldset v-if="selectionMode === 'duplicates'">
          <legend>Known duplicates</legend>
          <p v-if="duplicateSelections.length === 0" class="helper-text">
            No known duplicates in this folder.
          </p>
          <label v-else>
            <input
              v-model="allDuplicatesSelected"
              type="checkbox"
              @change="onAllDuplicatesSelected()"
            />
            Select all which known duplicate
          </label>
        </fieldset>
      </div>

      <footer class="dialog-standard-footer">
        <button v-on:click="doAction()">
          OK ({{ selectedFiles.length }} selected)
        </button>
      </footer>
    </article>
  </dialog>
</template>

<script>
import { FileUtils } from "~~/services/FileUtils";
import { dialogFocusFirst, dialogTrapFocus } from "~~/utils/DialogFocus";

export default {
  props: {
    files: {},
    selectedFiles: Array,
    duplicateCounts: {
      type: Object,
      required: false,
      default: () => ({}),
    },
  },
  data() {
    return {
      selectionMode: "basic",
      daySelections: [],
      monthSelections: [],
      yearSelections: [],
      typeSelections: [],
      duplicateSelections: [],
      allDuplicatesSelected: false,
      restoreFocusElement: null,
    };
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
  async created() {
    const monthLabelFormatter = new Intl.DateTimeFormat(undefined, {
      month: "long",
      year: "numeric",
    });
    const dayMap = new Map();
    const monthMap = new Map();
    const yearMap = new Map();
    const typeMap = new Map();

    for (const file of this.files) {
      const rawDate = new Date(file.dateMedia || file.dateSync || 0);
      const dateValue = Number.isFinite(rawDate.getTime())
        ? rawDate
        : new Date(0);
      const dateString = dateValue.toLocaleDateString();
      const dayKey = dateValue.toISOString().split("T")[0];
      const monthKey = dayKey.slice(0, 7);
      const yearKey = dayKey.slice(0, 4);

      let daySelection = dayMap.get(dayKey);
      if (!daySelection) {
        daySelection = {
          dayKey,
          label: dateString,
          monthKey,
          yearKey,
          files: [],
          selected: false,
        };
        dayMap.set(dayKey, daySelection);
      }
      daySelection.files.push(file);

      let monthSelection = monthMap.get(monthKey);
      if (!monthSelection) {
        monthSelection = {
          monthKey,
          label: monthLabelFormatter.format(dateValue),
          files: [],
          selected: false,
        };
        monthMap.set(monthKey, monthSelection);
      }
      monthSelection.files.push(file);

      let yearSelection = yearMap.get(yearKey);
      if (!yearSelection) {
        yearSelection = {
          yearKey,
          label: yearKey,
          files: [],
          selected: false,
        };
        yearMap.set(yearKey, yearSelection);
      }
      yearSelection.files.push(file);

      const type = this.getType(file);
      let typeSelection = typeMap.get(type);
      if (!typeSelection) {
        typeSelection = {
          type,
          label: this.getTypeLabel(type),
          files: [],
          selected: false,
        };
        typeMap.set(type, typeSelection);
      }
      typeSelection.files.push(file);

      const duplicateCount = Number(this.duplicateCounts[file.id] || 0);
      if (duplicateCount > 1) {
        this.duplicateSelections.push({
          file,
          duplicateCount,
          selected: false,
        });
      }
    }

    this.daySelections = Array.from(dayMap.values());
    this.monthSelections = Array.from(monthMap.values());
    this.yearSelections = Array.from(yearMap.values());
    this.typeSelections = Array.from(typeMap.values());

    this.daySelections.sort((a, b) => b.dayKey.localeCompare(a.dayKey));
    this.monthSelections.sort((a, b) => b.monthKey.localeCompare(a.monthKey));
    this.yearSelections.sort((a, b) => b.yearKey.localeCompare(a.yearKey));
    this.typeSelections.sort((a, b) => a.label.localeCompare(b.label));
    this.duplicateSelections.sort((a, b) => {
      const left = new Date(a.file.dateMedia || a.file.dateSync || 0).getTime();
      const right = new Date(
        b.file.dateMedia || b.file.dateSync || 0,
      ).getTime();
      return right - left;
    });

    this.syncSelectionsFromCurrentSelection();
  },
  methods: {
    getType(file) {
      return FileUtils.getType(file);
    },
    getTypeLabel(type) {
      if (type === "image") return "Images";
      if (type === "imageRaw") return "RAW images";
      if (type === "video") return "Videos";
      return "Other";
    },
    onKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        this.clickedClose();
        return;
      }
      dialogTrapFocus(event, this.$refs.dialogArticle);
    },
    async clickedClose() {
      this.$emit("onDone", {});
    },
    doActionSelectAll() {
      this.setSelectedFiles(this.files);
      this.syncSelectionsFromCurrentSelection();
    },
    doActionUnSelectAll() {
      this.setSelectedFiles([]);
      this.syncSelectionsFromCurrentSelection();
    },
    setSelectedFiles(files) {
      const selectedById = new Map();
      for (const file of files) {
        if (!file || !file.id) continue;
        selectedById.set(file.id, file);
      }
      this.selectedFiles.splice(
        0,
        this.selectedFiles.length,
        ...selectedById.values(),
      );
    },
    onDaySelected() {
      const selected = [];
      for (const daySelection of this.daySelections) {
        if (daySelection.selected) {
          selected.push(...daySelection.files);
        }
      }
      this.setSelectedFiles(selected);
      this.syncDateShortcutsFromDays();
    },
    onMonthSelected(monthSelection) {
      for (const daySelection of this.daySelections) {
        if (daySelection.monthKey === monthSelection.monthKey) {
          daySelection.selected = monthSelection.selected;
        }
      }
      this.onDaySelected();
    },
    onYearSelected(yearSelection) {
      for (const daySelection of this.daySelections) {
        if (daySelection.yearKey === yearSelection.yearKey) {
          daySelection.selected = yearSelection.selected;
        }
      }
      this.onDaySelected();
    },
    onTypeSelected() {
      const selected = [];
      for (const typeSelection of this.typeSelections) {
        if (typeSelection.selected) {
          selected.push(...typeSelection.files);
        }
      }
      this.setSelectedFiles(selected);
    },
    onAllDuplicatesSelected() {
      for (const dup of this.duplicateSelections) {
        dup.selected = this.allDuplicatesSelected;
      }
      this.onDuplicatesSelected();
    },
    onDuplicatesSelected() {
      const selected = this.duplicateSelections
        .filter((selection) => selection.selected)
        .map((selection) => selection.file);
      this.setSelectedFiles(selected);
    },
    syncDateShortcutsFromDays() {
      for (const monthSelection of this.monthSelections) {
        const days = this.daySelections.filter(
          (day) => day.monthKey === monthSelection.monthKey,
        );
        monthSelection.selected =
          days.length > 0 && days.every((day) => day.selected);
      }
      for (const yearSelection of this.yearSelections) {
        const days = this.daySelections.filter(
          (day) => day.yearKey === yearSelection.yearKey,
        );
        yearSelection.selected =
          days.length > 0 && days.every((day) => day.selected);
      }
    },
    syncSelectionsFromCurrentSelection() {
      const selectedIds = new Set(this.selectedFiles.map((file) => file.id));
      for (const daySelection of this.daySelections) {
        daySelection.selected = daySelection.files.every((file) =>
          selectedIds.has(file.id),
        );
      }
      for (const typeSelection of this.typeSelections) {
        typeSelection.selected = typeSelection.files.every((file) =>
          selectedIds.has(file.id),
        );
      }
      for (const duplicateSelection of this.duplicateSelections) {
        duplicateSelection.selected = selectedIds.has(
          duplicateSelection.file.id,
        );
      }
      this.allDuplicatesSelected =
        this.duplicateSelections.length > 0 &&
        this.duplicateSelections.every((d) => d.selected);
      this.syncDateShortcutsFromDays();
    },
    async doAction() {
      this.$emit("onDone", {});
    },
  },
};
</script>

<style scoped>
.dialog-select {
  width: min(70em, 94vw);
}

.select-mode {
  display: flex;
  gap: var(--space-base);
  flex-wrap: wrap;
  margin-bottom: var(--space-md);
}

fieldset {
  margin: 0;
}

.select-shortcuts,
.select-dates {
  border: 1px solid var(--color-neutral-border);
  border-radius: var(--radius-md);
  padding: var(--space-md);
  margin-bottom: var(--space-md);
}

summary {
  cursor: pointer;
  font-weight: 600;
}

label {
  display: block;
  margin-top: var(--space-xs);
}

small {
  opacity: 0.7;
}

.helper-text {
  margin: 0;
  opacity: 0.8;
}

.basic-actions {
  display: flex;
  gap: var(--space-md);
  flex-wrap: wrap;
}
</style>
