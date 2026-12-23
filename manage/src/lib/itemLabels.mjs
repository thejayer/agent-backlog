export function normalizeLabel(value) {
  return String(value || "")
    .trim()
    .replace(/^#/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function itemLabels(item) {
  const labels = Array.isArray(item?.labels) ? item.labels : String(item?.labels || "").split(/[,\n]/);
  return [...new Set(labels.map(normalizeLabel).filter(Boolean))];
}
