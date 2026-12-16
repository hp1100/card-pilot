import { CARD_CATALOG, getIssuerLabel } from '../data/cardCatalog';
import type {
  AmexSlotType,
  AppStorage,
  CardKind,
  CatalogCard,
  IssuerId,
  Language,
  ProfileData,
  UserCard,
} from '../types';
import { findCatalogCardByText, parseBulkPasteLines } from './ruleEngine';

export interface CreditReportParseResult {
  cards: UserCard[];
  skippedNonCardCount: number;
  skippedInquiryCount: number;
  unidentifiedCount: number;
}

const SYNC_PREFIX = 'CP1:';

const EN_MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function isSyncCodeText(rawText: string): boolean {
  return rawText.trim().startsWith(SYNC_PREFIX);
}

/**
 * Detects whether pasted text is a bureau credit report / Credit Karma full-page copy
 * rather than simple "Card Name + Open Date" spreadsheet rows.
 */
export function isLikelyCreditReportDump(rawText: string): boolean {
  const lower = rawText.toLowerCase();
  const reportFieldSignals = [
    /\bdate\s+opened\b/,
    /\baccount\s+type\b/,
    /\bloan\s+type\b/,
    /\btype\s+of\s+account\b/,
    /\bresponsibility\b/,
    /\baccount\s+ownership\b/,
    /\bpayment\s+status\b/,
    /\baccount\s+status\b/,
    /\bpay\s+status\b/,
    /\bhighest\s+balance\b/,
    /\bhigh\s+(?:balance|credit)\b/,
    /\bflexible\s+spending\s+credit\s+card\b/,
    /\brevolving\s+accounts?\b/,
    /\bhard\s+inquiries\b/,
    /\bregular\s+inquiries\b/,
    /\breported\b[\s\S]{0,120}\bopened\b/,
  ];

  const furnisherSignals = [
    /\bjpmcb\b/,
    /\bciticards\b/,
    /\bcbna\b/,
    /\bbk\s+of\s+amer\b/,
    /\bwfbna\b/,
    /\bbarclays\s+bank\s+delaware\b/,
    /\bgs\s+bank\s+usa\b/,
    /\bsyncb\//,
    /\belan\s+financial\b/,
    /\bfia\s+card\b/,
  ];

  let fieldHits = 0;
  for (const re of reportFieldSignals) {
    if (re.test(lower)) fieldHits++;
  }
  let furnisherHits = 0;
  for (const re of furnisherSignals) {
    if (re.test(lower)) furnisherHits++;
  }

  return fieldHits >= 2 || (fieldHits >= 1 && furnisherHits >= 1) || furnisherHits >= 2;
}

function parseFlexibleDate(text: string): string | null {
  const clean = text.trim();
  if (!clean) return null;

  // Month DD, YYYY or Month YYYY
  let m = clean.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})\b/i
  );
  if (m) {
    const mo = EN_MONTHS[m[1].toLowerCase().replace('.', '')];
    const day = Math.min(31, Math.max(1, Number(m[2] || 1)));
    const yr = Number(m[3]);
    if (mo && yr >= 1970 && yr <= 2100) {
      return `${yr}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // YYYY-MM-DD or YYYY/MM/DD
  m = clean.match(/\b(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?\b/);
  if (m) {
    const yr = Number(m[1]);
    const mo = Number(m[2]);
    const day = Number(m[3] || 1);
    if (yr >= 1970 && yr <= 2100 && mo >= 1 && mo <= 12 && day >= 1 && day <= 31) {
      return `${yr}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // MM/DD/YYYY or MM-DD-YYYY or MM/DD/YY
  m = clean.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})\b/);
  if (m) {
    const mo = Number(m[1]);
    const day = Number(m[2]);
    const rawY = Number(m[3]);
    const yr = rawY < 100 ? (rawY >= 70 ? 1900 + rawY : 2000 + rawY) : rawY;
    if (yr >= 1970 && yr <= 2100 && mo >= 1 && mo <= 12 && day >= 1 && day <= 31) {
      return `${yr}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // MM/YYYY or MM-YYYY
  m = clean.match(/\b(\d{1,2})[-/](\d{4})\b/);
  if (m) {
    const mo = Number(m[1]);
    const yr = Number(m[2]);
    if (yr >= 1970 && yr <= 2100 && mo >= 1 && mo <= 12) {
      return `${yr}-${String(mo).padStart(2, '0')}-01`;
    }
  }

  return null;
}

const KNOWN_GRID_HEADERS_RE =
  /^(?:date\s+opened|open\s+date|opened|date\s+closed|closed\s+date|account\s+type|type\s+of\s+account|loan\s+type|responsibility|account\s+ownership|owner|whose\s+account|ecoa|status|account\s+status|payment\s+status|pay\s+status|condition|terms|account\s+terms|credit\s+limit|high\s+balance|highest\s+balance|high\s+credit|balance|first\s+reported|date\s+reported|last\s+reported|status\s+updated|date\s+updated|last\s+payment|monthly\s+payment|account\s+(?:number|#))$/i;

/**
 * Expands 2-row multi-column PDF tables:
 *   Row i:   Date Opened \t Account Type \t Responsibility \t Status
 *   Row i+1: 04/12/2025  \t Credit Card  \t Individual     \t Open
 * into explicit "Header: Value" lines so field-bound dates never mix up with Date Updated / Last Payment.
 */
function normalizeReportLines(rawText: string): string[] {
  const rawLines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const expanded: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const cur = rawLines[i];
    if (cur.includes('\t')) {
      const cols = cur
        .split(/\t+/)
        .map((c) => c.trim().replace(/:$/, ''))
        .filter(Boolean);

      const knownHeaderCount = cols.filter((c) => KNOWN_GRID_HEADERS_RE.test(c)).length;

      // Multi-column header row followed by a multi-column value row
      if (cols.length >= 2 && knownHeaderCount >= 2 && i + 1 < rawLines.length) {
        const nextCols = rawLines[i + 1].split(/\t+/).map((c) => c.trim());
        const nextKnownHeaders = nextCols.filter((c) =>
          KNOWN_GRID_HEADERS_RE.test(c.replace(/:$/, ''))
        ).length;
        if (nextCols.length >= 2 && nextKnownHeaders === 0) {
          const pairCount = Math.min(cols.length, nextCols.length);
          for (let k = 0; k < pairCount; k++) {
            if (cols[k] && nextCols[k]) {
              expanded.push(`${cols[k]}: ${nextCols[k]}`);
            }
          }
          i++;
          continue;
        }
      }

      // Side-by-side "Key: Value \t Key: Value" on a single PDF line
      for (const seg of cur.split(/\t+/)) {
        const cleanSeg = seg.trim();
        if (cleanSeg) expanded.push(cleanSeg);
      }
      continue;
    }

    expanded.push(cur);
  }

  return expanded;
}

interface FurnisherMatch {
  issuer: IssuerId;
  cardOnlyFurnisher: boolean;
  defaultCatalogId?: string;
  cleanLabel: string;
}

const GENERIC_FURNISHER_RULES: {
  pattern: RegExp;
  issuer: IssuerId;
  cardOnly: boolean;
  defaultCatalogId?: string;
  label: string;
}[] = [
  {
    pattern: /^(?:jpmcb(?:\s+card(?:\s+services)?)?|chase\s+card(?:\s+services)?|chase\s+bank(?:\s+usa)?(?:,?\s*n\.?a\.?)?|jpmorgan\s+chase)$/i,
    issuer: 'Chase',
    cardOnly: true,
    label: 'Chase',
  },
  {
    pattern: /^(?:amex|american\s+express|amex\s+centurion)$/i,
    issuer: 'Amex',
    cardOnly: true,
    label: 'Amex',
  },
  {
    pattern: /^(?:citicards(?:\s+cbna)?|citi\s+cards?|cbna|citibank(?:\s*,?\s*n\.?a\.?)?|citi)$/i,
    issuer: 'Citi',
    cardOnly: false,
    label: 'Citi',
  },
  {
    pattern: /^(?:bk\s+of\s+amer|bank\s+of\s+america(?:,?\s*n\.?a\.?)?|boa|fia\s+card(?:\s+services)?)$/i,
    issuer: 'BoA',
    cardOnly: false,
    label: 'BoA',
  },
  {
    pattern: /^(?:capital\s+one(?:\s+bank(?:\s+usa)?(?:,?\s*n\.?a\.?)?)?|cap\s+one)$/i,
    issuer: 'CapitalOne',
    cardOnly: false,
    label: 'Capital One',
  },
  {
    pattern: /^(?:u\.?s\.?\s*bank(?:\s+national\s+association)?|us\s+bank|elan\s+financial(?:\s+services)?)$/i,
    issuer: 'USBank',
    cardOnly: false,
    label: 'U.S. Bank',
  },
  {
    pattern: /^(?:wfbna(?:\s+card)?|wells\s+fargo(?:\s+bank(?:,?\s*n\.?a\.?)?|\s+card\s+services)?)$/i,
    issuer: 'WellsFargo',
    cardOnly: false,
    label: 'Wells Fargo',
  },
  {
    pattern: /^(?:barclays(?:\s+bank(?:\s+delaware)?)?|barclaycard(?:\s+us)?|barclays\s+us)$/i,
    issuer: 'Barclays',
    cardOnly: true,
    label: 'Barclays',
  },
  {
    pattern: /^(?:discover(?:\s+bank|\s+financial(?:\s+services)?|\s+card)?|dfs\s+services)$/i,
    issuer: 'Discover',
    cardOnly: true,
    label: 'Discover',
  },
  {
    pattern: /^(?:cardless|bilt(?:\s+rewards)?|first\s+electronic\s+bank(?:\s*\/?\s*cardless)?|column\s+n\.?a\.?\s*\/?\s*bilt)$/i,
    issuer: 'Bilt',
    cardOnly: true,
    label: 'Bilt (Cardless)',
  },
  {
    pattern: /^(?:apple\s+card|gs\s+bank\s+usa|goldman\s+sachs\s+bank(?:\s+usa)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    defaultCatalogId: 'other-apple-card',
    label: 'Apple Card',
  },
  {
    pattern: /^(?:syncb\/[a-z0-9 &'./-]+|synchrony\s+bank(?:\s*\/[a-z0-9 &'./-]+)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    label: 'Synchrony',
  },
  {
    pattern: /^(?:comenity(?:\s*bank|\s*capital)?(?:\/[a-z0-9 &'./-]+)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    label: 'Comenity',
  },
  {
    pattern: /^(?:td\s+bank(?:\s+usa)?(?:\s*\/\s*target(?:\s*cred)?)?|target\s+nb)$/i,
    issuer: 'Other',
    cardOnly: false,
    label: 'TD Bank',
  },
];

// Non-card lenders that MUST still trigger a block boundary so they never merge into the preceding credit card block
const KNOWN_NON_CARD_LENDER_HEADER_RE =
  /^(?:toyota\s+motor\s+credit|honda\s+finance|american\s+honda\s+finance|ally\s+financial|ford\s+motor\s+credit|gm\s+financial|nissan\s+motor\s+acceptance|bmw\s+financial|tesla\s+finance|vw\s+credit|hyundai\s+capital|capital\s+one\s+auto(?:\s+finance)?|jpmcb\s+auto|jpmcb\s+home\s+lending|chase\s+auto|wfhm|wells\s+fargo\s+home\s+mortgage|wells\s+fargo\s+auto|rocket\s+mortgage|united\s+wholesale\s+mortgage|pennymac|mr\.?\s*cooper|loancare|freedom\s+mortgage|dept\s+of\s+ed(?:\/[a-z0-9 ]+)?|us\s+dept\s+of\s+ed(?:\/[a-z0-9 ]+)?|nelnet|aidvantage|mohela|navient|edfinancial|sallie\s+mae|affirm(?:\s+inc)?|klarna|sofi\s+lending|upstart|lendingclub)$/i;

function extractMaskedAcctFingerprint(raw: string): string {
  const clean = raw.trim().replace(/[\s-]/g, '');
  if (!clean) return '';
  // Extract visible leading BIN digits (e.g. 414720******) and/or trailing last-4 digits (e.g. ******8888)
  const lead = clean.match(/^(\d{4,6})/)?.[1] ?? '';
  const tail = clean.match(/(\d{4})$/)?.[1] ?? '';
  if (!lead && !tail) return '';
  return `${lead}:${tail}`;
}

function areAccountFingerprintsConflicting(fpA: string, fpB: string): boolean {
  if (!fpA || !fpB) return false;
  const [leadA, tailA] = fpA.split(':');
  const [leadB, tailB] = fpB.split(':');
  if (tailA && tailB && tailA !== tailB) return true;
  if (!tailA && !tailB && leadA && leadB && leadA !== leadB) return true;
  return false;
}

function areAccountFingerprintsDefinitelySame(fpA: string, fpB: string): boolean {
  if (!fpA || !fpB) return false;
  const [leadA, tailA] = fpA.split(':');
  const [leadB, tailB] = fpB.split(':');
  if (tailA && tailB && tailA === tailB) return true;
  if (!tailA && !tailB && leadA && leadB && leadA === leadB && leadA.length >= 6) return true;
  return false;
}

function normalizeHeaderTitle(line: string): { cleanTitle: string; inlineMaskedAcct: string } {
  let s = line
    .replace(/^(?:account\s+name|creditor(?:\s+name)?|lender)\s*[:\t]\s*/i, '')
    .trim();

  let inlineMaskedAcct = '';
  const acctTail = s.match(/\s+(?:#|acct\.?\s*#?|account\s*#?|-\s*)([0-9xX*]{4,}[0-9xX*-]*)$/);
  if (acctTail) {
    inlineMaskedAcct = extractMaskedAcctFingerprint(acctTail[1]);
    s = s.slice(0, acctTail.index).trim();
  }

  // Strip trailing masked digits e.g. "JPMCB CARD 414720******"
  const spaceAcct = s.match(/\s+([0-9]{2,}[xX*]{2,}[0-9xX*]*|[xX*]{2,}[0-9]{2,})$/);
  if (spaceAcct) {
    inlineMaskedAcct = inlineMaskedAcct || extractMaskedAcctFingerprint(spaceAcct[1]);
    s = s.slice(0, spaceAcct.index).trim();
  }

  return { cleanTitle: s, inlineMaskedAcct };
}

function matchGenericFurnisher(title: string): FurnisherMatch | null {
  const clean = title.trim();
  if (!clean) return null;
  for (const rule of GENERIC_FURNISHER_RULES) {
    if (rule.pattern.test(clean)) {
      return {
        issuer: rule.issuer,
        cardOnlyFurnisher: rule.cardOnly,
        defaultCatalogId: rule.defaultCatalogId,
        cleanLabel: /^syncb\/|^comenity|^td\s+bank\s+usa\/target/i.test(clean)
          ? clean.toUpperCase()
          : rule.label,
      };
    }
  }
  return null;
}

const EXCLUDED_SECTION_RE =
  /^(?:\d+[.)]\s*)?(?:hard\s+inquiries|regular\s+inquiries|inquiries\s+shared\s+with\s+others|inquiries\s+that\s+may\s+impact|requests\s+viewed\s+by\s+others|soft\s+inquiries|account\s+review\s+inquiries|promotional\s+inquiries|inquiries\s+shared\s+only\s+with\s+you|requests\s+viewed\s+only\s+by\s+you|credit\s+inquiries|inquiries|collections|collection\s+accounts|public\s+records|personal\s+information|names\s+reported|address\s+history|addresses|employment\s+history|employers|consumer\s+statements?)$/i;

const ACCOUNT_SECTION_RE =
  /^(?:\d+[.)]\s*)?(?:revolving\s+accounts?|credit\s+cards?|accounts?|account\s+history|account\s+information|open\s+accounts?|closed\s+accounts?|satisfactory\s+accounts?|other\s+accounts?|tradelines?)(?:\s*\(\d+\))?$/i;

const NON_CARD_SECTION_RE =
  /^(?:\d+[.)]\s*)?(?:installment\s+accounts?|mortgage\s+accounts?|mortgages?|auto\s+loans?|student\s+loans?|real\s+estate\s+accounts?)(?:\s*\(\d+\))?$/i;

const FIELD_LINE_PREFIX_RE =
  /^(?:account\s+(?:number|#|type|status|ownership|terms)|date\s+(?:opened|closed|reported|updated|of\s+last\s+payment|of\s+inquiry)|open(?:ed)?\s+date|opened|closed|status(?:\s+updated)?|payment\s+status|pay\s+status|type\s+of\s+account|loan\s+type|responsibility|owner|whose\s+account|ecoa|terms|credit\s+limit|original\s+amount|high(?:est)?\s+(?:balance|credit)|balance(?:\s+updated)?|monthly\s+payment|last\s+(?:payment|reported)|first\s+reported|on\s+record\s+until|comments?|remarks?|additional\s+information|payment\s+history|condition|address|phone)\b/i;

const PURE_STATUS_OR_NOISE_RE =
  /^(?:open|closed|current|paid|never\s+late|open\/never\s+late\.?|pays?\s+(?:account\s+)?as\s+agreed|paid,?\s*closed|account\s+closed.*|individual(?:\s+account)?|authorized\s+user|joint(?:\s+account)?|revolving(?:\s+account)?|credit\s+card|charge\s+account|flexible\s+spending\s+credit\s+card|installment(?:\s+account)?|mortgage(?:\s+account)?|page\s+\d+(?:\s+of\s+\d+)?|experian|equifax|transunion|annualcreditreport\.com)$/i;

function isStandaloneCreditorCandidate(line: string): boolean {
  if (line.length < 3 || line.length > 72) return false;
  if (line.includes('$') || /^\d/.test(line)) return false;
  if (FIELD_LINE_PREFIX_RE.test(line) || PURE_STATUS_OR_NOISE_RE.test(line)) return false;
  if (EXCLUDED_SECTION_RE.test(line) || ACCOUNT_SECTION_RE.test(line) || NON_CARD_SECTION_RE.test(line)) {
    return false;
  }
  if (parseFlexibleDate(line) && line.length < 22) return false;

  const { cleanTitle } = normalizeHeaderTitle(line);
  if (!cleanTitle) return false;

  if (matchGenericFurnisher(cleanTitle)) return true;
  if (KNOWN_NON_CARD_LENDER_HEADER_RE.test(cleanTitle)) return true;

  // Credit Karma specific card product header (e.g. "Chase Sapphire Preferred", "Capital One Venture X")
  if (!cleanTitle.includes(':')) {
    const cat = findCatalogCardByText(cleanTitle);
    if (cat && cleanTitle.split(/\s+/).length <= 7) return true;
  }

  // All-caps creditor / credit union line e.g. "NAVY FCU", "FIRST TECH FED CU", "PENFED"
  if (/^[A-Z][A-Z0-9 /'&.,-]{2,48}$/.test(cleanTitle) && /[A-Z]{3}/.test(cleanTitle)) {
    // Exclude month grids like "JAN FEB MAR APR MAY JUN" or "OK OK OK OK"
    if (/^(?:(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|OK|ND|NR|\d{2,4})\s*)+$/.test(cleanTitle)) {
      return false;
    }
    return true;
  }

  return false;
}

interface RawTradelineBlock {
  header: string;
  inlineMaskedAcct: string;
  lines: string[];
  bureau: 'EX' | 'EQ' | 'TU' | '';
  sectionHint: 'account' | 'non_card' | 'closed_section';
}

export function parseCreditReportText(rawText: string): CreditReportParseResult {
  const lines = normalizeReportLines(rawText);
  const blocks: RawTradelineBlock[] = [];

  let inExcludedSection = false;
  let sectionHint: 'account' | 'non_card' | 'closed_section' = 'account';
  let currentBureau: 'EX' | 'EQ' | 'TU' | '' = '';
  let current: RawTradelineBlock | null = null;
  let currentHasOpenedDate = false;
  let currentHasAcctNum = false;
  let skippedInquiryCount = 0;

  const flushCurrent = () => {
    if (current && (current.header || current.lines.length > 0)) {
      blocks.push(current);
    }
    current = null;
    currentHasOpenedDate = false;
    currentHasAcctNum = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Bureau section detection for 3-bureau combined reports
    if (/^experian(?:\s+credit\s+report)?$/i.test(line)) {
      currentBureau = 'EX';
      continue;
    }
    if (/^equifax(?:\s+credit\s+report)?$/i.test(line)) {
      currentBureau = 'EQ';
      continue;
    }
    if (/^transunion(?:\s+credit\s+report)?$/i.test(line)) {
      currentBureau = 'TU';
      continue;
    }

    // Major section switches
    if (EXCLUDED_SECTION_RE.test(line)) {
      flushCurrent();
      inExcludedSection = true;
      continue;
    }
    if (NON_CARD_SECTION_RE.test(line)) {
      flushCurrent();
      inExcludedSection = false;
      sectionHint = 'non_card';
      continue;
    }
    if (ACCOUNT_SECTION_RE.test(line)) {
      flushCurrent();
      inExcludedSection = false;
      sectionHint = /^closed\s+accounts?/i.test(line) ? 'closed_section' : 'account';
      continue;
    }

    if (inExcludedSection) {
      if (/\b(?:date\s+of\s+inquiry|inquiry\s+date|inquired\s+on)\b/i.test(line)) {
        skippedInquiryCount++;
      }
      continue;
    }

    // Explicit "Account Name: JPMCB CARD" starts a new block
    if (/^(?:account\s+name|creditor(?:\s+name)?|lender)\s*:/i.test(line)) {
      const { cleanTitle, inlineMaskedAcct } = normalizeHeaderTitle(line);
      if (cleanTitle) {
        if (current && !currentHasOpenedDate && !currentHasAcctNum && current.lines.length === 0) {
          current.header = cleanTitle;
          current.inlineMaskedAcct = current.inlineMaskedAcct || inlineMaskedAcct;
        } else {
          flushCurrent();
          current = {
            header: cleanTitle,
            inlineMaskedAcct,
            lines: [],
            bureau: currentBureau,
            sectionHint,
          };
        }
        continue;
      }
    }

    // Standalone Creditor / Product header
    if (isStandaloneCreditorCandidate(line)) {
      const { cleanTitle, inlineMaskedAcct } = normalizeHeaderTitle(line);
      const isStrongHeader =
        Boolean(matchGenericFurnisher(cleanTitle)) ||
        KNOWN_NON_CARD_LENDER_HEADER_RE.test(cleanTitle) ||
        Boolean(findCatalogCardByText(cleanTitle));

      if (!current) {
        current = {
          header: cleanTitle,
          inlineMaskedAcct,
          lines: [],
          bureau: currentBureau,
          sectionHint,
        };
        continue;
      }

      if (isStrongHeader || currentHasOpenedDate || currentHasAcctNum) {
        flushCurrent();
        current = {
          header: cleanTitle,
          inlineMaskedAcct,
          lines: [],
          bureau: currentBureau,
          sectionHint,
        };
        continue;
      }
    }

    // Invariant guard: if a second Account Number or Date Opened appears inside the same block, split!
    const isAcctNumLine = /^account\s*(?:number|#)\b/i.test(line);
    const isOpenedLine = /^(?:date\s+opened|open(?:ed)?\s+date|opened)\b/i.test(line);

    if (current && ((isAcctNumLine && currentHasAcctNum) || (isOpenedLine && currentHasOpenedDate))) {
      // Check if the last line in current.lines was actually an unrecognized creditor header
      let peeledHeader: string = current.header;
      if (current.lines.length > 0) {
        const tail = current.lines[current.lines.length - 1];
        if (!FIELD_LINE_PREFIX_RE.test(tail) && !tail.includes(':')) {
          peeledHeader = normalizeHeaderTitle(tail).cleanTitle || peeledHeader;
          current.lines.pop();
        }
      }
      flushCurrent();
      current = {
        header: peeledHeader,
        inlineMaskedAcct: '',
        lines: [line],
        bureau: currentBureau,
        sectionHint,
      };
      if (isAcctNumLine) currentHasAcctNum = true;
      if (isOpenedLine && parseFlexibleDate(line)) currentHasOpenedDate = true;
      continue;
    }

    if (current) {
      current.lines.push(line);
      if (isAcctNumLine) currentHasAcctNum = true;
      if (isOpenedLine) {
        if (parseFlexibleDate(line)) {
          currentHasOpenedDate = true;
        } else if (i + 1 < lines.length && parseFlexibleDate(lines[i + 1])) {
          currentHasOpenedDate = true;
        }
      }
    }
  }
  flushCurrent();

  let skippedNonCardCount = 0;
  let unidentifiedCount = 0;

  interface ParsedEntry {
    card: UserCard;
    bureau: 'EX' | 'EQ' | 'TU' | '';
    maskedAcct: string;
  }
  const parsedEntries: ParsedEntry[] = [];

  for (const blk of blocks) {
    const fullText = [blk.header, ...blk.lines].join('\n');

    // Guard 1: Skip inquiry entries that leaked outside an Inquiries heading
    if (
      /\b(?:date\s+of\s+inquiry|inquiry\s+date|inquired\s+on|permissible\s+purpose)\b/i.test(fullText) &&
      !/\b(?:date\s+opened|open(?:ed)?\s+date)\b/i.test(fullText)
    ) {
      skippedInquiryCount++;
      continue;
    }

    // Extract field-bound Date Opened, Date Closed, Masked Account # (RAM-only for 3-bureau dedupe)
    let openedDate: string | null = null;
    let closedDate: string | undefined;
    let isClosed = blk.sectionHint === 'closed_section';
    let isAu = false;
    let maskedAcct = blk.inlineMaskedAcct;

    for (let idx = 0; idx < blk.lines.length; idx++) {
      const l = blk.lines[idx];
      const nextLine = idx + 1 < blk.lines.length ? blk.lines[idx + 1] : '';

      // Masked account number (ephemeral RAM-only fingerprint for 3-bureau dedupe, NEVER stored!)
      if (!maskedAcct && /^account\s*(?:number|#)/i.test(l)) {
        const val = l.replace(/^account\s*(?:number|#)\s*:?\s*/i, '').trim() || nextLine;
        const fp = extractMaskedAcctFingerprint(val);
        if (fp) {
          maskedAcct = fp;
        }
      }

      // Date Opened
      if (!openedDate && /^(?:date\s+opened|open(?:ed)?\s+date|opened|account\s+opened)\b/i.test(l)) {
        const afterLabel = l.replace(
          /^(?:date\s+opened|open(?:ed)?\s+date|opened|account\s+opened)\s*:?\s*/i,
          ''
        );
        openedDate = parseFlexibleDate(afterLabel) ?? parseFlexibleDate(nextLine);
      } else if (!openedDate && /\b(?:date\s+opened|opened)\s*:?\s+/i.test(l)) {
        const m = l.match(/\b(?:date\s+opened|opened)\s*:?\s+([^\t|;]+)/i);
        if (m) openedDate = parseFlexibleDate(m[1]);
      }

      // Date Closed
      if (/^(?:date\s+closed|closed\s+date|account\s+closed)\b/i.test(l)) {
        isClosed = true;
        const afterLabel = l.replace(/^(?:date\s+closed|closed\s+date|account\s+closed)\s*:?\s*/i, '');
        const cd = parseFlexibleDate(afterLabel) ?? parseFlexibleDate(nextLine);
        if (cd) closedDate = cd;
      } else if (/^closed\s*:?\s+(?:[A-Za-z]{3,9}|\d{1,4}[-/])/i.test(l)) {
        const cd = parseFlexibleDate(l.replace(/^closed\s*:?\s+/i, ''));
        if (cd) {
          isClosed = true;
          closedDate = cd;
        }
      }

      // Closed Status
      if (
        /^(?:status|account\s+status|payment\s+status|pay\s+status|condition|comments?|remarks?)\b/i.test(
          l
        )
      ) {
        const statusText = `${l} ${FIELD_LINE_PREFIX_RE.test(nextLine) ? '' : nextLine}`;
        if (
          /\b(?:closed|paid,?\s*closed|paid\s+and\s+closed|closed\s+by\s+(?:consumer|credit\s+grantor)|account\s+closed|canceled|cancelled|inactive)\b/i.test(
            statusText
          )
        ) {
          isClosed = true;
        }
      }
      if (/\b(?:credit\s+card|charge\s+account|revolving)\s*[·•|-]\s*closed\b/i.test(l)) {
        isClosed = true;
      }
      if (/^account\s+closed\s+(?:at\s+consumer'?s\s+request|by\s+consumer|by\s+credit\s+grantor)/i.test(l)) {
        isClosed = true;
      }

      // Authorized User detection
      if (
        /\b(?:authorized\s+user|authorized\s+account|auth(?:orized)?\s+buyer|ecoa\s*:?\s*authorized)\b/i.test(
          l
        )
      ) {
        isAu = true;
      }
      if (/^(?:responsibility|account\s+ownership|owner|whose\s+account)\s*:?\s*$/i.test(l)) {
        if (/\bauthorized\b/i.test(nextLine)) isAu = true;
      }
    }

    if (!openedDate) continue;

    // Guard 2: Strictly filter out non-card accounts (Mortgages, Auto Loans, Student Loans, Installment Loans, Checking, Collections)
    const furnisher = matchGenericFurnisher(blk.header);
    const knownNonCardHeader = KNOWN_NON_CARD_LENDER_HEADER_RE.test(blk.header);

    const hasExplicitNonCardType =
      knownNonCardHeader ||
      /\b(?:auto\s+loan|automobile|auto\s+finance|mortgage|real\s+estate|home\s+equity|heloc|student\s+loan|educational\s+loan|educational|installment(?:\s+account|\s+loan)?|personal\s+loan|unsecured\s+loan|checking|savings|deposit\s+account|lease|collection\s+account|child\s+support|utility|telecommunications)\b/i.test(
        fullText
      ) ||
      /\bterms\s*:?\s*\d{2,3}\s+months?\b/i.test(fullText);

    const hasExplicitCardType =
      /\b(?:credit\s+card|revolving(?:\s+account)?|charge\s+account|flexible\s+spending(?:\s+credit\s+card)?|credit\s+line\s+secured|business\s+credit\s+card)\b/i.test(
        fullText
      );

    if (hasExplicitNonCardType && !hasExplicitCardType) {
      skippedNonCardCount++;
      continue;
    }

    if (blk.sectionHint === 'non_card' && !hasExplicitCardType) {
      skippedNonCardCount++;
      continue;
    }

    // Check if header matches a specific catalog card (when NOT a generic bank furnisher code)
    const specificCatalog = !furnisher
      ? findCatalogCardByText(blk.header)
      : furnisher.defaultCatalogId
      ? CARD_CATALOG.find((c) => c.id === furnisher.defaultCatalogId)
      : undefined;

    if (!hasExplicitCardType && !furnisher?.cardOnlyFurnisher && !specificCatalog) {
      // Multi-product bank (e.g. WELLS FARGO BANK, BANK OF AMERICA, US BANK) without "Credit Card / Revolving" confirmation
      skippedNonCardCount++;
      continue;
    }

    // Determine Amex Charge vs Credit slot from bureau report fields!
    const isAmexChargeOnReport =
      /\b(?:flexible\s+spending(?:\s+credit\s+card)?|charge\s+account)\b/i.test(fullText) ||
      ((furnisher?.issuer === 'Amex' || specificCatalog?.issuer === 'Amex') &&
        /\b(?:account\s+type|type\s+of\s+account)\s*:?\s*open(?:\s+account)?\b/i.test(fullText) &&
        !/\bcredit\s+card\b/i.test(
          fullText.replace(/flexible\s+spending\s+credit\s+card/gi, '')
        ));

    if (specificCatalog) {
      const kind: CardKind = isAu ? 'au' : specificCatalog.kind;
      parsedEntries.push({
        bureau: blk.bureau,
        maskedAcct,
        card: {
          id: crypto.randomUUID(),
          catalogId: specificCatalog.id,
          name: specificCatalog.name,
          issuer: specificCatalog.issuer,
          openedDate,
          kind,
          annualFee: specificCatalog.annualFee,
          amexSlot: specificCatalog.amexSlot,
          reportsToPersonal: isAu ? true : specificCatalog.reportsToPersonal,
          downgradeTo: specificCatalog.downgradeTo,
          closed: isClosed,
          ...(closedDate ? { closedDate } : {}),
        },
      });
      continue;
    }

    // Generic furnisher tradeline -> create unidentified UserCard ready for 1-tap product selection
    const issuer: IssuerId = furnisher?.issuer ?? 'Other';
    const isBiz =
      !isAu && /\b(?:business\s+credit\s+card|commercial\s+card|\bbusiness\b)\b/i.test(fullText);
    const kind: CardKind = isAu ? 'au' : isBiz ? 'business' : 'personal';
    const amexSlot: AmexSlotType | undefined =
      issuer === 'Amex' ? (isAmexChargeOnReport ? 'charge' : 'credit') : undefined;

    const displayName =
      issuer === 'Other'
        ? furnisher?.cleanLabel || blk.header.trim()
        : amexSlot === 'charge'
        ? 'Amex 签账卡 (信报导入)'
        : `${getIssuerLabel(issuer, 'zh')} 信用卡 (信报导入)`;

    unidentifiedCount++;
    parsedEntries.push({
      bureau: blk.bureau,
      maskedAcct,
      card: {
        id: crypto.randomUUID(),
        name: displayName,
        issuer,
        openedDate,
        kind,
        annualFee: 0,
        ...(amexSlot ? { amexSlot } : {}),
        reportsToPersonal: true,
        downgradeTo: '选定具体卡种后自动匹配免年费降级路径',
        closed: isClosed,
        ...(closedDate ? { closedDate } : {}),
        unidentified: true,
      },
    });
  }

  // Deduplicate 3-bureau combined reports (EX + EQ + TU reporting the exact same tradeline)
  // while preserving same-day double-dips (MDD) within the SAME bureau!
  const dedupedCards: UserCard[] = [];
  const metaList: { bureau: string; maskedAcct: string; card: UserCard }[] = [];

  for (const entry of parsedEntries) {
    const entryMonth = entry.card.openedDate.slice(0, 7);
    const dupIdx = metaList.findIndex((prev) => {
      if (prev.card.issuer !== entry.card.issuer) return false;
      if (prev.card.kind !== entry.card.kind) return false;

      const prevMonth = prev.card.openedDate.slice(0, 7);
      const sameDateOrMonth =
        prev.card.openedDate === entry.card.openedDate ||
        ((prev.card.openedDate.endsWith('-01') || entry.card.openedDate.endsWith('-01')) &&
          prevMonth === entryMonth);

      if (!sameDateOrMonth) return false;

      // Provably distinct account numbers (e.g. MDD 414720XXXXXX1111 vs 414720XXXXXX2222) -> keep both!
      if (areAccountFingerprintsConflicting(prev.maskedAcct, entry.maskedAcct)) {
        return false;
      }
      // Identical visible account digits -> duplicate across bureaus
      if (areAccountFingerprintsDefinitelySame(prev.maskedAcct, entry.maskedAcct)) {
        return true;
      }
      // Different bureau sections (e.g. Experian 414720****** vs Equifax ******8888 vs TransUnion) -> same card across bureaus
      if (prev.bureau && entry.bureau && prev.bureau !== entry.bureau) {
        return true;
      }
      return false;
    });

    if (dupIdx >= 0) {
      const existing = dedupedCards[dupIdx];
      // Prefer more specific day over '-01' month-only date
      if (existing.openedDate.endsWith('-01') && !entry.card.openedDate.endsWith('-01')) {
        existing.openedDate = entry.card.openedDate;
      }
      existing.closed = Boolean(existing.closed || entry.card.closed);
      existing.closedDate = existing.closedDate ?? entry.card.closedDate;
      if (existing.unidentified) {
        unidentifiedCount = Math.max(0, unidentifiedCount - 1);
      }
    } else {
      metaList.push(entry);
      dedupedCards.push(entry.card);
    }
  }

  return {
    cards: dedupedCards,
    skippedNonCardCount,
    skippedInquiryCount,
    unidentifiedCount: dedupedCards.filter((c) => c.unidentified).length,
  };
}

/**
 * Unified smart text importer: routes CP1 sync codes, full credit report dumps,
 * or spreadsheet/Notion "Card + Date" lines automatically.
 */
export function smartParseImportText(rawText: string):
  | { mode: 'sync'; store: AppStorage }
  | { mode: 'credit_report'; result: CreditReportParseResult }
  | { mode: 'bulk_lines'; cards: UserCard[] } {
  const trimmed = rawText.trim();
  if (isSyncCodeText(trimmed)) {
    const store = decodeSyncCode(trimmed);
    if (store) return { mode: 'sync', store };
  }

  if (isLikelyCreditReportDump(trimmed)) {
    const result = parseCreditReportText(trimmed);
    if (result.cards.length > 0) {
      return { mode: 'credit_report', result };
    }
  }

  return { mode: 'bulk_lines', cards: parseBulkPasteLines(trimmed) };
}

/**
 * 1-tap upgrade of a generic credit-report tradeline (e.g. JPMCB CARD / AMEX)
 * to a specific catalog card while preserving open date, closed status, and AU responsibility.
 */
export function upgradeUnidentifiedCard(card: UserCard, catalog: CatalogCard): UserCard {
  const keepAu = card.kind === 'au';
  return {
    ...card,
    catalogId: catalog.id,
    name: catalog.name,
    issuer: catalog.issuer,
    kind: keepAu ? 'au' : catalog.kind,
    annualFee: catalog.annualFee,
    amexSlot: catalog.amexSlot,
    reportsToPersonal: keepAu ? true : catalog.reportsToPersonal,
    downgradeTo: catalog.downgradeTo,
    unidentified: false,
  };
}

// ================= COMPACT CROSS-DEVICE / WEBVIEW SYNC CODE (CP1:...) =================
// Flag bitmask: 1=closed, 2=business, 4=au, 8=reportsToPersonal, 16=unidentified, 32=amexCharge
type CompactCatalogTuple = [1, string, string, number, number?, string?];
type CompactCustomTuple = [0, string, IssuerId, string, number, number, string?];
type CompactCardTuple = CompactCatalogTuple | CompactCustomTuple;

interface CompactProfile {
  s: string; // state
  b: 0 | 1; // hasBoaRelationship
  a: 0 | 1; // excludeAuFrom524
  c: CompactCardTuple[];
}

interface CompactSyncPayload {
  p: 'P1' | 'P2';
  1: CompactProfile;
  2: CompactProfile;
}

function packCard(card: UserCard): CompactCardTuple {
  const flags =
    (card.closed ? 1 : 0) |
    (card.kind === 'business' ? 2 : 0) |
    (card.kind === 'au' ? 4 : 0) |
    (card.reportsToPersonal ? 8 : 0) |
    (card.unidentified ? 16 : 0) |
    (card.amexSlot === 'charge' ? 32 : 0);

  if (card.catalogId && !card.unidentified) {
    const cat = CARD_CATALOG.find((c) => c.id === card.catalogId);
    // If name was customized (e.g. arrow PC "BoA Alaska -> BoA 123"), store as custom tuple to preserve full name
    if (cat && (card.name === cat.name || card.name === cat.nameEn)) {
      const customFee = card.annualFee !== cat.annualFee ? card.annualFee : undefined;
      if (card.closedDate) {
        return [1, card.catalogId, card.openedDate, flags, customFee ?? cat.annualFee, card.closedDate];
      }
      if (customFee !== undefined) {
        return [1, card.catalogId, card.openedDate, flags, customFee];
      }
      return [1, card.catalogId, card.openedDate, flags];
    }
  }

  return card.closedDate
    ? [0, card.name, card.issuer, card.openedDate, flags, card.annualFee, card.closedDate]
    : [0, card.name, card.issuer, card.openedDate, flags, card.annualFee];
}

function unpackCard(t: CompactCardTuple): UserCard | null {
  if (!Array.isArray(t) || (t[0] !== 0 && t[0] !== 1)) return null;

  if (t[0] === 1) {
    const [, catalogId, openedDate, flags, customFee, closedDate] = t;
    const cat = CARD_CATALOG.find((c) => c.id === catalogId);
    if (!cat || typeof openedDate !== 'string') return null;
    const kind: CardKind = flags & 4 ? 'au' : flags & 2 ? 'business' : 'personal';
    return {
      id: crypto.randomUUID(),
      catalogId: cat.id,
      name: cat.name,
      issuer: cat.issuer,
      openedDate,
      kind,
      annualFee: typeof customFee === 'number' ? customFee : cat.annualFee,
      amexSlot: cat.amexSlot,
      reportsToPersonal: Boolean(flags & 8),
      downgradeTo: cat.downgradeTo,
      closed: Boolean(flags & 1),
      ...(closedDate ? { closedDate } : {}),
    };
  }

  const [, name, issuer, openedDate, flags, annualFee, closedDate] = t;
  if (typeof name !== 'string' || typeof openedDate !== 'string') return null;
  const kind: CardKind = flags & 4 ? 'au' : flags & 2 ? 'business' : 'personal';
  const unidentified = Boolean(flags & 16);
  const amexSlot: AmexSlotType | undefined =
    issuer === 'Amex' ? (flags & 32 ? 'charge' : 'credit') : undefined;
  const cat = !unidentified ? findCatalogCardByText(name) : undefined;

  return {
    id: crypto.randomUUID(),
    ...(cat ? { catalogId: cat.id } : {}),
    name,
    issuer: issuer || 'Other',
    openedDate,
    kind,
    annualFee: typeof annualFee === 'number' ? annualFee : 0,
    ...(amexSlot ? { amexSlot } : cat?.amexSlot ? { amexSlot: cat.amexSlot } : {}),
    reportsToPersonal: Boolean(flags & 8),
    downgradeTo: cat?.downgradeTo ?? '查看同系列无年费转卡选项',
    closed: Boolean(flags & 1),
    ...(closedDate ? { closedDate } : {}),
    ...(unidentified ? { unidentified: true } : {}),
  };
}

function packProfile(p: ProfileData): CompactProfile {
  return {
    s: p.state || 'CA',
    b: p.hasBoaRelationship ? 1 : 0,
    a: p.excludeAuFrom524 ? 1 : 0,
    c: p.cards.map(packCard),
  };
}

function unpackProfile(cp: CompactProfile): ProfileData | null {
  if (!cp || typeof cp !== 'object' || !Array.isArray(cp.c)) return null;
  const cards: UserCard[] = [];
  for (const item of cp.c) {
    const c = unpackCard(item);
    if (c) cards.push(c);
  }
  return {
    state: typeof cp.s === 'string' && cp.s.length === 2 ? cp.s : 'CA',
    hasBoaRelationship: Boolean(cp.b),
    excludeAuFrom524: Boolean(cp.a),
    cards,
  };
}

function utf8ToBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUtf8(b64url: string): string {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeSyncCode(store: AppStorage): string {
  const payload: CompactSyncPayload = {
    p: store.activePlayer === 'P2' ? 'P2' : 'P1',
    1: packProfile(store.P1),
    2: packProfile(store.P2),
  };
  return `${SYNC_PREFIX}${utf8ToBase64Url(JSON.stringify(payload))}`;
}

export function decodeSyncCode(rawCode: string): AppStorage | null {
  try {
    const trimmed = rawCode.trim();
    if (!trimmed.startsWith(SYNC_PREFIX)) return null;
    const json = base64UrlToUtf8(trimmed.slice(SYNC_PREFIX.length).trim());
    const parsed = JSON.parse(json) as CompactSyncPayload;
    const p1 = unpackProfile(parsed[1]);
    const p2 = unpackProfile(parsed[2]);
    if (!p1 || !p2) return null;
    return {
      activePlayer: parsed.p === 'P2' ? 'P2' : 'P1',
      P1: p1,
      P2: p2,
    };
  } catch {
    return null;
  }
}

export function formatReportImportSummary(
  res: CreditReportParseResult,
  lang: Language
): string {
  const en = lang === 'en';
  const closedCount = res.cards.filter((c) => c.closed).length;
  const auCount = res.cards.filter((c) => c.kind === 'au').length;
  const skippedTotal = res.skippedNonCardCount + res.skippedInquiryCount;

  if (en) {
    const parts: string[] = [`Imported ${res.cards.length} credit card${res.cards.length === 1 ? '' : 's'}`];
    const sub: string[] = [];
    if (closedCount > 0) sub.push(`${closedCount} closed`);
    if (auCount > 0) sub.push(`${auCount} AU`);
    if (sub.length > 0) parts[0] += ` (${sub.join(', ')})`;
    if (skippedTotal > 0) parts.push(`auto-skipped ${skippedTotal} non-card loan/HP item${skippedTotal === 1 ? '' : 's'}`);
    if (res.unidentifiedCount > 0) {
      parts.push(`tap "Pick Card" on ${res.unidentifiedCount} generic bank line${res.unidentifiedCount === 1 ? '' : 's'} for exact annual fees & family rules`);
    }
    return parts.join(' · ');
  }

  const parts: string[] = [`已从信报导入 ${res.cards.length} 张信用卡`];
  const sub: string[] = [];
  if (closedCount > 0) sub.push(`${closedCount} 张已关`);
  if (auCount > 0) sub.push(`${auCount} 张副卡`);
  if (sub.length > 0) parts[0] += `（含 ${sub.join('、')}）`;
  if (skippedTotal > 0) parts.push(`已自动过滤 ${skippedTotal} 项车贷/房贷/HP`);
  if (res.unidentifiedCount > 0) {
    parts.push(`5/24 已就绪，可在卡包点击「选具体卡种」补全 ${res.unidentifiedCount} 张卡的年费与互斥`);
  }
  return parts.join(' · ');
}
