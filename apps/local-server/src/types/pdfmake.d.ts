// pdfmake ships no bundled TypeScript types for its server-side entry point.
// Minimal ambient typing for the subset we use (PdfPrinter + PDFKit document stream).
declare module 'pdfmake' {
  import type { Readable } from 'node:stream';

  export interface TFontDictionary {
    [fontName: string]: {
      normal: string;
      bold: string;
      italics: string;
      bolditalics: string;
    };
  }

  export interface PdfKitDocument extends Readable {
    end(): void;
  }

  export default class PdfPrinter {
    constructor(fonts: TFontDictionary);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createPdfKitDocument(docDefinition: any, options?: any): PdfKitDocument;
  }
}
