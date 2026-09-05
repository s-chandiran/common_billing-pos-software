export function normalizeProductName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function groupProductsByNormalizedName(
  products: Array<{ id: string; name: string }>,
): Map<string, Array<{ id: string; name: string }>> {
  const grouped = new Map<string, Array<{ id: string; name: string }>>();
  for (const product of products) {
    const key = normalizeProductName(product.name);
    const list = grouped.get(key) ?? [];
    list.push(product);
    grouped.set(key, list);
  }
  return grouped;
}
