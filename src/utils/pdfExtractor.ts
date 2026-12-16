/**
 * 100% Client-Side Local PDF Text Extractor (Zero Backend, Zero External CDN Requests).
 * Lazily loads pdfjs-dist and its locally bundled Web Worker only when the user selects a PDF.
 */

interface PositionedSpan {
  text: string;
  x: number;
  endX: number;
  y: number;
  fontSize: number;
}

const PDF_COLUMN_HEADER_RE =
  /^(?:account\s+name|name|creditor(?:\s+name|\s+classif(?:ication)?)?|lender|subscriber|credit\s+grantor|account(?:\s+(?:number|#))?|acct\.?\s*(?:no\.?|#)|date\s+opened|open(?:ed)?\s+date|opened|account\s+opened|date\s+closed|closed\s+date|account\s+closed|open\s*\/\s*closed|date\s+paid(?:\s+out)?|effective\s+date|placed\s+for\s+collection|amount\s+placed|account\s+type|type\s+of\s+account|loan\s+type(?:\s*\/\s*terms)?|type|portfolio\s+type|industry|kind\s+of\s+business|responsibility|account\s+ownership|account\s+owner|association\s+to\s+account|owner|whose\s+account|ecoa(?:\s+designator)?|status|current\s+status|account\s+status|payment\s+status|pay\s+status|current\s+mop|condition|date\s+of\s+status|status\s+updated|terms?|term\s+duration|terms\s+frequency|monthly\s+terms|payment\s+frequency|loan\s+terms|account\s+terms|credit\s+limit(?:\s*\/\s*original\s+amount)?|high\s+credit(?:\s*\/\s*credit\s+limit)?|high(?:est)?\s+balance|orig(?:inal)?\s+(?:amount|balance|creditor|charge\s*-?\s*off)|company\s+sold|credit\s+usage|current\s+balance|recent\s+balance|balance(?:\s+updated|\s+amount)?|past\s+due(?:\s+amount)?|max(?:imum)?\s+delinquency(?:\s+rating)?|last\s+max(?:imum)?\s+delinquency|first\s+reported|reported\s+since|date\s+reported|last\s+reported|date\s+updated|verified|date\s+verified|last\s+activity|date\s+of\s+last\s+(?:activity|payment)|date\s+of\s+(?:request|inquiry)|last\s+payment(?:\s+made|\s+date)?|payment\s+received|recent\s+payment|scheduled\s+payment(?:\s+amount)?|payment\s+amount|monthly\s+(?:payment|pay)|months\s+reviewed|pay(?:ment)?\s+history|prior\s+paying\s+history|remarks?|comments?|your\s+statement)$/i;

const STATUS_LIKE_HEADER_RE =
  /^(?:open\s*\/\s*closed|status|current\s+status|account\s+status|payment\s+status|pay\s+status|condition|remarks?|comments?)$/i;

function isFieldHeaderSpan(spanText: string, prevUnpairedHeaderLabel: string | null = null): boolean {
  const trimmed = spanText.trim();
  if (!trimmed) return false;
  const hasColon = trimmed.endsWith(':');
  const clean = trimmed.replace(/:$/, '').trim();
  if (!clean) return false;

  // Colon-qualified labels that are ambiguous without a colon (e.g. "Current: $8,060" vs "Status: Current", "Terms: Monthly")
  if (hasColon && /^(?:current|closed|notes?|paid|date|monthly)$/i.test(clean)) {
    return true;
  }

  // TransUnion short row "Opened | 03/21 | Closed | 03/21 | Verified | 04/21":
  // Bare "Closed" or "Notes" or "Paid" is a header ONLY when NOT acting as the value of a preceding status header
  if (!hasColon && /^(?:closed|notes|paid)$/i.test(clean)) {
    if (prevUnpairedHeaderLabel && STATUS_LIKE_HEADER_RE.test(prevUnpairedHeaderLabel)) {
      return false;
    }
    return true;
  }

  return PDF_COLUMN_HEADER_RE.test(clean);
}

/**
 * Detects a span that is ALREADY a self-contained "FieldHeader: Value" pair (e.g. "Date Closed: 9/20/2019",
 * "Original Chargeoff: $534") so adjacent columns neither merge into one string nor get swallowed as the
 * value of an empty left-column header like "Terms:".
 */
function startsWithKnownFieldKey(spanText: string): boolean {
  const colonIdx = spanText.indexOf(':');
  if (colonIdx <= 0 || colonIdx >= spanText.length - 1) return false;
  const keyPart = spanText.slice(0, colonIdx + 1).trim();
  const valPart = spanText.slice(colonIdx + 1).trim();
  if (!valPart) return false;
  return isFieldHeaderSpan(keyPart, null);
}

function shouldJoinWithoutSpace(prev: PositionedSpan, cur: PositionedSpan, gap: number): boolean {
  const tightThreshold = Math.max(2.0, prev.fontSize * 0.21);
  if (gap < tightThreshold) return true;
  if (prev.text.endsWith('-')) return true;
  // Dates & N/A split around slashes in Chromium/Skia PDF exports (e.g. "03/" + "21", "11/" + "17/" + "2022", "N/" + "A")
  if (prev.text.endsWith('/') && /^(?:\d{1,4}|A\b)/i.test(cur.text)) return true;
  if (cur.text.startsWith('/') && /(?:\d|\bN)$/i.test(prev.text)) return true;
  return false;
}

function cleanupKerningArtifacts(text: string): string {
  return (
    text
      // Collapse date slash gaps: "11/ 17/ 2022" -> "11/17/2022", "03/ 21" -> "03/21"
      .replace(/\b(\d{1,4})\s*\/\s*(\d{1,4})(?:\s*\/\s*(\d{2,4}))?\b/g, (_m, a, b, c) =>
        c ? `${a}/${b}/${c}` : `${a}/${b}`
      )
      .replace(/\bN\s*\/\s*A\b/gi, 'N/A')
  );
}

function mergeRowSpans(spans: PositionedSpan[]): PositionedSpan[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.x - b.x);
  const merged: PositionedSpan[] = [{ ...sorted[0] }];

  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = merged[merged.length - 1];
    const gap = cur.x - prev.endX;
    const maxCellGap = Math.max(15, prev.fontSize * 1.4);
    const colonBoundaryBetweenFields =
      gap >= -3 &&
      ((prev.text.trim().endsWith(':') &&
        (isFieldHeaderSpan(cur.text) || startsWithKnownFieldKey(cur.text))) ||
        (cur.text.trim().endsWith(':') && isFieldHeaderSpan(cur.text) && gap >= 0.5) ||
        (startsWithKnownFieldKey(cur.text) && gap >= 0.5));

    const twoSeparateHeaders =
      colonBoundaryBetweenFields ||
      (gap >= 2.2 &&
        ((isFieldHeaderSpan(prev.text) && isFieldHeaderSpan(cur.text)) ||
          startsWithKnownFieldKey(cur.text) ||
          (startsWithKnownFieldKey(prev.text) && isFieldHeaderSpan(cur.text))));

    if (gap <= maxCellGap && !twoSeparateHeaders) {
      const noSpace = shouldJoinWithoutSpace(prev, cur, gap);
      const sep = noSpace ? '' : ' ';
      prev.text = cleanupKerningArtifacts(`${prev.text}${sep}${cur.text}`.trim());
      prev.endX = Math.max(prev.endX, cur.endX);
      prev.fontSize = Math.max(prev.fontSize, cur.fontSize);
    } else {
      merged.push({ ...cur, text: cleanupKerningArtifacts(cur.text) });
    }
  }
  return merged;
}

export async function extractTextFromPdfBytes(data: Uint8Array): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

  if (typeof window !== 'undefined' && !pdfjs.GlobalWorkerOptions.workerSrc) {
    const workerModule = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
  }

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(data),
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
        // Strip Private-Use Area icon font glyphs (e.g. Experian printable PDF icons before "Account info" / "Payment history")
        const text = item.str.replace(/[\uE000-\uF8FF]/g, '').trim();
        if (!text) continue;
        const tx = item.transform;
        const x = typeof tx?.[4] === 'number' ? tx[4] : 0;
        const y = typeof tx?.[5] === 'number' ? tx[5] : 0;
        const fontSize =
          Array.isArray(tx) && typeof tx[0] === 'number' && typeof tx[1] === 'number'
            ? Math.max(6, Math.hypot(tx[0], tx[1]))
            : 10;
        const width =
          typeof item.width === 'number' && item.width > 0
            ? item.width
            : text.length * (fontSize * 0.52);
        rawSpans.push({ text, x, endX: x + width, y, fontSize });
      }

      // Group spans onto visual rows (top-to-bottom: higher Y is higher on PDF page)
      rawSpans.sort((a, b) => b.y - a.y || a.x - b.x);

      const visualRows: { y: number; cols: PositionedSpan[] }[] = [];
      for (const sp of rawSpans) {
        const lastRow = visualRows[visualRows.length - 1];
        if (lastRow && Math.abs(lastRow.y - sp.y) <= 3.8) {
          lastRow.cols.push(sp);
        } else {
          visualRows.push({ y: sp.y, cols: [sp] });
        }
      }

      const normalizedRows = visualRows.map((r) => ({
        y: r.y,
        cols: mergeRowSpans(r.cols),
      }));

      // Track spans already consumed by vertical header->value pairing from the row above
      const consumed: Set<number>[] = normalizedRows.map(() => new Set<number>());
      const pageLines: string[] = [];

      for (let r = 0; r < normalizedRows.length; r++) {
        const row = normalizedRows[r];

        // Collect candidate rows within 19pt below `row` (covers 8–18pt table rows including intermediate badges like y=592 between y=598 and y=587, while never jumping 24pt+ paragraph breaks into the next tradeline!)
        const belowRowIndices: number[] = [];
        for (let nr = r + 1; nr < normalizedRows.length; nr++) {
          if (row.y - normalizedRows[nr].y > 19) break;
          belowRowIndices.push(nr);
        }

        const findVerticalMatchForCol = (col: PositionedSpan, label: string) => {
          for (const nr of belowRowIndices) {
            const candRow = normalizedRows[nr];
            let bestIdx = -1;
            let bestDist = Infinity;
            for (let vIdx = 0; vIdx < candRow.cols.length; vIdx++) {
              if (consumed[nr].has(vIdx)) continue;
              const vCol = candRow.cols[vIdx];
              if (vCol.x < col.x - 18) continue;
              const dist = Math.abs(vCol.x - col.x);
              if (dist <= 58 && dist < bestDist) {
                bestDist = dist;
                bestIdx = vIdx;
              }
            }
            if (bestIdx >= 0) {
              const vCol = candRow.cols[bestIdx];
              // If the very first X-aligned cell below `col` is ANOTHER header, `col` had a blank value!
              if (isFieldHeaderSpan(vCol.text, label)) {
                return null;
              }
              return { nr, vIdx: bestIdx, vCol, dist: bestDist };
            }
          }
          return null;
        };

        const unpairedHeaders: { colIdx: number; span: PositionedSpan; label: string }[] = [];
        const rowSegments: string[] = [];

        let cIdx = 0;
        while (cIdx < row.cols.length) {
          if (consumed[r].has(cIdx)) {
            cIdx++;
            continue;
          }

          const col = row.cols[cIdx];
          const prevUnpairedLabel =
            unpairedHeaders.length > 0 ? unpairedHeaders[unpairedHeaders.length - 1].label : null;

          if (!isFieldHeaderSpan(col.text, prevUnpairedLabel)) {
            rowSegments.push(col.text);
            cIdx++;
            continue;
          }

          const label = col.text.replace(/:$/, '').trim();
          const vertPeek = findVerticalMatchForCol(col, label);
          const hasDirectVerticalValue = vertPeek !== null && vertPeek.dist <= 14;

          // Find next unconsumed span on the same row
          let nextSameRowIdx = cIdx + 1;
          while (nextSameRowIdx < row.cols.length && consumed[r].has(nextSameRowIdx)) {
            nextSameRowIdx++;
          }
          const rightSpan = nextSameRowIdx < row.cols.length ? row.cols[nextSameRowIdx] : null;
          const horizGap = rightSpan ? rightSpan.x - col.endX : Infinity;
          const hasHeaderAfterRightSpan =
            rightSpan !== null &&
            row.cols
              .slice(nextSameRowIdx + 1)
              .some((later, offset) => !consumed[r].has(nextSameRowIdx + 1 + offset) && isFieldHeaderSpan(later.text, null));
          const preferVerticalOverFarMargin =
            hasDirectVerticalValue &&
            horizGap > 38 &&
            !hasHeaderAfterRightSpan &&
            unpairedHeaders.length >= 1;

          // Pair horizontally if rightSpan is a value (not another header), within normal 2-column distance,
          // and NOT a far-right margin sidebar at the end of a multi-column vertical header row
          if (
            rightSpan &&
            !isFieldHeaderSpan(rightSpan.text, label) &&
            !startsWithKnownFieldKey(rightSpan.text) &&
            horizGap <= 195 &&
            !preferVerticalOverFarMargin
          ) {
            rowSegments.push(`${label}: ${rightSpan.text}`);
            cIdx = nextSameRowIdx + 1;
            continue;
          }

          // Otherwise hold header for vertical X-aligned pairing
          unpairedHeaders.push({ colIdx: cIdx, span: col, label });
          cIdx++;
        }

        if (rowSegments.length > 0) {
          for (const seg of rowSegments) {
            pageLines.push(seg);
          }
        }

        if (unpairedHeaders.length > 0) {
          for (const h of unpairedHeaders) {
            const match = findVerticalMatchForCol(h.span, h.label);
            if (match) {
              consumed[match.nr].add(match.vIdx);
              pageLines.push(`${h.label}: ${match.vCol.text}`);
            } else {
              pageLines.push(`${h.label}:`);
            }
          }
        }
      }

      pageOutputs.push(pageLines.join('\n'));
    }
  } finally {
    await loadingTask.destroy();
  }

  return pageOutputs.join('\n');
}

export async function extractTextFromPdfFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  return extractTextFromPdfBytes(new Uint8Array(buffer));
}
