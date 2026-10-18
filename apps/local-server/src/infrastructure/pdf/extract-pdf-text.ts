import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface PdfTextContentItem {
  str: string;
  transform: number[];
  width: number;
}

interface PdfTextContent {
  items: PdfTextContentItem[];
}

interface PdfPageData {
  getTextContent(): Promise<PdfTextContent>;
}

type PdfParseFn = (
  buffer: Buffer,
  options?: { pagerender?: (pageData: PdfPageData) => Promise<string> },
) => Promise<{ text: string }>;

const pdfParse = require('pdf-parse') as PdfParseFn;

interface PositionedItem {
  text: string;
  x: number;
  y: number;
}

/**
 * pdf-parse's default renderer concatenates same-line text fragments with no
 * separator (see its render_page: `text += item.str`), so tightly-packed
 * invoice table cells and label/value pairs come out glued together, e.g.
 * `DATE15-Aug-2026` or `169AM1330-05-202853.655.90...`. Each cell is still a
 * distinct positioned text item though, so we rebuild spacing/columns from
 * item coordinates instead of trusting the flattened string.
 */
const SHARED_HEADER_LABELS: string[][] = [
  ['S No'],
  ['HSN', 'Code', 'HSN Code'],
  ['Product Name'],
  ['Batch No.', 'Batch No'],
  ['Exp.', 'Date', 'Exp. Date'],
  ['MRP', '(Pack)', 'MRP (Pack)'],
  ['Sale', 'Rate'],
  ['Quantity'],
  ['Amount'],
  ['Taxable Amount'],
];

/** Credence-style bills: CGST and SGST are separate columns. */
const HEADER_LABEL_COLUMNS: string[][] = [
  ...SHARED_HEADER_LABELS,
  ['CGST %'],
  ['CGST Amount'],
  ['SGST %'],
  ['SGST Amount'],
  ['Total'],
];

/** Interstate bills print one IGST pair instead of CGST+SGST. Product Name stays at index 2. */
const IGST_HEADER_LABEL_COLUMNS: string[][] = [
  ...SHARED_HEADER_LABELS,
  ['IGST %'],
  ['IGST Amount'],
  ['Total'],
];

const FOOTER_MARKER = /^(total|grand total|amount in words|gst summary|invoice total|for credence)/i;

/**
 * Separator emitted between reconstructed table cells. We already know each
 * cell's column from its x coordinate, so keeping that boundary in the output
 * lets the parser read every field from its own cell instead of re-guessing
 * field boundaries out of a flattened, space-joined line — which is what made
 * an all-digit batch number ("6296") indistinguishable from a stray numeric
 * token. Only geometrically reconstructed table rows contain this character;
 * header/footer lines stay space-joined, so its presence is also the signal
 * that a line can be trusted as column-accurate.
 */
export const TABLE_COLUMN_DELIMITER = '\t';

function findColumnBoundaries(items: PositionedItem[], labels: string[][]): number[] | null {
  const sNoItem = items.find((it) => it.text === 'S No');
  if (!sNoItem) return null;

  const band = items.filter((it) => Math.abs(it.y - sNoItem.y) <= 15);
  const starts: number[] = [];
  for (const group of labels) {
    const match = band.find((it) => group.includes(it.text));
    if (!match) return null;
    starts.push(match.x);
  }
  return starts;
}

function resolveColumnBoundaries(items: PositionedItem[]): number[] | null {
  return findColumnBoundaries(items, HEADER_LABEL_COLUMNS) ?? findColumnBoundaries(items, IGST_HEADER_LABEL_COLUMNS);
}

function assignColumn(x: number, boundaries: number[]): number {
  let col = 0;
  for (let i = 1; i < boundaries.length; i++) {
    const midpoint = (boundaries[i - 1]! + boundaries[i]!) / 2;
    if (x >= midpoint) col = i;
  }
  return col;
}

function joinItemsByLine(items: PositionedItem[]): string[] {
  const rows = new Map<number, PositionedItem[]>();
  for (const item of items) {
    const key = Math.round(item.y * 10) / 10;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key)!.push(item);
  }
  return [...rows.keys()]
    .sort((a, b) => b - a)
    .map((y) =>
      rows
        .get(y)!
        .sort((a, b) => a.x - b.x)
        .map((it) => it.text)
        .join(' '),
    );
}

const PRODUCT_NAME_COLUMN = HEADER_LABEL_COLUMNS.findIndex((labels) => labels.includes('Product Name'));

// Within one wrapped Product Name cell, consecutive lines sit ~9.9pt apart
// (a full line height), or ~5pt from the anchor itself (which is vertically
// centered in its own cell). The blank line separating one row's cell from
// the next row's cell measures ~17pt. 13.5pt cleanly falls between those, so
// it distinguishes "still this row's wrapped name" from "next row's name".
const NAME_LINE_GAP_THRESHOLD = 13.5;

/**
 * Assign each Product Name line to its row by expanding outward from that
 * row's own S-No anchor (up and down), stopping at the first gap bigger than
 * one wrapped line. This only ever looks at a row's own local geometry, so
 * it doesn't matter how close a neighboring row's anchor happens to sit —
 * unlike "assign to the nearest anchor by absolute y-distance", which
 * misattributes a long name's outer lines to a short neighboring row when
 * that neighbor's anchor is nearer in absolute terms.
 */
function assignProductNameLines(nameItems: PositionedItem[], anchors: PositionedItem[]): PositionedItem[][] {
  const remaining = nameItems.slice().sort((a, b) => b.y - a.y);
  const used = new Set<PositionedItem>();
  const result: PositionedItem[][] = anchors.map(() => []);

  anchors.forEach((anchor, rowIndex) => {
    const onAnchor = remaining.find((it) => !used.has(it) && Math.abs(it.y - anchor.y) < 0.5);
    if (onAnchor) {
      result[rowIndex]!.push(onAnchor);
      used.add(onAnchor);
    }

    let frontier = anchor.y;
    for (;;) {
      const next = remaining
        .filter((it) => !used.has(it) && it.y > frontier)
        .sort((a, b) => a.y - b.y)[0];
      if (!next || next.y - frontier > NAME_LINE_GAP_THRESHOLD) break;
      result[rowIndex]!.push(next);
      used.add(next);
      frontier = next.y;
    }

    frontier = anchor.y;
    for (;;) {
      const next = remaining
        .filter((it) => !used.has(it) && it.y < frontier)
        .sort((a, b) => b.y - a.y)[0];
      if (!next || frontier - next.y > NAME_LINE_GAP_THRESHOLD) break;
      result[rowIndex]!.push(next);
      used.add(next);
      frontier = next.y;
    }
  });

  return result;
}

/** Cluster table-body items into rows by S-No anchor, then into columns by x. */
function reconstructTableRows(rowItems: PositionedItem[], boundaries: number[]): string[] {
  const anchors = rowItems
    .filter((it) => assignColumn(it.x, boundaries) === 0 && /^\d{1,4}$/.test(it.text.trim()))
    .sort((a, b) => b.y - a.y);
  if (anchors.length === 0) return [];

  const columns: PositionedItem[][][] = anchors.map(() => boundaries.map(() => []));

  const nameItems = rowItems.filter((it) => assignColumn(it.x, boundaries) === PRODUCT_NAME_COLUMN);
  assignProductNameLines(nameItems, anchors).forEach((items, rowIndex) => {
    columns[rowIndex]![PRODUCT_NAME_COLUMN]!.push(...items);
  });

  function nearestAnchorIndex(y: number): number {
    let nearestIndex = 0;
    let nearestDist = Infinity;
    for (let i = 0; i < anchors.length; i++) {
      const dist = Math.abs(y - anchors[i]!.y);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestIndex = i;
      }
    }
    return nearestIndex;
  }

  for (const item of rowItems) {
    const col = assignColumn(item.x, boundaries);
    if (col === PRODUCT_NAME_COLUMN) continue; // already assigned above
    // Every other column sits on the exact same y as its row's S-No/HSN
    // anchor (it never wraps to another line) — an exact y match is
    // unambiguous and avoids misattributing a field to the neighboring row
    // when two anchors happen to sit close together.
    const exactIndex = anchors.findIndex((a) => Math.abs(a.y - item.y) < 0.5);
    const rowIndex = exactIndex >= 0 ? exactIndex : nearestAnchorIndex(item.y);
    columns[rowIndex]![col]!.push(item);
  }

  // Empty cells are kept (not filtered out) so a row always has one field per
  // header column and position alone identifies the field.
  return columns.map((row) =>
    row
      .map((cellItems) =>
        cellItems
          .slice()
          .sort((a, b) => b.y - a.y || a.x - b.x)
          .map((it) => it.text)
          .join(' ')
          .trim(),
      )
      .join(TABLE_COLUMN_DELIMITER),
  );
}

async function renderPage(pageData: PdfPageData, state: { columnBoundaries: number[] | null }): Promise<string> {
  const content = await pageData.getTextContent();
  const items: PositionedItem[] = content.items
    .map((it) => ({ text: it.str, x: it.transform[4] ?? 0, y: it.transform[5] ?? 0 }))
    .filter((it) => it.text.trim().length > 0);

  if (!state.columnBoundaries) {
    state.columnBoundaries = resolveColumnBoundaries(items);
  }
  if (!state.columnBoundaries) {
    return joinItemsByLine(items).join('\n');
  }

  const sNoItem = items.find((it) => it.text === 'S No');
  const bodyTopLimit = sNoItem ? sNoItem.y - 15 : Infinity;
  const aboveItems = items.filter((it) => it.y >= bodyTopLimit);
  const candidateBody = items.filter((it) => it.y < bodyTopLimit);

  const footerMarker = candidateBody
    .filter((it) => FOOTER_MARKER.test(it.text.trim()))
    .sort((a, b) => b.y - a.y)[0];
  const bodyBottomLimit = footerMarker ? footerMarker.y : -Infinity;

  const rowItems = candidateBody.filter((it) => it.y > bodyBottomLimit);
  const belowItems = candidateBody.filter((it) => it.y <= bodyBottomLimit);

  return [...joinItemsByLine(aboveItems), ...reconstructTableRows(rowItems, state.columnBoundaries), ...joinItemsByLine(belowItems)].join(
    '\n',
  );
}

export async function extractPdfText(buffer: Buffer): Promise<string> {
  const state: { columnBoundaries: number[] | null } = { columnBoundaries: null };
  const result = await pdfParse(buffer, {
    pagerender: (pageData) => renderPage(pageData, state),
  });
  return result.text ?? '';
}
