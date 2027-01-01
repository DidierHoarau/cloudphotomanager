export interface FormatDateOptions {
  empty?: string;
  invalid?: string;
  invalidRaw?: boolean;
  dateOnly?: boolean;
  relativeToday?: boolean;
  epochIsEmpty?: boolean;
}

export function formatDate(
  value: unknown,
  options: FormatDateOptions = {},
): string {
  const empty = options.empty ?? "";
  if (value === null || value === undefined || value === "") {
    return empty;
  }
  if (options.epochIsEmpty && (value === 0 || value === "0")) {
    return empty;
  }
  const date = new Date(value as string | number | Date);
  if (Number.isNaN(date.getTime())) {
    if (options.invalidRaw) {
      return String(value);
    }
    return options.invalid ?? empty;
  }
  if (options.dateOnly) {
    return date.toLocaleDateString();
  }
  if (options.relativeToday) {
    const today = new Date();
    if (date.toDateString() === today.toDateString()) {
      return date.toLocaleTimeString();
    }
    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  }
  return date.toLocaleString();
}

export interface FormatSizeOptions {
  empty?: string;
  zeroAsEmpty?: boolean;
}

export function formatSize(
  bytes: unknown,
  options: FormatSizeOptions = {},
): string {
  const empty = options.empty ?? "";
  if (bytes === null || bytes === undefined || bytes === "") {
    return empty;
  }
  const value = typeof bytes === "number" ? bytes : Number(bytes);
  if (!Number.isFinite(value)) {
    return empty;
  }
  if (value === 0) {
    return options.zeroAsEmpty ? empty : "0 B";
  }
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) {
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
