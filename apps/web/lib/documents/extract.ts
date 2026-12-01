import { AppError } from '../errors';

/** Upload formats for project documents. PDF text is read page by page; text files as one page. */
export const DOCUMENT_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
};

/** The text of each page. Scanned PDFs (images only) have no text: say so instead of indexing nothing. */
export async function extractPages(data: ArrayBuffer, contentType: string): Promise<string[]> {
  if (contentType === 'application/pdf') {
    const { extractText } = await import('unpdf');
    let pages: string[];
    try {
      ({ text: pages } = await extractText(new Uint8Array(data), { mergePages: false }));
    } catch {
      throw new AppError('INVALID', 'this PDF could not be read');
    }
    if (!pages.some((p) => p.trim())) throw new AppError('INVALID', 'this PDF has no text (it may be a scan); text recognition is not supported yet');
    return pages;
  }
  if (contentType === 'text/plain' || contentType === 'text/markdown') {
    const text = new TextDecoder().decode(data);
    if (!text.trim()) throw new AppError('INVALID', 'the file is empty');
    return [text];
  }
  throw new AppError('INVALID', `unsupported document type ${contentType}; upload a PDF or a text file`);
}
