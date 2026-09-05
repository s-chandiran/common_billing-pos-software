import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type TextItem = {
  str: string;
  transform: number[];
};

function isTextItem(item: unknown): item is TextItem {
  return Boolean(item && typeof item === 'object' && 'str' in item && 'transform' in item);
}

export async function extractPdfText(file: File): Promise<string> {
  const data = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data }).promise;
  const pages: string[] = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const rows = new Map<number, string[]>();

    for (const item of content.items) {
      if (!isTextItem(item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5] ?? 0);
      const row = rows.get(y) ?? [];
      row.push(item.str);
      rows.set(y, row);
    }

    const lines = [...rows.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, words]) => words.join(' ').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    pages.push(lines.join('\n'));
  }

  return pages.join('\n');
}
