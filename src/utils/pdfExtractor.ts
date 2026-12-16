/**
 * 100% Client-Side Local PDF Text Extractor (Zero Backend, Zero External CDN Requests).
 * Lazily loads pdfjs-dist and its locally bundled Web Worker only when the user selects a PDF.
 */

interface PositionedSpan {
  text: string;
  x: number;
  endX: number;
  y: number;
}

const PDF_COLUMN_HEADER_RE =
  /^(?:date\s+opened|open\s+date|opened|date\s+closed|closed\s+date|account\s+type|type\s+of\s+account|loan\s+type|responsibility|account\s+ownership|owner|whose\s+account|ecoa|status|account\s+status|payment\s+status|pay\s+status|condition|terms|account\s+terms|credit\s+limit|high\s+balance|highest\s+balance|high\s+credit|balance|first\s+reported|date\s+reported|last\s+reported|status\s+updated|date\s+updated|last\s+payment|monthly\s+payment|account\s+(?:number|#))$/i;

function mergeRowSpans(spans: PositionedSpan[]): PositionedSpan[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.x - b.x);
  const merged: PositionedSpan[] = [{ ...sorted[0] }];

  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = merged[merged.length - 1];
    const gap = cur.x - prev.endX;
    if (gap <= 16) {
      const sep = gap < 1.2 || prev.text.endsWith('-') ? '' : ' ';
      prev.text = `${prev.text}${sep}${cur.text}`.trim();
      prev.endX = Math.max(prev.endX, cur.endX);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export async function extractTextFromPdfFile(file: File): Promise<string> {
  const [pdfjs, workerModule] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);

  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
  }

  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
  });

  const doc = await loadingTask.promise;
  const pageOutputs: string[] = [];

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();

      const rawSpans: PositionedSpan[] = [];
      for (const item of content.items) {
        if (!('str' in item) || typeof item.str !== 'string') continue;
        const text = item.str.trim();
        if (!text) continue;
        const tx = item.transform;
        const x = typeof tx?.[4] === 'number' ? tx[4] : 0;
        const y = typeof tx?.[5] === 'number' ? tx[5] : 0;
        const width = typeof item.width === 'number' && item.width > 0 ? item.width : text.length * 5;
        rawSpans.push({ text, x, endX: x + width, y });
      }

      // Group spans onto visual rows (top-to-bottom: higher Y is higher on PDF page)
      rawSpans.sort((a, b) => b.y - a.y || a.x - b.x);

      const visualRows: { y: number; cols: PositionedSpan[] }[] = [];
      for (const sp of rawSpans) {
        const lastRow = visualRows[visualRows.length - 1];
        if (lastRow && Math.abs(lastRow.y - sp.y) <= 3.5) {
          lastRow.cols.push(sp);
        } else {
          visualRows.push({ y: sp.y, cols: [sp] });
        }
      }

      const normalizedRows = visualRows.map((r) => ({
        y: r.y,
        cols: mergeRowSpans(r.cols),
      }));

      const pageLines: string[] = [];
      for (let r = 0; r < normalizedRows.length; r++) {
        const row = normalizedRows[r];
        const headerCount = row.cols.filter((c) =>
          PDF_COLUMN_HEADER_RE.test(c.text.replace(/:$/, ''))
        ).length;

        // X-coordinate aligned pairing for multi-column header+value tables (handles blank middle columns!)
        if (
          row.cols.length >= 2 &&
          headerCount >= 2 &&
          r + 1 < normalizedRows.length &&
          Math.abs(row.y - normalizedRows[r + 1].y) <= 26
        ) {
          const valRow = normalizedRows[r + 1];
          const valHeaderCount = valRow.cols.filter((c) =>
            PDF_COLUMN_HEADER_RE.test(c.text.replace(/:$/, ''))
          ).length;

          if (valHeaderCount === 0 && valRow.cols.length >= 1) {
            for (const vCol of valRow.cols) {
              let bestHeader: PositionedSpan | null = null;
              let bestDist = Infinity;
              for (const hCol of row.cols) {
                const dist = Math.abs(vCol.x - hCol.x);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestHeader = hCol;
                }
              }
              if (bestHeader && bestDist <= 55) {
                pageLines.push(`${bestHeader.text.replace(/:$/, '')}: ${vCol.text}`);
              } else {
                pageLines.push(vCol.text);
              }
            }
            r++;
            continue;
          }
        }

        pageLines.push(row.cols.map((c) => c.text).join('\t'));
      }

      pageOutputs.push(pageLines.join('\n'));
    }
  } finally {
    await loadingTask.destroy();
  }

  return pageOutputs.join('\n');
}
