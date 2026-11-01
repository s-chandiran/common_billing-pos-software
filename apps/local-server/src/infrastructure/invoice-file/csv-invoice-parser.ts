import { parse } from 'csv-parse/sync';
import { DomainError } from '@retail-pos/domain-core';
import type { ParsedInvoice } from '../pdf/pdf-to-text-parser.js';
import { decodeCsvText } from './detect-invoice-format.js';
import { parseTabularInvoice } from './tabular-invoice-parser.js';

const DELIMITERS = [',', ';', '\t'] as const;

/** Picks the delimiter that appears most in the first non-empty lines, outside quotes. */
function sniffDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '').slice(0, 5);
  const score = new Map<string, number>(DELIMITERS.map((d) => [d, 0]));
  for (const line of lines) {
    let quoted = false;
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      else if (!quoted && score.has(char)) score.set(char, (score.get(char) ?? 0) + 1);
    }
  }
  let best: string = ',';
  let bestScore = 0;
  for (const [delimiter, count] of score) {
    if (count > bestScore) {
      best = delimiter;
      bestScore = count;
    }
  }
  return best;
}

export function parseCsvInvoice(buffer: Buffer): ParsedInvoice {
  const text = decodeCsvText(buffer);
  let rows: string[][];
  try {
    rows = parse(text, {
      delimiter: sniffDelimiter(text),
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      trim: true,
    }) as string[][];
  } catch {
    throw new DomainError('VALIDATION_ERROR', 'Could not read the CSV file. Check that it is a valid comma-separated file.');
  }
  return parseTabularInvoice(rows);
}
