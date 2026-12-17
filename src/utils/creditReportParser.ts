import { CARD_CATALOG, getIssuerLabel } from '../data/cardCatalog';
import type {
  AmexSlotType,
  AppStorage,
  Bureau,
  CardKind,
  CatalogCard,
  HardPullRecord,
  IssuerId,
  IssuerShutdownRecord,
  Language,
  ProfileData,
  UserCard,
} from '../types';
import {
  buildUserCardFromNameAndDate,
  findCatalogCardByText,
  formatYmd,
  parseBulkPasteLines,
  resolveIssuerShutdowns,
} from './ruleEngine';

export interface CreditReportParseResult {
  cards: UserCard[];
  hardPulls: HardPullRecord[];
  detectedBureau: Bureau | '';
  skippedNonCardCount: number;
  skippedInquiryCount: number;
  unidentifiedCount: number;
}

const SYNC_PREFIX = 'CP1:';
const SINGLE_SYNC_PREFIX = 'CP1P:';

export interface SingleProfileBackupJson {
  kind: 'card_pilot_single_profile_v1';
  exportedPlayer: 'P1' | 'P2';
  exportedAt: string;
  profile: ProfileData;
}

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
  const t = rawText.trim();
  return t.startsWith(SYNC_PREFIX) || t.startsWith(SINGLE_SYNC_PREFIX);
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
    /\bsatisfactory\s+accounts?\b/,
    /\baccounts?\s+in\s+good\s+standing\b/,
    /\bopen\s*\/\s*closed\b/,
    /\bstatus\s+updated\b/,
    /\bassociation\s+to\s+account\b/,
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
    /\bwells\s+fargo\s+card\b/,
    /\bbarclays\s+bank\s+delaware\b/,
    /\bgs\s+bank\s+usa\b/,
    /\bsyncb\//,
    /\belan\s+fin/,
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

function parseFlexibleDate(text: string, allowMonthTwoDigitYear = false): string | null {
  const clean = text
    .trim()
    .replace(/\b(\d{1,4})\s*\/\s*(\d{1,4})(?:\s*\/\s*(\d{2,4}))?\b/g, (_m, a, b, c) =>
      c ? `${a}/${b}/${c}` : `${a}/${b}`
    );
  if (!clean || /^(?:n\/?a|none|null|open|unknown|-+|—+)$/i.test(clean)) return null;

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

  // YYYY-MM-DD or YYYY/MM/DD or YYYY-MM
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

  // Field-bound MM/YY (e.g. TransUnion "Opened: 8/05", "Opened: 12/04", Tri-Merge "OPENED: 08/21" or "OPENED: 04/23 $118610", "Closed: 5/02 F")
  // Note: allowMonthTwoDigitYear is ONLY true inside field-bound Date Opened / Closed / Status Updated values, never on free prose.
  if (allowMonthTwoDigitYear) {
    m = clean.match(
      /^(?:([1-9]|0[1-9]|1[0-2])\/(\d{2})|(0[1-9]|1[0-2])-(\d{2}))(?=$|\s+(?:[A-Z]\b|\$))/i
    );
    if (m) {
      const mo = Number(m[1] || m[3]);
      const rawY = Number(m[2] || m[4]);
      const yr = rawY >= 70 ? 1900 + rawY : 2000 + rawY;
      return `${yr}-${String(mo).padStart(2, '0')}-01`;
    }
  }

  return null;
}

const KNOWN_GRID_HEADERS_RE =
  /^(?:account\s+name|name|creditor(?:\s+name)?|lender|subscriber|account(?:\s+(?:number|#))?|date\s+opened|open(?:ed)?\s+date|opened|account\s+opened|date\s+closed|closed\s+date|account\s+closed|open\s*\/\s*closed|account\s+type|type\s+of\s+account|loan\s+type(?:\s*\/\s*terms)?|type|portfolio\s+type|industry|kind\s+of\s+business|responsibility|account\s+ownership|account\s+owner|association\s+to\s+account|owner|whose\s+account|ecoa|status|current\s+status|account\s+status|payment\s+status|pay\s+status|condition|date\s+of\s+status|status\s+updated|terms?|term\s+duration|terms\s+frequency|loan\s+terms|account\s+terms|credit\s+limit(?:\s*\/\s*original\s+amount)?|high\s+credit(?:\s*\/\s*credit\s+limit)?|high(?:est)?\s+balance|original\s+(?:amount|balance|creditor)|company\s+sold|credit\s+usage|current\s+balance|recent\s+balance|balance(?:\s+updated|\s+amount)?|past\s+due(?:\s+amount)?|first\s+reported|reported\s+since|date\s+reported|last\s+reported|date\s+updated|verified|date\s+verified|last\s+activity|date\s+of\s+last\s+(?:activity|payment)|date\s+of\s+(?:request|inquiry)|last\s+payment(?:\s+made|\s+date)?|payment\s+received|recent\s+payment|scheduled\s+payment(?:\s+amount)?|payment\s+amount|monthly(?:\s+payment)?|months\s+reviewed|pay(?:ment)?\s+history|remarks?|comments?)$/i;

/**
 * Expands 2-row multi-column tables ( ONLY when every column on Row i is a header! )
 * AND pairs horizontal tab-separated "Header \t Value \t Header2 \t Value2" rows (e.g. Experian/Equifax HTML/PDF grids).
 */
function normalizeReportLines(rawText: string): string[] {
  const rawLines = rawText
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const expanded: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const cur = rawLines[i];
    if (cur.includes('\t')) {
      const rawSegs = cur.split(/\t+/).map((c) => c.trim()).filter(Boolean);
      const strippedCols = rawSegs.map((c) => c.replace(/:$/, '').trim());
      const knownHeaderCount = strippedCols.filter((c) => KNOWN_GRID_HEADERS_RE.test(c)).length;

      // Pure multi-column header row (EVERY column is a header, zero inline values!) followed by a value row
      if (
        rawSegs.length >= 2 &&
        knownHeaderCount === rawSegs.length &&
        i + 1 < rawLines.length
      ) {
        const nextCols = rawLines[i + 1].split(/\t+/).map((c) => c.trim());
        const nextKnownHeaders = nextCols.filter((c) =>
          KNOWN_GRID_HEADERS_RE.test(c.replace(/:$/, '').trim())
        ).length;
        if (nextCols.length >= 2 && nextKnownHeaders === 0) {
          const pairCount = Math.min(strippedCols.length, nextCols.length);
          for (let k = 0; k < pairCount; k++) {
            if (strippedCols[k] && nextCols[k]) {
              expanded.push(`${strippedCols[k]}: ${nextCols[k]}`);
            }
          }
          i++;
          continue;
        }
      }

      // Side-by-side "Header \t Value \t Header2 \t Value2" OR "Key: Value \t Key2: Value2" on a single line
      let k = 0;
      while (k < rawSegs.length) {
        const seg = rawSegs[k];
        const cleanLabel = seg.replace(/:$/, '').trim();
        const isStandaloneHeader = KNOWN_GRID_HEADERS_RE.test(cleanLabel);

        if (isStandaloneHeader && k + 1 < rawSegs.length) {
          const nextSeg = rawSegs[k + 1];
          const nextLabel = nextSeg.replace(/:$/, '').trim();
          const nextIsHeader =
            KNOWN_GRID_HEADERS_RE.test(nextLabel) &&
            !(
              /^(?:open\s*\/\s*closed|status|current\s+status|account\s+status|pay(?:ment)?\s+status)$/i.test(
                cleanLabel
              ) && /^(?:open|closed|current|paid)$/i.test(nextLabel)
            );
          if (!nextIsHeader) {
            expanded.push(`${cleanLabel}: ${nextSeg}`);
            k += 2;
            continue;
          }
        }

        expanded.push(seg);
        k++;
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
  exactProductName?: string;
  cleanLabel: string;
}

const GENERIC_FURNISHER_RULES: {
  pattern: RegExp;
  issuer: IssuerId;
  cardOnly: boolean;
  defaultCatalogId?: string;
  exactProductName?: string;
  label: string;
}[] = [
  // Single-product / Co-brand furnishers that CAN be 100% auto-identified from raw bureau PDFs
  {
    pattern: /^(?:apple\s+card|gs\s+bank\s+usa|goldman\s+sachs\s+b(?:an)?k(?:\s+usa)?(?:,?\s*n\.?a\.?)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    defaultCatalogId: 'other-apple-card',
    label: 'Apple Card',
  },
  {
    pattern: /^(?:citicards?\s*\/\s*costco|citibank\s*\/\s*costco|citi\s+costco)$/i,
    issuer: 'Citi',
    cardOnly: true,
    defaultCatalogId: 'citi-costco',
    label: 'Citi',
  },
  {
    pattern: /^(?:elan\s+fin(?:ancial)?(?:\s+s(?:er)?v(?:ice)?s)?\s*\/\s*fidelity|fidelity\s+rewards(?:\s+visa)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    defaultCatalogId: 'other-fidelity',
    label: 'Fidelity',
  },
  {
    pattern: /^(?:coastal\s+comm(?:unity)?(?:\s+b(?:an)?k)?\s*\/\s*robinhood|robinhood\s+gold(?:\s+card)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    defaultCatalogId: 'other-robinhood',
    label: 'Robinhood',
  },
  {
    pattern: /^(?:wfbna\s*\/\s*bilt|wells\s+fargo(?:\s+b(?:an)?k)?\s*\/\s*bilt|wells\s+fargo\s+bilt)$/i,
    issuer: 'Bilt',
    cardOnly: true,
    exactProductName: 'Bilt Mastercard (Wells Fargo 1.0)',
    label: 'Bilt (WF 1.0)',
  },
  {
    pattern: /^(?:syncb\s*\/\s*amazon(?:\s+plcc)?|synchrony(?:\s+b(?:an)?k)?\s*\/\s*amazon)$/i,
    issuer: 'Other',
    cardOnly: true,
    exactProductName: 'Amazon Store Card (Synchrony)',
    label: 'Amazon Store Card',
  },
  {
    pattern: /^(?:syncb\s*\/\s*paypal(?:\s+extras|\s+mc|\s+mastercard)?|synchrony(?:\s+b(?:an)?k)?\s*\/\s*paypal)$/i,
    issuer: 'Other',
    cardOnly: true,
    exactProductName: 'PayPal Cashback Mastercard (Synchrony)',
    label: 'PayPal Mastercard',
  },
  {
    pattern: /^(?:syncb\s*\/\s*verizon|synchrony(?:\s+b(?:an)?k)?\s*\/\s*verizon)$/i,
    issuer: 'Other',
    cardOnly: true,
    exactProductName: 'Verizon Visa Card (Synchrony)',
    label: 'Verizon Visa',
  },
  {
    pattern: /^(?:syncb\s*\/\s*venmo|synchrony(?:\s+b(?:an)?k)?\s*\/\s*venmo)$/i,
    issuer: 'Other',
    cardOnly: true,
    exactProductName: 'Venmo Credit Card (Synchrony)',
    label: 'Venmo Credit Card',
  },
  {
    pattern: /^(?:syncb\s*\/\s*lowes?|synchrony(?:\s+b(?:an)?k)?\s*\/\s*lowes?)$/i,
    issuer: 'Other',
    cardOnly: true,
    exactProductName: "Lowe's Advantage Card (Synchrony)",
    label: "Lowe's Card",
  },
  {
    pattern: /^(?:td\s+bank(?:\s+usa)?\s*\/\s*target(?:\s*cred)?|target\s+nb|target\s+redcard)$/i,
    issuer: 'Other',
    cardOnly: true,
    exactProductName: 'Target Circle Card (TD Bank)',
    label: 'Target Circle Card',
  },

  // Major Multi-Card Bank Furnishers (including Equifax/Tri-Merge 12–22 char truncated subscriber codes)
  {
    pattern: /^(?:chase|jpmcb(?:\s*-?\s*card(?:\s+s(?:er)?v(?:ice)?s?)?)?|chase\s+card(?:\s+s(?:er)?v(?:ice)?s?)?|chase\s+b(?:an)?k(?:\s+usa)?(?:,?\s*n\.?a\.?)?|jpmorgan\s+chase(?:\s+b(?:an)?k)?)$/i,
    issuer: 'Chase',
    cardOnly: true,
    label: 'Chase',
  },
  {
    pattern: /^(?:amex|amer(?:ican)?\s+express|amex\s+centurion|amex\s*\/\s*dsnb)$/i,
    issuer: 'Amex',
    cardOnly: true,
    label: 'Amex',
  },
  {
    pattern: /^(?:citi\s*cards?(?:\s+cbna)?)$/i,
    issuer: 'Citi',
    cardOnly: true,
    label: 'Citi',
  },
  {
    pattern: /^(?:cbna|citibank(?:\s+n\.?a\.?|\s*,?\s*n\.?a\.?|\s+sd(?:\s*,?\s*n\.?a\.?)?)?|citicorp|citi)$/i,
    issuer: 'Citi',
    cardOnly: false,
    label: 'Citi',
  },
  {
    pattern: /^(?:fia\s+card(?:\s+s(?:er)?v(?:ice)?s?)?|fia\s+csna|bank\s+of\s+amer(?:ica)?\s+card)$/i,
    issuer: 'BoA',
    cardOnly: true,
    label: 'BoA',
  },
  {
    pattern: /^(?:bk\s+of\s+amer(?:ica)?|bank\s+of\s+amer(?:ica)?(?:,?\s*n\.?a\.?)?|bankamerica|boa)$/i,
    issuer: 'BoA',
    cardOnly: false,
    label: 'BoA',
  },
  {
    pattern: /^(?:capital\s+one(?:\s*,?\s*n\.?a\.?|\s+b(?:an)?k(?:\s+usa)?(?:\s*,?\s*n\.?(?:a\.?)?)?)?|cap(?:ital)?\s*(?:1|one)(?:\s+b(?:an)?k)?)$/i,
    issuer: 'CapitalOne',
    cardOnly: false,
    label: 'Capital One',
  },
  {
    pattern: /^(?:u\.?\s*s\.?\s*b(?:an)?k(?:\s+national\s+assoc(?:iation)?|\s*,?\s*n\.?a\.?|\s+cacs)?|elan\s+fin(?:ancial)?(?:\s+s(?:er)?v(?:ice)?s?)?)$/i,
    issuer: 'USBank',
    cardOnly: false,
    label: 'U.S. Bank',
  },
  {
    pattern: /^(?:wfbna\s+card|wf\s+card(?:\s+s(?:er)?v(?:ice)?s?)?|wells\s+fargo\s+card(?:\s+s(?:er)?v(?:ice)?s?)?)$/i,
    issuer: 'WellsFargo',
    cardOnly: true,
    label: 'Wells Fargo',
  },
  {
    pattern: /^(?:wfbna|wells\s+fargo(?:\s+b(?:an)?k(?:,?\s*n\.?a\.?)?|\s+financial(?:\s+natl\s+bk)?)?)$/i,
    issuer: 'WellsFargo',
    cardOnly: false,
    label: 'Wells Fargo',
  },
  {
    pattern: /^(?:barclays(?:\s+b(?:an)?k(?:\s+de(?:lawa(?:re)?)?)?)?|brclysbankde|barclaycard(?:\s+us)?|barclays\s+us)$/i,
    issuer: 'Barclays',
    cardOnly: true,
    label: 'Barclays',
  },
  {
    pattern: /^(?:discover(?:\s*b(?:an)?k|\s+fin(?:ancial)?(?:\s+s(?:er)?v(?:ice)?s?(?:\s+llc)?)?|\s+card)?|dfs\s+s(?:er)?v(?:ice)?s?)$/i,
    issuer: 'Discover',
    cardOnly: true,
    label: 'Discover',
  },
  {
    pattern: /^(?:bilt(?:\s+rewards|\s*\/[a-z0-9 /.-]+)?|cardless(?:\s*\/[a-z0-9 /.-]+)?|first\s+electronic\s+b(?:an)?k(?:\s*\/?\s*cardless)?|column\s+n\.?a\.?(?:\s*\/?\s*bilt)?)$/i,
    issuer: 'Bilt',
    cardOnly: true,
    label: 'Bilt (Cardless)',
  },
  {
    pattern: /^(?:(?:syncb|gemb)\s*\/\s*[a-z0-9 &'./-]+|synchrony\s*b(?:an)?k(?:\s*\/\s*[a-z0-9 &'./-]+)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    label: 'Synchrony',
  },
  {
    pattern: /^(?:comenity(?:\s*b(?:an)?k|\s*cap(?:ital)?(?:\s*bk)?)?(?:\s*\/\s*[a-z0-9 &'./-]+)?)$/i,
    issuer: 'Other',
    cardOnly: true,
    label: 'Comenity',
  },
  {
    pattern: /^(?:td\s+bank(?:\s*,?\s*n\.?a\.?|\s+usa)?)$/i,
    issuer: 'Other',
    cardOnly: false,
    label: 'TD Bank',
  },
];

// Non-card lenders & debt-buyer collection agencies that MUST still trigger a block boundary and reject as non-card
const KNOWN_NON_CARD_LENDER_HEADER_RE =
  /^(?:toyota\s+motor(?:\s+credit(?:\s+co)?)?|toyota\s+mtr|honda\s+finance|american\s+honda\s+finance|a\s+h\s+f\s+c|ally\s+financial|ford\s+(?:motor\s+)?cred(?:it)?|frd\s+motor\s+cr|fmcc|gm\s+financial|gmac\s+(?:mortgage|mtg)|ocwen(?:\/gmac\s+mortgage)?|countrywide(?:\s+home\s+loans)?|general\s+motors\s+mtg(?:\s+cor)?|nissan\s+motor\s+acceptance|bmw\s+fin(?:ancial)?(?:\s+s(?:er)?v(?:ice)?s?)?|mercedes[\s-]+benz\s+fin(?:ancia(?:l)?)?(?:\s+s(?:er)?v(?:ice)?s?)?|tesla\s+finance|vw\s+credit|hyundai\s+capital|capital\s+one\s+auto(?:\s+finance)?|jpmcb\s+auto|jpmcb\s+home\s+lending|chase\s+auto|wfhm|wells\s+fargo\s+home\s+mortgage|wells\s+fargo\s+auto|rocket\s+mortgage|united\s+wholesale\s+mortgage|pennymac|mr\.?\s*cooper|loancare|freedom\s+mortgage|dept\s+of\s+ed(?:\/[a-z0-9 ]+)?|us\s+dept\s+of\s+ed(?:\/[a-z0-9 ]+)?|nelnet|aidvantage|mohela|navient|edfinancial|sallie\s+mae|salmae(?:\/[a-z0-9 ]+)?|onemain(?:\s+financial)?|springleaf\s+financial(?:\s+s)?|affirm(?:\s+inc)?|klarna|sofi\s+lending|upstart|lendingclub|portfolio\s+recovery(?:\s+assoc(?:iates)?)?|midland\s+credit(?:\s+mgmt|\s+management)?|lvnv\s+funding|cavalry\s+spv|jefferson\s+capital|ic\s+system|enhanced\s+recovery|convergent\s+outsourcing|nco\s+(?:financial(?:\s+systems)?|credit\s+s|group)|pressler\s*&\s*pressler)$/i;

function extractMaskedAcctFingerprint(raw: string): string {
  const clean = raw.trim().replace(/[\s-]/g, '');
  if (!clean) return '';
  if (/^\d{4}$/.test(clean)) {
    return `:${clean}`;
  }
  if (/^\d{8,}$/.test(clean)) {
    return `${clean.slice(0, 6)}:${clean.slice(-4)}`;
  }
  const hasMask = /[xX*.…]{2,}/.test(clean);
  if (hasMask) {
    const lead = clean.match(/^(\d{2,6})[xX*.…]{2,}/)?.[1] ?? '';
    const tail = clean.match(/[xX*.…]{2,}(\d{2,7})$/)?.[1] ?? '';
    if (!lead && !tail) return '';
    return `${lead}:${tail}`;
  }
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
  if (tailA && tailB && !tailA.endsWith(tailB) && !tailB.endsWith(tailA)) return true;
  if (!tailA && !tailB && leadA && leadB && !leadA.startsWith(leadB) && !leadB.startsWith(leadA)) return true;
  return false;
}

function areAccountFingerprintsDefinitelySame(fpA: string, fpB: string): boolean {
  if (!fpA || !fpB) return false;
  const [leadA, tailA] = fpA.split(':');
  const [leadB, tailB] = fpB.split(':');
  if (tailA && tailB && tailA.length >= 4 && tailB.length >= 4 && tailA === tailB) return true;
  if (
    leadA &&
    leadB &&
    leadA === leadB &&
    tailA &&
    tailB &&
    (tailA.endsWith(tailB) || tailB.endsWith(tailA))
  ) {
    return true;
  }
  if (!tailA && !tailB && leadA && leadB && leadA === leadB && leadA.length >= 6) return true;
  return false;
}

function normalizeHeaderTitle(line: string): {
  cleanTitle: string;
  inlineMaskedAcct: string;
  hasInlineAcct: boolean;
} {
  let s = line
    // Strip numbered Equifax sub-headings like "2.1 JPMCB CARD" or explicit labels with/without colon like "Account name CITICARDS CBNA" / "Name: Capital One"
    .replace(/^\d+\.\d+\s+/, '')
    .replace(/^(?:account\s+name|creditor(?:\s+name)?|subscriber|lender)\s*(?:[:\t]\s*|\s+)/i, '')
    .replace(/^name\s*[:\t]\s*/i, '')
    .trim();

  let inlineMaskedAcct = '';
  let hasInlineAcct = false;
  const acctTail = s.match(/\s+(?:#|acct\.?\s*(?:no\.?|#)?|account\s*(?:no\.?|#)?|-\s*)([0-9xX*.…]{3,}[0-9xX*.-]*)$/i);
  if (acctTail) {
    hasInlineAcct = true;
    inlineMaskedAcct = extractMaskedAcctFingerprint(acctTail[1]);
    s = s.slice(0, acctTail.index).trim();
  }

  // Strip trailing masked digits e.g. "JPMCB CARD 414720******"
  const spaceAcct = s.match(/\s+([0-9]{2,}[xX*.]{2,}[0-9xX*]*|[xX*]{2,}[0-9]{2,})$/);
  if (spaceAcct) {
    hasInlineAcct = true;
    inlineMaskedAcct = inlineMaskedAcct || extractMaskedAcctFingerprint(spaceAcct[1]);
    s = s.slice(0, spaceAcct.index).trim();
  }

  // Strip trailing TransUnion subscriber industry/member code in parentheses e.g. "ABC RETAILER (D 1234567)" or "ABC BANK (6781002)"
  s = s.replace(/\s*\([A-Z]{0,3}\s*\d{4,10}\)\s*$/i, '').trim();

  return { cleanTitle: s, inlineMaskedAcct, hasInlineAcct };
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
        exactProductName: rule.exactProductName,
        cleanLabel:
          !rule.exactProductName && /^(?:syncb|gemb)\s*\/|^comenity/i.test(clean)
            ? clean.toUpperCase()
            : rule.label,
      };
    }
  }
  return null;
}

const SOFT_INQUIRY_SECTION_RE =
  /^(?:\d+[.)]\s*)?(?:soft\s+inquiries|account\s+review\s+inquiries|promotional\s+inquiries|inquiries\s+shared\s+only\s+with\s+you|requests\s+viewed\s+only\s+by\s+you)(?:\s+\d+|\s*\([^)]+\))?$/i;

const HARD_INQUIRY_SECTION_RE =
  /^(?:\d+[.)]\s*)?(?:hard\s+inquiries|regular\s+inquiries|inquiries\s+shared\s+with\s+others|inquiries\s+that\s+may\s+impact(?:\s+your\s+credit\s+rating)?|requests\s+for\s+your\s+credit\s+history|requests\s+viewed\s+by\s+others|credit\s+inquiries(?:\s+to\s+the\s+file)?|inquiries)(?:\s+\d+|\s*\([^)]+\))?$/i;

const INQUIRY_NOISE_TOKEN_RE =
  /^(?:whose|company|business\s+type\b.*|inquiry\s+date|bureau|this\s+inquiry\b.*|record\s+until\b.*|permissible\s+purpose\b.*|finance|misc|miscellaneous|collections?|bank|banking|auto|automotive|mortgage|retail|utility|utilities|insurance|personal|credit\s+card|[bjacspmxitu]|(?:xp|ex|tu|ef|eq))$/i;

function inferDefaultBureauFromText(rawText: string): Bureau {
  const head = rawText.slice(0, 4000).toLowerCase();
  const exScore = (head.match(/\bexperian\b/g) ?? []).length;
  const eqScore = (head.match(/\bequifax\b/g) ?? []).length;
  const tuScore = (head.match(/\btrans\s*union\b/g) ?? []).length;
  if (eqScore > exScore && eqScore >= tuScore) return 'EQ';
  if (tuScore > exScore && tuScore > eqScore) return 'TU';
  return 'EX';
}

function matchIssuerForInquiry(creditorLabel: string): IssuerId | undefined {
  const clean = creditorLabel.trim();
  if (!clean) return undefined;
  const furn = matchGenericFurnisher(clean);
  if (furn && furn.issuer !== 'Other') return furn.issuer;
  const lower = clean.toLowerCase();
  if (/\bjpmcb\b|\bchase\b/.test(lower)) return 'Chase';
  if (/\bamex\b|american\s+express/.test(lower)) return 'Amex';
  if (/\bciti(?:cards?|\s+cards?|bank|corp)?\b|\bcbna\b/.test(lower)) return 'Citi';
  if (/\bbk\s+of\s+amer|\bbank\s+of\s+amer|\bbankamerica\b|\bfia\s+card\b/.test(lower)) return 'BoA';
  if (/\bcap(?:ital)?\s*(?:one|1)\b/.test(lower)) return 'CapitalOne';
  if (/\bu\.?\s*s\.?\s*b(?:an)?k\b|\belan\s+fin/.test(lower)) return 'USBank';
  if (/\bwfbna\b|\bwells\s+fargo\b/.test(lower)) return 'WellsFargo';
  if (/\bbarclays?\b|\bbrclys/.test(lower)) return 'Barclays';
  if (/\bdiscover\b|\bdfs\s+serv/.test(lower)) return 'Discover';
  if (/\bbilt\b|\bcardless\b/.test(lower)) return 'Bilt';
  return undefined;
}
// because Experian AnnualCreditReport PDFs start with "Personal information" and transition via "Account info" —
// personal address lines lack Date Opened + Revolving Account Type so they never produce false cards.
const EXCLUDED_SECTION_RE =
  /^(?:\d+[.)]\s*)?(?:hard\s+inquiries|regular\s+inquiries|inquiries\s+shared\s+with\s+others|inquiries\s+that\s+may\s+impact(?:\s+your\s+credit\s+rating)?|requests\s+for\s+your\s+credit\s+history|requests\s+viewed\s+by\s+others|soft\s+inquiries|account\s+review\s+inquiries|promotional\s+inquiries|inquiries\s+shared\s+only\s+with\s+you|requests\s+viewed\s+only\s+by\s+you|credit\s+inquiries(?:\s+to\s+the\s+file)?|inquiries|collections?|collection\s+accounts?|public\s+records?(?:\s+and\s+other\s+information)?|creditors|creditor\s+(?:contacts?|directory|information)|source\s+of\s+information)(?:\s+\d+|\s*\([^)]+\))?$/i;

const ACCOUNT_SECTION_RE =
  /^(?:\d+(?:\.\d+)?[.)]?\s*)?(?:revolving\s+accounts?|credit\s+cards?|credit\s+items?|credit\s+information|accounts?(?:\s+in\s+good\s+standing)?|potentially\s+negative\s+items?|satisfactory\s+accounts?|adverse\s+accounts?|derogatory\s+accounts?|your\s+accounts?|credit\s+accounts?|account\s+history(?:\s+information)?|account\s+info(?:rmation)?|open\s+accounts?|closed\s+accounts?|other\s+accounts?|trades?(?:\s*[-–]\s*revolving\s+accounts?)?|tradelines?|(?:non-mortgage\s+)?liabilities\s+with(?:out)?\s+balances)(?:\s+\d+(?:\s*records?\(s\)|\s*items?)?|\s*\(\d+\))?$/i;

const NON_CARD_SECTION_RE =
  /^(?:\d+(?:\.\d+)?[.)]?\s*)?(?:installment\s+accounts?|trades?\s*[-–]\s*installment\s+accounts?|mortgage\s+accounts?|mortgages?|auto\s+loans?|student\s+loans?|real\s+estate\s+accounts?)(?:\s+\d+|\s*\(\d+\))?$/i;

const SUMMARY_SECTION_RE =
  /^(?:(?:\d+[.)]|[A-Z])\s*)?(?:summary|credit\s+summary|profile\s+summary|trade(?:line)?\s+summary|summary\s+of\s+accounts(?:\s+with\s+balances)?|account\s+summary|summary\s+information|file\s+summary|bureau\s+summary|derogatory\s+summary)$/i;

const FIELD_LINE_PREFIX_RE =
  /^(?:account(?:\s+(?:number|#|type|status|ownership|owner|terms|details|dates|history|rating))?\s*:|account\s+(?:number|#|type|status|ownership|owner|terms|rating)|acct\.?\s*(?:no\.?|#)|date\s+(?:opened|closed|reported|updated|verified|filed|resolved|assigned|paid(?:\s+out)?|of\s+status|of\s+last\s+(?:payment|activity)|of\s+(?:inquiry|request)|major\s+delinquency)|effective\s+date|placed\s+for\s+collection|amount\s+placed|open(?:ed)?\s+date|opened|closed|open\s*\/\s*closed|status(?:\s+updated|\s+details)?|current\s+status|payment\s+status|pay\s+status|current\s+mop|type\s+of\s+account|loan\s+type(?:\s*\/\s*terms)?|loan\s+terms|type\s*:|portfolio\s+type|industry|kind\s+of\s+business|creditor\s+classif(?:ication)?|responsibility|association\s+to\s+account|owner|whose\s+account|ecoa(?:\s+designator|\s*\/\s*whose|\s+key)?|terms?(?:\s+duration|\s+frequency)?|monthly\s+terms|payment\s+frequency|credit\s+limit|orig(?:inal)?\s+(?:amount|balance|creditor|charge\s*-?\s*off)|company\s+sold|credit\s+usage|high(?:est)?\s+(?:balance|credit)|current\s+balance|recent\s+balance|current\s*:|balance(?:\s+updated|\s+details|\s+amount)?|past\s+due(?:\s+amount)?|max(?:imum)?\s+delinquency|last\s+max(?:imum)?\s+delinquency|scheduled\s+payment|payment\s+(?:amount|received|details|history)|recent\s+payment|monthly(?:\s+payment)?|months\s+reviewed|last\s+(?:payment|reported|activity)|reported\s+since|first\s+reported|verified|on\s+record\s+until|estimated\s+month\s+and\s+year|history\s*:|source\s+[0-9xX*.-]{4,}|comments?|remarks?|notes?|your\s+statement|prior\s+paying\s+history|additional\s+information|condition|address|phone(?:\s+number)?)\b/i;

const PURE_STATUS_OR_NOISE_RE =
  /^(?:open|closed|current|paid|paid\s*:\s*dla|as\s+agreed|cur\s+was\s+\d+|pd\s+was\s+\d+|never\s+late|open\/never\s+late\.?|closed\/never\s+late\.?|pays?\s+(?:account\s+)?as\s+agreed|paid\s+or\s+paying\s+as\s+agreed|paid\s+as\s+agreed(?:\s+and\s+up\s+to\s+date)?|paid,?\s*closed|account\s+closed.*|individual(?:\s+account)?|authorized\s+user|joint(?:\s+account)?|revolving(?:\s+account)?|rev|mtg|auto|inst|installment(?:\s+account)?|mortgage(?:\s+account)?|second\s+mortgage|revolving,\s*credit\s+card|credit\s+card|charge\s+account|flexible\s+spending\s+credit\s+card|account\s+info|account\s+details|acct\s+type\s+reported\s+hi\s+credit|mo\s+rev\s+last\s+late|dla|payment|request\s+new|tradeline|trade\s+totals|record\s+counts|derogatory\s+items|key\s+factors|resident\s+score|credit\s+report|merged\s+infile\s+credit\s+report|annual\s+credit\s+report.*|consumer\s+disclosure.*|continued(?:\s+on\s+next\s+page)?|prepared\s+for\b.*|report\s+(?:number|#|date)\b.*|reference\s*#\b.*|confirmation\s+number\b.*|page\s+\d+(?:\s*(?:of|\/)\s*\d+)?|experian|equifax|transunion|tu,\s*ex,\s*eq|(?:xp|tu|ef)(?:\/(?:xp|tu|ef)){0,2}|[bjacspmxitu]\s*\/\s*[bcj]|annualcreditreport\.com)$/i;

function isStandaloneCreditorCandidate(line: string): boolean {
  if (line.length < 3 || line.length > 76) return false;
  if (line.includes('$')) return false;
  // Allow numbered Equifax tradeline headings like "2.1 JPMCB CARD", reject other leading digits (addresses/dates/counts)
  if (/^\d/.test(line) && !/^\d+\.\d+\s+[A-Za-z]/.test(line)) return false;
  if (
    FIELD_LINE_PREFIX_RE.test(line) ||
    PURE_STATUS_OR_NOISE_RE.test(line) ||
    SUMMARY_SECTION_RE.test(line)
  ) {
    return false;
  }
  if (EXCLUDED_SECTION_RE.test(line) || ACCOUNT_SECTION_RE.test(line) || NON_CARD_SECTION_RE.test(line)) {
    return false;
  }
  if (parseFlexibleDate(line) && line.length < 22) return false;

  const { cleanTitle } = normalizeHeaderTitle(line);
  if (!cleanTitle) return false;

  // Reject postal street/city/state/zip lines & phone numbers (e.g. "WILMINGTON, DE 19850", "CITY, STATE, 30303", "(555) 222-2222")
  if (/^(?:p\.?\s*o\.?\s*box\b|pob\s+\d|\d+\s+[a-z0-9 .]+\b)/i.test(cleanTitle)) return false;
  if (/,\s*[A-Z .]{2,20},?\s*\d{5}(?:-\d{4})?$/i.test(cleanTitle)) return false;
  if (/^\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(cleanTitle)) return false;

  if (matchGenericFurnisher(cleanTitle)) return true;
  if (KNOWN_NON_CARD_LENDER_HEADER_RE.test(cleanTitle)) return true;

  // Credit Karma specific card product header (e.g. "Chase Sapphire Preferred", "Capital One Venture X")
  if (!cleanTitle.includes(':')) {
    const cat = findCatalogCardByText(cleanTitle);
    if (cat && cleanTitle.split(/\s+/).length <= 7) return true;
  }

  // All-caps creditor / credit union / store card line e.g. "NAVY FCU", "THUMBS UP! RETAIL CREDIT CARD", "U.S. BANK CASH+"
  if (/^[A-Z][A-Z0-9 /'&.,!+*()-]{2,52}$/.test(cleanTitle) && /[A-Z]{3}/.test(cleanTitle)) {
    // Exclude month grids like "JAN FEB MAR APR MAY JUN" or "OK OK OK OK" or "CCCCCCC1CCCC", and Experian printable
    // payment-history status codes ("CLS" closed, "ND" no data, "CO" charge-off, "VS" voluntary surrender, "RF", "FC", "BK"...)
    // which otherwise split the tradeline and orphan the trailing "Comments: Account closed at credit grantor's request"!
    if (/^(?:(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|OK|ND|NR|NA|CUR|CO|CLS|CLO|VS|RF|FC|BK|PP|IR|TN|UN|CRD|\d{2,4})\s*)+$/.test(cleanTitle)) {
      return false;
    }
    if (/^[C0-9-]{6,}$/.test(cleanTitle)) return false;
    return true;
  }

  return false;
}

interface RawTradelineBlock {
  header: string;
  inlineMaskedAcct: string;
  lines: string[];
  bureau: 'EX' | 'EQ' | 'TU' | '';
  repos: ('EX' | 'EQ' | 'TU')[];
  isTriMerge?: boolean;
  sectionHint: 'account' | 'non_card' | 'closed_section';
}

/**
 * Detects issuer-initiated ("杀全家") closures across EX / EQ / TU / Credit Karma / Tri-Merge wording variants:
 *  - "Account closed at credit grantor's request" (Metro 2 special comment "M", Experian / myFICO)
 *  - "Closed by credit grantor" / "Account closed by credit grantor" (TU / Credit Karma / Equifax narrative)
 *  - "CLSD BY CRDT GRNTR" / "ACCT CLOSED BY GRANTOR" (tri-merge abbreviations)
 *  - "Credit line closed - grantor's request" (Equifax narrative; ambiguous "reported by subscriber" intentionally NOT counted)
 *  - "Closed by creditor / lender / issuer", "Creditor closed account", "Card revoked by issuer"
 *  - Line-wrapped / Chromium-broken spacing ("gr antor's req uest") via whitespace-squashed matching
 * Explicitly excludes consumer-requested closures and inactivity / non-use closures (not a shutdown signal).
 */
const GRANTOR_SQUASHED_RE =
  /(?:acc(?:oun)?t)?(?:closed|cl(?:o)?s(?:e)?d|cancel+ed|revoked|terminated)(?:at|by)(?:the)?(?:cr(?:e)?d(?:i)?t)?(?:gr(?:a)?nt(?:o)?r|creditor(?!s)|lender(?!s)|issuer(?!s))|(?:credit)?grantor\S{0,2}request|(?:credit)?grantor(?:has)?closed|creditor(?:has)?closed(?:the)?(?:account|acct)|creditlineclosed[-–—:,]*(?:\(?(?:credit)?grantor|reportedby(?:credit)?grantor|bycreditor)|closedbycg(?![a-z])/;
const GRANTOR_EXCLUDE_SQUASHED_RE =
  /(?:consumer|customer|cardholder)\S{0,2}request|(?:closed|cancel+ed)(?:at|by)(?:the)?(?:consumer|customer|cardholder)|reportedbyconsumer|inactiv|non-?use|lackofuse|dormant/;

/** A wrapped remark tail like "request" / "grantor's request." / "credit grantor" — never a new creditor header */
function isRemarkContinuation(next: string): boolean {
  const t = next.trim();
  if (!t || /^https?:/i.test(t) || FIELD_LINE_PREFIX_RE.test(t)) return false;
  return /^[a-z]/.test(t) || /^(?:credit\s+)?grantor|^request\b|^creditor'?s?\s+request/i.test(t);
}

function squashForGrantor(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[\s><|•·*_]+/g, '');
}

function detectClosedByGrantor(lines: string[]): boolean {
  const GRANTOR_CLOSE_INLINE_RE =
    /\b(?:account\s+)?(?:closed|cancel+ed|revoked|terminated)\s+(?:at\s+(?:credit\s+)?grantor\S{0,4}\s+request|by\s+(?:credit\s+)?grantor|by\s+creditor)\b|\bcredit\s+grantor\s+closed\b/i;

  const hitIsInactivity = (window: string): boolean => GRANTOR_EXCLUDE_SQUASHED_RE.test(window);

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/[><]/g, ' ').trim();
    if (GRANTOR_CLOSE_INLINE_RE.test(l)) {
      const win = squashForGrantor(`${l} ${lines[i + 1] ?? ''}`);
      if (!hitIsInactivity(win)) return true;
    }

    // Multi-column PDF line wrap (e.g. "Status:Closed, Account Closed By" ... "$6,134" ... "Grantor")
    if (/\b(?:account\s+)?(?:closed|cancel+ed)\s+(?:by|at)\s*(?:credit)?\s*$/i.test(l)) {
      for (let k = i + 1; k <= Math.min(lines.length - 1, i + 4); k++) {
        const look = lines[k].replace(/[><]/g, ' ').trim();
        if (/^(?:credit\s+)?grantor(?:['’`]?s?\s+request)?\b/i.test(look)) {
          return true;
        }
      }
    }
  }

  // Whitespace-squashed sliding window (2 consecutive lines) — robust to PDF wraps & broken glyph spacing
  for (let i = 0; i < lines.length; i++) {
    const win = squashForGrantor(`${lines[i]} ${lines[i + 1] ?? ''}`);
    const m = win.match(GRANTOR_SQUASHED_RE);
    if (!m) continue;
    // Exclude when the same phrase window explicitly says consumer request / inactivity
    const around = win.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + m[0].length + 50);
    if (hitIsInactivity(around)) continue;
    return true;
  }
  return false;
}

function parseRepoTokens(line: string): ('EX' | 'EQ' | 'TU')[] {
  const m = line.trim().match(/^(?:XP|EX|TU|EF|EQ)(?:\/(?:XP|EX|TU|EF|EQ)){0,2}$/i);
  if (!m) return [];
  const out: ('EX' | 'EQ' | 'TU')[] = [];
  for (const part of m[0].toUpperCase().split('/')) {
    const norm: 'EX' | 'EQ' | 'TU' =
      part === 'XP' || part === 'EX' ? 'EX' : part === 'EF' || part === 'EQ' ? 'EQ' : 'TU';
    if (!out.includes(norm)) out.push(norm);
  }
  return out;
}

export function parseCreditReportText(rawText: string): CreditReportParseResult {
  const lines = normalizeReportLines(rawText);
  const blocks: RawTradelineBlock[] = [];
  const defaultReportBureau = inferDefaultBureauFromText(rawText);

  let inExcludedSection = false;
  let inInquirySection = false;
  let inHardInquirySection = false;
  let inSummarySection = false;
  let sectionHint: 'account' | 'non_card' | 'closed_section' = 'account';
  let currentBureau: 'EX' | 'EQ' | 'TU' | '' = '';
  let firstDetectedBureau: 'EX' | 'EQ' | 'TU' | '' = '';
  let current: RawTradelineBlock | null = null;
  let currentHasOpenedDate = false;
  let currentSawOpenedField = false;
  let currentHasAcctNum = false;
  // Experian printable report: "Contact info / Address / <CITY IN CAPS> / Phone number / Comments: ..." sits at the
  // END of each tradeline. Uppercase address lines must NOT be mistaken for a new creditor header, otherwise the
  // trailing "Comments: Account closed at credit grantor's request" gets orphaned into a junk block (泥潭 27/30 楼).
  let inContactInfo = false;
  let lastFlushedBlock = null as RawTradelineBlock | null;
  let skippedInquiryCount = 0;

  const parsedHardPulls: HardPullRecord[] = [];
  const seenHpKeys = new Set<string>();
  let pendingInqCreditors: string[] = [];
  let lastInqCreditor = '';

  const pushHardPull = (rawCreditor: string, ymd: string, explicitBureau?: Bureau) => {
    const cleanLabel = normalizeHeaderTitle(rawCreditor).cleanTitle.trim();
    const bureau: Bureau = explicitBureau || currentBureau || defaultReportBureau;
    const issuer = matchIssuerForInquiry(cleanLabel);
    const partyKey = (issuer ?? (cleanLabel || 'unknown')).toLowerCase().replace(/[^a-z0-9]+/g, '');
    const dedupeKey = `${bureau}|${ymd}|${partyKey}`;
    if (seenHpKeys.has(dedupeKey)) return;
    seenHpKeys.add(dedupeKey);
    parsedHardPulls.push({
      id: crypto.randomUUID(),
      date: ymd,
      bureau,
      ...(issuer ? { issuer } : {}),
      ...(cleanLabel ? { label: cleanLabel } : {}),
      fromReport: true,
    });
  };

  const flushCurrent = () => {
    if (current && (current.header || current.lines.length > 0)) {
      if (current.isTriMerge && !current.header) {
        const nameParts: string[] = [];
        for (const l of current.lines) {
          if (/^source\s+/i.test(l) || /^(?:mo\s+rev\b|term\s*:|opened\s*:)/i.test(l)) break;
          if (
            FIELD_LINE_PREFIX_RE.test(l) ||
            PURE_STATUS_OR_NOISE_RE.test(l) ||
            /^\d/.test(l) ||
            /^[-$]+/.test(l) ||
            l.includes('$')
          ) {
            continue;
          }
          nameParts.push(l.trim());
        }
        if (nameParts.length > 0) {
          // Strip trailing Tri-Merge sub-code like "CORE" on "GEMB/CARE CREDIT CORE" only when first part already matches a furnisher
          const joined = nameParts.join(' ').replace(/\s+/g, ' ').trim();
          current.header =
            nameParts.length >= 2 && !matchGenericFurnisher(joined) && matchGenericFurnisher(nameParts[0])
              ? nameParts[0]
              : joined;
        }
      }
      blocks.push(current);
      lastFlushedBlock = current;
    }
    current = null;
    inContactInfo = false;
    currentHasOpenedDate = false;
    currentSawOpenedField = false;
    currentHasAcctNum = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Orphaned closure remark (tradeline tail pushed past a page break / section header): re-attach to the
    // previous tradeline when no new tradeline has started collecting fields yet.
    if (
      /^(?:comments?|remarks?|narrative(?:\s+codes?)?)\s*:/i.test(line) &&
      lastFlushedBlock &&
      !inExcludedSection &&
      (!current || (!current.isTriMerge && !currentSawOpenedField && !currentHasAcctNum && current.lines.length <= 3)) &&
      !lastFlushedBlock.lines.some((x) => /^(?:comments?|remarks?|narrative(?:\s+codes?)?)\s*:/i.test(x))
    ) {
      lastFlushedBlock.lines.push(line);
      if (
        i + 1 < lines.length &&
        isRemarkContinuation(lines[i + 1])
      ) {
        lastFlushedBlock.lines.push(lines[i + 1]);
        i++;
      }
      continue;
    }

    if (current && /^contact\s+info(?:rmation)?$/i.test(line)) {
      inContactInfo = true;
      current.lines.push(line);
      continue;
    }
    if (inContactInfo && current) {
      current.lines.push(line);
      if (/^(?:comments?|remarks?)\s*:/i.test(line)) {
        inContactInfo = false;
        const nxt = lines[i + 1] ?? '';
        if (nxt && isRemarkContinuation(nxt)) {
          current.lines.push(nxt);
          i++;
        }
      } else if (
        /^account\s+info$/i.test(line) ||
        /^(?:account\s+name|creditor(?:\s+name)?)\s*:/i.test(line) ||
        ACCOUNT_SECTION_RE.test(line) ||
        EXCLUDED_SECTION_RE.test(line) ||
        NON_CARD_SECTION_RE.test(line)
      ) {
        // Safety valve: contact section ended without a Comments line — re-process this line normally
        current.lines.pop();
        inContactInfo = false;
        i--;
      }
      continue;
    }
    // Bureau section detection for 3-bureau combined reports
    if (/^experian(?:\s+credit\s+report)?$/i.test(line)) {
      currentBureau = 'EX';
      if (!firstDetectedBureau) firstDetectedBureau = 'EX';
      continue;
    }
    if (/^equifax(?:\s+credit\s+report)?$/i.test(line)) {
      currentBureau = 'EQ';
      if (!firstDetectedBureau) firstDetectedBureau = 'EQ';
      continue;
    }
    if (/^transunion(?:\s+credit\s+report)?$/i.test(line)) {
      currentBureau = 'TU';
      if (!firstDetectedBureau) firstDetectedBureau = 'TU';
      continue;
    }

    // Major section switches
    if (SUMMARY_SECTION_RE.test(line)) {
      flushCurrent();
      inSummarySection = true;
      inInquirySection = false;
      inHardInquirySection = false;
      pendingInqCreditors = [];
      continue;
    }
    if (
      EXCLUDED_SECTION_RE.test(line) &&
      !(
        inInquirySection &&
        /^collections?$/i.test(line) &&
        i + 1 < lines.length &&
        /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(lines[i + 1])
      )
    ) {
      flushCurrent();
      inExcludedSection = true;
      inSummarySection = false;
      inInquirySection = /\b(?:inquiries|requests\s+(?:for|viewed))\b/i.test(line);
      inHardInquirySection = HARD_INQUIRY_SECTION_RE.test(line) && !SOFT_INQUIRY_SECTION_RE.test(line);
      pendingInqCreditors = [];
      lastInqCreditor = '';
      continue;
    }
    if (NON_CARD_SECTION_RE.test(line)) {
      flushCurrent();
      inExcludedSection = false;
      inInquirySection = false;
      inHardInquirySection = false;
      inSummarySection = false;
      pendingInqCreditors = [];
      sectionHint = 'non_card';
      continue;
    }
    if (ACCOUNT_SECTION_RE.test(line)) {
      flushCurrent();
      inExcludedSection = false;
      inInquirySection = false;
      inHardInquirySection = false;
      inSummarySection = false;
      pendingInqCreditors = [];
      sectionHint = /^(?:\d+[.)]\s*)?closed\s+accounts?/i.test(line) ? 'closed_section' : 'account';
      continue;
    }

    // Standalone Experian "Account info" block separator
    if (/^account\s+info$/i.test(line)) {
      flushCurrent();
      inExcludedSection = false;
      inInquirySection = false;
      inHardInquirySection = false;
      inSummarySection = false;
      pendingInqCreditors = [];
      continue;
    }

    // Tri-Merge numbered tradeline boundary: "001" followed immediately by "ECOA / WHOSE"
    if (/^\d{3}$/.test(line) && i + 1 < lines.length && /^ecoa\s*\/\s*whose\b/i.test(lines[i + 1])) {
      flushCurrent();
      inExcludedSection = false;
      inInquirySection = false;
      inHardInquirySection = false;
      inSummarySection = false;
      pendingInqCreditors = [];
      current = {
        header: '',
        inlineMaskedAcct: '',
        lines: [],
        bureau: currentBureau,
        repos: currentBureau ? [currentBureau] : [],
        isTriMerge: true,
        sectionHint,
      };
      continue;
    }

    if (inExcludedSection) {
      const inqMatches = !/^inquiry\s+date$/i.test(line)
        ? line.match(
            /\b(?:date\s+of\s+(?:inquiry|request)|inquiry\s+date|requested\s+on|inquired\s+on)\b/gi
          )
        : null;
      if (inqMatches) {
        skippedInquiryCount += inqMatches.length;
      } else if (
        inInquirySection &&
        /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(line) &&
        parseFlexibleDate(line)
      ) {
        skippedInquiryCount++;
      }

      if (inHardInquirySection) {
        // Case A: Single-line "JPMCB CARD   Date of Inquiry: 10/02/2025" or "JPMCB CARD   Inquired on 10/02/2025"
        const inlineInq = line.match(
          /^(.+?)\s+(?:date\s+of\s+(?:inquiry|request)|inquiry\s+date|requested\s+on|inquired\s+on)\s*:?\s+(.+)$/i
        );
        if (inlineInq && !/^(?:account|creditor|subscriber|company)\b/i.test(inlineInq[1].trim()) && inlineInq[1].trim().length >= 2) {
          const dt = parseFlexibleDate(inlineInq[2]);
          if (dt) {
            pushHardPull(inlineInq[1], dt);
            continue;
          }
        }

        // Case B: Prefix inquiry date line (1-column or 3-column FIFO queue: "Inquired on Nov 4, 2026" / "Date of inquiry: Oct 02, 2025")
        const prefixInq = line.match(
          /^(?:date\s+of\s+(?:inquiry|request)|inquiry\s+date|requested\s+on|inquired\s+on)\s*:?\s*(.*)$/i
        );
        if (prefixInq) {
          let dt = parseFlexibleDate(prefixInq[1]);
          if (!dt) {
            // Look ahead 1–2 lines if right-margin sidebar prose occupied prefixInq[1] (e.g. experian_chfa.pdf)
            for (let look = 1; look <= 2 && i + look < lines.length; look++) {
              const cand = lines[i + look];
              if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(cand) || /^[A-Z][a-z]{2}\s+\d{1,2},?\s+\d{4}$/.test(cand)) {
                dt = parseFlexibleDate(cand);
                if (dt) break;
              }
            }
          }
          if (dt) {
            const cred = pendingInqCreditors.shift() ?? lastInqCreditor;
            if (cred) lastInqCreditor = cred;
            pushHardPull(cred, dt);
          }
          continue;
        }

        // Case C: Tri-Merge tabular inquiry date line ("07/09/24" optionally followed by "XP" / "TU" / "EF")
        if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(line)) {
          const dt = parseFlexibleDate(line);
          if (dt) {
            const nextRepo = i + 1 < lines.length ? parseRepoTokens(lines[i + 1]) : [];
            const explicitBur = nextRepo.length === 1 ? nextRepo[0] : undefined;
            const cred = pendingInqCreditors.shift() ?? lastInqCreditor;
            if (cred) lastInqCreditor = cred;
            pushHardPull(cred, dt, explicitBur);
            continue;
          }
        }

        // Case D: Explicit or standalone Inquiry Creditor Name (pushed onto FIFO queue to support 3-column Experian grids!)
        const explicitInqCred =
          /^(?:account\s+name|creditor(?:\s+name)?|subscriber|company|lender)\s*(?::|\s+\S)/i.test(line) ||
          /^(?:account\s+name|creditor(?:\s+name)?|subscriber|company)\s*:?\s*$/i.test(line);

        if (explicitInqCred) {
          let src = line;
          if (/^(?:account\s+name|creditor(?:\s+name)?|subscriber|company)\s*:?\s*$/i.test(line) && i + 1 < lines.length) {
            if (!FIELD_LINE_PREFIX_RE.test(lines[i + 1]) && !INQUIRY_NOISE_TOKEN_RE.test(lines[i + 1])) {
              src = lines[i + 1];
              i++;
            }
          }
          const clean = normalizeHeaderTitle(src.replace(/^company\s*:?\s*/i, '')).cleanTitle;
          if (clean && !INQUIRY_NOISE_TOKEN_RE.test(clean)) {
            pendingInqCreditors.push(clean);
            if (pendingInqCreditors.length > 4) pendingInqCreditors.shift();
            lastInqCreditor = clean;
          }
          continue;
        }

        if (
          !INQUIRY_NOISE_TOKEN_RE.test(line) &&
          isStandaloneCreditorCandidate(line)
        ) {
          const clean = normalizeHeaderTitle(line).cleanTitle;
          if (clean && !INQUIRY_NOISE_TOKEN_RE.test(clean)) {
            pendingInqCreditors.push(clean);
            if (pendingInqCreditors.length > 4) pendingInqCreditors.shift();
            lastInqCreditor = clean;
          }
        }
      }
      continue;
    }

    // Explicit "Account Name: JPMCB CARD" / "Account name CITICARDS CBNA" / "Name: Capital One, N.a." / "2.1 JPMCB CARD"
    const isExplicitAccountNameHeader =
      /^(?:account\s+name|creditor(?:\s+name)?|subscriber|lender)\s*(?::|\s+\S)/i.test(line) ||
      /^name\s*:\s*\S/i.test(line) ||
      /^(?:account\s+name|creditor(?:\s+name)?|subscriber)\s*:?\s*$/i.test(line);

    if (inSummarySection && !isExplicitAccountNameHeader && !/^\d+\.\d+\s+[A-Za-z]/.test(line)) {
      continue;
    }
    inSummarySection = false;

    if (isExplicitAccountNameHeader) {
      let rawHeaderSource = line;
      if (/^(?:account\s+name|creditor(?:\s+name)?|subscriber)\s*:?\s*$/i.test(line) && i + 1 < lines.length) {
        const candidateNext = lines[i + 1];
        if (!FIELD_LINE_PREFIX_RE.test(candidateNext)) {
          rawHeaderSource = candidateNext;
          i++;
        }
      }
      const { cleanTitle, inlineMaskedAcct, hasInlineAcct } = normalizeHeaderTitle(rawHeaderSource);
      if (cleanTitle) {
        if (current && !current.isTriMerge && !currentHasOpenedDate && !currentHasAcctNum && current.lines.length === 0) {
          current.header = cleanTitle;
          current.inlineMaskedAcct = current.inlineMaskedAcct || inlineMaskedAcct;
          if (hasInlineAcct) currentHasAcctNum = true;
        } else {
          flushCurrent();
          current = {
            header: cleanTitle,
            inlineMaskedAcct,
            lines: [],
            bureau: currentBureau,
            repos: currentBureau ? [currentBureau] : [],
            sectionHint,
          };
          if (hasInlineAcct) currentHasAcctNum = true;
        }
        continue;
      }
    }

    // Inside a Tri-Merge tradeline block ("001" + "ECOA / WHOSE"), keep tradeline lines until the next "002", section header, or page footer legend
    if (current?.isTriMerge) {
      if (/^(?:ecoa\s+key\b|page\s+\d+\s*(?:of|\/)\s*\d+\b|\*{3}\s*end\s+of\s+report)/i.test(line)) {
        flushCurrent();
        continue;
      }
      current.lines.push(line);
      const repoList = parseRepoTokens(line);
      if (repoList.length > 0) {
        current.repos = repoList;
      }
      continue;
    }

    // Standalone Creditor / Product header
    if (isStandaloneCreditorCandidate(line)) {
      const { cleanTitle, inlineMaskedAcct, hasInlineAcct } = normalizeHeaderTitle(line);
      const isStrongHeader =
        hasInlineAcct ||
        /^\d+\.\d+\s+/.test(line) ||
        Boolean(matchGenericFurnisher(cleanTitle)) ||
        KNOWN_NON_CARD_LENDER_HEADER_RE.test(cleanTitle) ||
        Boolean(findCatalogCardByText(cleanTitle));

      if (!current) {
        current = {
          header: cleanTitle,
          inlineMaskedAcct,
          lines: [],
          bureau: currentBureau,
          repos: currentBureau ? [currentBureau] : [],
          sectionHint,
        };
        if (hasInlineAcct) currentHasAcctNum = true;
        continue;
      }

      const currentIsKnownStrong =
        currentHasAcctNum ||
        Boolean(matchGenericFurnisher(current.header)) ||
        KNOWN_NON_CARD_LENDER_HEADER_RE.test(current.header) ||
        Boolean(findCatalogCardByText(current.header));

      // Split if incoming is a known strong furnisher, OR current already passed its Date Opened field (even if N/A),
      // OR current had an unknown header and already collected fields (not mid-tradeline across a page break!).
      if (
        isStrongHeader ||
        currentHasOpenedDate ||
        currentSawOpenedField ||
        (!currentIsKnownStrong && (currentHasAcctNum || current.lines.length >= 2))
      ) {
        flushCurrent();
        current = {
          header: cleanTitle,
          inlineMaskedAcct,
          lines: [],
          bureau: currentBureau,
          repos: currentBureau ? [currentBureau] : [],
          sectionHint,
        };
        if (hasInlineAcct) currentHasAcctNum = true;
        continue;
      }
    }

    // Invariant guard: if a second Account Number or Date Opened appears inside the same block, split!
    const isAcctNumLine =
      /^(?:account(?:\s*(?:number|#)\b|\s*:\s*[0-9xX*]{4,})|acct\.?\s*(?:no\.?|#)\b)/i.test(line) ||
      /\b(?:account\s+number|acct\.?\s*no\.?)\s*:\s*[0-9xX*]{4,}/i.test(line);
    const isOpenedLine =
      /^(?:date\s+opened|open(?:ed)?\s+date|opened|account\s+opened)\b/i.test(line) ||
      /\bdate\s+opened\s*:\s*\d/i.test(line);

    if (
      current &&
      ((isAcctNumLine && currentHasAcctNum) || (isOpenedLine && currentSawOpenedField))
    ) {
      // Check if the last line in current.lines was actually an unrecognized creditor header
      let peeledHeader: string = current.header;
      if (current.lines.length > 0) {
        const tail = current.lines[current.lines.length - 1];
        if (
          !FIELD_LINE_PREFIX_RE.test(tail) &&
          !PURE_STATUS_OR_NOISE_RE.test(tail) &&
          !tail.includes(':')
        ) {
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
        repos: currentBureau ? [currentBureau] : [],
        sectionHint,
      };
      if (isAcctNumLine) currentHasAcctNum = true;
      if (isOpenedLine) {
        currentSawOpenedField = true;
        if (parseFlexibleDate(line, true)) currentHasOpenedDate = true;
      }
      continue;
    }

    if (current) {
      current.lines.push(line);
      if (isAcctNumLine) currentHasAcctNum = true;
      if (isOpenedLine) {
        currentSawOpenedField = true;
        const afterOpen = line.replace(
          /^(?:date\s+opened|open(?:ed)?\s+date|opened|account\s+opened)\s*:?\s*/i,
          ''
        );
        if (parseFlexibleDate(afterOpen, true)) {
          currentHasOpenedDate = true;
        } else if (
          !afterOpen.trim() &&
          i + 1 < lines.length &&
          !FIELD_LINE_PREFIX_RE.test(lines[i + 1]) &&
          parseFlexibleDate(lines[i + 1], true)
        ) {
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
    repos: ('EX' | 'EQ' | 'TU')[];
    maskedAcct: string;
  }
  const parsedEntries: ParsedEntry[] = [];

  for (const blk of blocks) {
    const fullText = [blk.header, ...blk.lines].join('\n');

    // Guard 1: Skip inquiry entries that leaked outside an Inquiries heading
    if (
      /\b(?:date\s+of\s+(?:inquiry|request)|inquiry\s+date|inquired\s+on|permissible\s+purpose)\b/i.test(
        fullText
      ) &&
      !/\b(?:date\s+opened|open(?:ed)?\s+date)\b/i.test(fullText)
    ) {
      skippedInquiryCount++;
      continue;
    }

    // Extract field-bound Date Opened, Date Closed, Status Updated, Type/Industry, Masked Account # (RAM-only for 3-bureau dedupe)
    let openedDate: string | null = null;
    let closedDate: string | undefined;
    let statusUpdatedDate: string | null = null;
    const isClosedByGrantor = detectClosedByGrantor(blk.lines);
    let isClosed = blk.sectionHint === 'closed_section' || isClosedByGrantor;
    let isAu = false;
    let maskedAcct = blk.inlineMaskedAcct;
    const fieldTypeTokens: string[] = [];

    for (let idx = 0; idx < blk.lines.length; idx++) {
      const l = blk.lines[idx];
      const nextLine = idx + 1 < blk.lines.length ? blk.lines[idx + 1] : '';
      const safeNextValue = !FIELD_LINE_PREFIX_RE.test(nextLine) ? nextLine : '';

      // Masked account number (ephemeral RAM-only fingerprint for 3-bureau dedupe, NEVER stored!)
      if (!maskedAcct && /^(?:account(?:\s*(?:number|#)|\s*:)|acct\.?\s*(?:no\.?|#)|source\s+[0-9xX*.-]{4,})/i.test(l)) {
        const val =
          l.replace(/^(?:account(?:\s*(?:number|#))?|acct\.?\s*(?:no\.?|#)|source)\s*:?\s*/i, '').trim() ||
          safeNextValue;
        const fp = extractMaskedAcctFingerprint(val);
        if (fp) {
          maskedAcct = fp;
        }
      }

      // Tri-Merge standalone ACCT TYPE tokens ("REV", "MTG", "AUTO", "OPEN", "INST", "EDU") & ECOA "A / B" (Authorized User)
      if (blk.isTriMerge) {
        if (/^rev$/i.test(l)) fieldTypeTokens.push('Revolving');
        else if (/^open$/i.test(l)) fieldTypeTokens.push('Open Account');
        else if (/^mtg$/i.test(l)) fieldTypeTokens.push('Mortgage');
        else if (/^auto$/i.test(l)) fieldTypeTokens.push('Automobile');
        else if (/^(?:inst|install|edu|educ)$/i.test(l)) fieldTypeTokens.push('Installment');
        if (/^a\s*\/\s*[bcj]$/i.test(l)) isAu = true;
        if (/^paid\s*:\s*dla$/i.test(l)) isClosed = true;
        if (!statusUpdatedDate) {
          const histM = l.match(/^history\s*:\s*(\d{1,2}\/\d{2,4})\b/i);
          if (histM) statusUpdatedDate = parseFlexibleDate(histM[1], true);
        }
      }

      // Date Opened (field-bound; never steals a date from another field header!)
      if (!openedDate && /^(?:date\s+opened|open(?:ed)?\s+date|opened|account\s+opened)\b/i.test(l)) {
        const afterLabel = l
          .replace(/^(?:date\s+opened|open(?:ed)?\s+date|opened|account\s+opened)\s*:?\s*/i, '')
          .trim();
        openedDate =
          parseFlexibleDate(afterLabel, true) ??
          (!afterLabel ? parseFlexibleDate(safeNextValue, true) : null);
      } else if (!openedDate && /\b(?:date\s+opened|opened)\s*:?\s+/i.test(l)) {
        const m = l.match(/\b(?:date\s+opened|opened)\s*:?\s+([^\t|;]+)/i);
        if (m) openedDate = parseFlexibleDate(m[1], true);
      }

      // Date Closed — CRITICAL FIX for Equifax AnnualCreditReport PDFs:
      // Equifax prints an empty "Date Closed:" (or "Date Closed: N/A") field on EVERY active open account!
      // Only mark `isClosed = true` when a real valid date actually follows `Date Closed`!
      if (/^(?:date\s+closed|closed\s+date)\b/i.test(l)) {
        const afterLabel = l.replace(/^(?:date\s+closed|closed\s+date)\s*:?\s*/i, '').trim();
        const cd =
          parseFlexibleDate(afterLabel, true) ??
          (!afterLabel ? parseFlexibleDate(safeNextValue, true) : null);
        if (cd) {
          isClosed = true;
          closedDate = cd;
        }
      } else if (/^account\s+closed\b/i.test(l)) {
        isClosed = true;
        const afterLabel = l.replace(/^account\s+closed\s*:?\s*/i, '').trim();
        const cd = parseFlexibleDate(afterLabel, true);
        if (cd) closedDate = cd;
      } else if (/^closed\s*:?\s+\S/i.test(l) && !/^closed\s*\/\s*never\s+late/i.test(l)) {
        const afterClosed = l.replace(/^closed\s*:?\s+/i, '').trim();
        const cd = parseFlexibleDate(afterClosed, true);
        if (cd) {
          isClosed = true;
          closedDate = cd;
        }
      }

      // Experian explicit "Open/closed: Open" vs "Open/closed: Closed"
      if (/^open\s*\/\s*closed\b/i.test(l)) {
        const afterOc = l.replace(/^open\s*\/\s*closed\s*:?\s*/i, '').trim() || safeNextValue;
        if (/^closed\b/i.test(afterOc)) {
          isClosed = true;
        }
      }

      // Experian "Status updated: Apr 2026" / "Date of Status: 08/2025" (used as exact closure month when account is Closed and Date Closed is omitted)
      if (!statusUpdatedDate && /^(?:status\s+updated|date\s+of\s+status)\b/i.test(l)) {
        const afterSu = l.replace(/^(?:status\s+updated|date\s+of\s+status)\s*:?\s*/i, '').trim();
        statusUpdatedDate =
          parseFlexibleDate(afterSu, true) ??
          (!afterSu ? parseFlexibleDate(safeNextValue, true) : null);
      }

      // Closed Status from Status / Current Status / Pay Status / Remarks / Comments / Your Statement
      if (
        /^(?:status|current\s+status|account\s+status|payment\s+status|pay\s+status|condition|comments?|remarks?|your\s+statement)\b/i.test(
          l
        )
      ) {
        const afterStatus = l
          .replace(
            /^(?:status|current\s+status|account\s+status|payment\s+status|pay\s+status|condition|comments?|remarks?|your\s+statement)\s*:?\s*/i,
            ''
          )
          .replace(/[><]/g, ' ')
          .trim();
        const statusText = `${afterStatus} ${safeNextValue.replace(/[><]/g, ' ')}`;
        if (
          /\b(?:closed|paid,?\s*closed|paid\s+and\s+closed|paid\s+or\s+closed\s+account|closed\s*\/\s*never\s+late|closed\s+by\s+(?:consumer|credit\s+grantor)|account\s+closed|account\s+transferred|charge[- ]?off|charged\s+off|canceled|cancelled|inactive)\b/i.test(
            statusText
          )
        ) {
          isClosed = true;
        }
      }
      if (/\b(?:credit\s+card|charge\s+account|revolving)\s*[·•|-]\s*closed\b/i.test(l)) {
        isClosed = true;
      }
      if (
        /^account\s+closed\s+(?:at\s+(?:consumer'?s|credit\s+grantor'?s)\s+request|by\s+(?:consumer|credit\s+grantor)|normally)/i.test(
          l
        )
      ) {
        isClosed = true;
      }

      // Field-bound Account Type / Loan Type / Loan Terms / Industry (immune to right-margin glossary prose!)
      if (
        /^(?:account\s+type|type\s+of\s+account|loan\s+type(?:\s*\/\s*terms)?|loan\s+terms|portfolio\s+type|industry|type)\s*(?::|$)/i.test(
          l
        )
      ) {
        const val = l
          .replace(
            /^(?:account\s+type|type\s+of\s+account|loan\s+type(?:\s*\/\s*terms)?|loan\s+terms|portfolio\s+type|industry|type)\s*:?\s*/i,
            ''
          )
          .trim();
        const effectiveType = val || safeNextValue;
        // Ignore pure ownership descriptors when "Type:" is used for ownership (e.g. "Individual / Applicant")
        if (
          effectiveType &&
          !/^(?:individual(?:\s+account)?|joint(?:\s+account)?|authorized\s+user)(?:\s*\/\s*(?:co-)?applicant|\s*\/\s*joint)?$/i.test(
            effectiveType
          )
        ) {
          fieldTypeTokens.push(effectiveType);
        }
      }

      // Authorized User detection (including Equifax "Association to Account: Authorized User" & ECOA Designator: A)
      if (
        !/^ecoa\s+key\b/i.test(l) &&
        /\b(?:authorized\s+user|authorized\s+account|auth(?:orized)?\s+buyer|ecoa(?:\s+designator)?\s*:?\s*(?:authorized|a\b))\b/i.test(
          l
        )
      ) {
        isAu = true;
      }
      if (
        /^(?:responsibility|account\s+ownership|account\s+owner|association\s+to\s+account|owner|whose\s+account|ecoa(?:\s+designator)?)\s*:?\s*$/i.test(
          l
        )
      ) {
        if (/\bauthorized\b|^a$/i.test(safeNextValue.trim())) isAu = true;
      }
    }

    if (!openedDate) continue;

    // On Experian PDFs, closed cards omit "Date closed" and report the exact closure month in "Status updated" (e.g. "Apr 2026")
    if (isClosed && !closedDate && statusUpdatedDate && statusUpdatedDate.slice(0, 7) >= openedDate.slice(0, 7)) {
      closedDate = statusUpdatedDate;
    }

    // Guard 2: Strictly filter out non-card accounts (Mortgages, Auto Loans/Leases, Student Loans, Installment Loans, Utilities, Checking, Collections)
    const furnisher = matchGenericFurnisher(blk.header);
    const knownNonCardHeader = KNOWN_NON_CARD_LENDER_HEADER_RE.test(blk.header);

    const NON_CARD_TYPE_RE =
      /\b(?:auto\s+loan|automobile|automotive|auto\s+finance|mortgage|real\s+estate|home\s+equity|heloc|student\s+loan|educational\s+loan|education(?:al)?|installment(?:\s+account|\s+loan)?|personal\s+loan|unsecured\s+loan|secured\s+loan|checking|savings|deposit\s+account|lease|collection(?:\s+account|\s+services|\s+agency)?|col\s+agcy|child\s+support|utility|utilities|telecommunications)\b/i;

    const CARD_TYPE_RE =
      /\b(?:credit\s+card|revolving(?:\s+account)?|charge\s+account|flexible\s+spending(?:\s+credit\s+card)?|credit\s+line\s+secured|business\s+credit\s+card)\b/i;

    const fieldBoundTypeText = fieldTypeTokens.join(' | ');
    const fieldExplicitNonCard = fieldBoundTypeText.length > 0 && NON_CARD_TYPE_RE.test(fieldBoundTypeText);
    const fieldExplicitCard = fieldBoundTypeText.length > 0 && CARD_TYPE_RE.test(fieldBoundTypeText);
    const isThirdPartyDebtBuyer =
      /\bfactoring\s+company\b/i.test(fieldBoundTypeText) && /\borig(?:inal)?\s+creditor\s*:/i.test(fullText);

    // If the tradeline's own Type / Loan Type / Industry field explicitly states Installment / Auto / Mortgage / Student / Utility / Collection, reject immediately!
    if (knownNonCardHeader || isThirdPartyDebtBuyer || (fieldExplicitNonCard && !fieldExplicitCard)) {
      skippedNonCardCount++;
      continue;
    }

    const hasExplicitNonCardType =
      NON_CARD_TYPE_RE.test(fullText) || /\bterms?\s*:?\s*\d{2,3}\s+months?\b/i.test(fullText);

    const hasExplicitCardType =
      fieldExplicitCard ||
      (!fieldExplicitNonCard && CARD_TYPE_RE.test(fullText));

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
    // Note: Modern Experian printable PDFs report Amex Charge cards (Platinum/Gold/Green) with:
    //   "Account type: Credit card", "Credit limit: -", and "Terms: 1 Month"
    // whereas Amex Credit cards (Hilton/Marriott/Delta/BCE) report a dollar "Credit limit: $..." and "Terms: -".
    const isAmexIssuer = furnisher?.issuer === 'Amex' || specificCatalog?.issuer === 'Amex';
    const hasOneMonthChargeTerms =
      /\bterms?\s*:?\s*(?:0*1(?:\s+months?)?|paid\s+in\s+full|pay\s+in\s+full)\s*$/im.test(fullText);
    const hasNoPresetCreditLimit =
      /\bcredit\s+limit\s*:?\s*(?:-|—|n\/?a)\s*$/im.test(fullText) &&
      !/\bcredit\s+limit\s*:?\s*\$\s*[1-9]/i.test(fullText);
    const isAmexChargeOnReport =
      /\b(?:flexible\s+spending(?:\s+credit\s+card)?|charge\s+account)\b/i.test(fullText) ||
      (isAmexIssuer &&
        (hasOneMonthChargeTerms ||
          hasNoPresetCreditLimit ||
          (blk.isTriMerge && fieldTypeTokens.includes('Open Account')) ||
          (/\b(?:account\s+type|type\s+of\s+account|loan\s+type|type)\s*:?\s*open(?:\s+account)?\b/i.test(
            fullText
          ) &&
            !/\bcredit\s+card\b/i.test(
              fullText.replace(/flexible\s+spending\s+credit\s+card/gi, '')
            ))));

    if (specificCatalog) {
      const kind: CardKind = isAu ? 'au' : specificCatalog.kind;
      parsedEntries.push({
        bureau: blk.bureau,
        repos: blk.repos,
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
          ...(isClosedByGrantor ? { closedByGrantor: true } : {}),
        },
      });
      continue;
    }

    // Single-product store / co-brand card (e.g. SYNCB/AMAZON, SYNCB/PAYPAL, TD BANK USA/TARGETCRED, WFBNA/BILT)
    if (furnisher?.exactProductName) {
      const kind: CardKind = isAu ? 'au' : 'personal';
      parsedEntries.push({
        bureau: blk.bureau,
        repos: blk.repos,
        maskedAcct,
        card: {
          id: crypto.randomUUID(),
          name: furnisher.exactProductName,
          issuer: furnisher.issuer,
          openedDate,
          kind,
          annualFee: 0,
          reportsToPersonal: true,
          downgradeTo: '查看同系列无年费转卡选项',
          closed: isClosed,
          ...(closedDate ? { closedDate } : {}),
          ...(isClosedByGrantor ? { closedByGrantor: true } : {}),
        },
      });
      continue;
    }

    // Generic furnisher tradeline -> create unidentified UserCard ready for 1-tap product selection
    const issuer: IssuerId = furnisher?.issuer ?? 'Other';
    // Guard against bureau "Kind of Business" / "Business Type" header triggering false business card detection
    const sanitizedForBizCheck = fullText.replace(/\b(?:kind\s+of\s+business|business\s+type)\b/gi, '');
    const isBiz =
      !isAu &&
      /\b(?:business\s+credit\s+card|commercial\s+card|business\s+card|business\s+account)\b/i.test(
        sanitizedForBizCheck
      );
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
      repos: blk.repos,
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
        ...(isClosedByGrantor ? { closedByGrantor: true } : {}),
        unidentified: true,
      },
    });
  }

  // Deduplicate 3-bureau combined reports (EX + EQ + TU reporting the exact same tradeline)
  // while preserving same-day double-dips (MDD) within the SAME bureau!
  const dedupedCards: UserCard[] = [];
  const metaList: { bureau: string; repos: ('EX' | 'EQ' | 'TU')[]; maskedAcct: string; card: UserCard }[] = [];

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

      const bothHaveRepos = prev.repos.length > 0 && entry.repos.length > 0;
      const reposOverlap = bothHaveRepos && prev.repos.some((b) => entry.repos.includes(b));

      // Within the exact SAME bureau report (or overlapping Tri-Merge bureau set), two separate blocks are distinct accounts
      if ((prev.bureau && entry.bureau && prev.bureau === entry.bureau) || reposOverlap) {
        return false;
      }

      // Identical visible account digits -> duplicate across bureaus
      if (areAccountFingerprintsDefinitelySame(prev.maskedAcct, entry.maskedAcct)) {
        return true;
      }
      // Disjoint bureau sections / repository sets (e.g. Experian/TU vs Equifax) -> same card across bureaus
      if ((prev.bureau && entry.bureau && prev.bureau !== entry.bureau) || (bothHaveRepos && !reposOverlap)) {
        return true;
      }
      return false;
    });

    if (dupIdx >= 0) {
      const existing = dedupedCards[dupIdx];
      // Union repos on merged entry so a third bureau doesn't duplicate either
      for (const r of entry.repos) {
        if (!metaList[dupIdx].repos.includes(r)) {
          metaList[dupIdx].repos.push(r);
        }
      }
      // Prefer more specific day over '-01' month-only date
      if (existing.openedDate.endsWith('-01') && !entry.card.openedDate.endsWith('-01')) {
        existing.openedDate = entry.card.openedDate;
      }
      existing.closed = Boolean(existing.closed || entry.card.closed);
      existing.closedDate = existing.closedDate ?? entry.card.closedDate;
      if (entry.card.closedByGrantor) {
        existing.closedByGrantor = true;
      }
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
    hardPulls: parsedHardPulls.sort((a, b) => b.date.localeCompare(a.date)),
    detectedBureau: firstDetectedBureau || defaultReportBureau,
    skippedNonCardCount,
    skippedInquiryCount,
    unidentifiedCount: dedupedCards.filter((c) => c.unidentified).length,
  };
}

function parseAnyDateValue(val: unknown): string | null {
  if (typeof val === 'number' && Number.isFinite(val)) {
    // Apple Swift Codable default Date = seconds since 2001-01-01 UTC (~1e8..9.99e8 for years 2004..2032)
    if (val >= 100_000_000 && val < 1_000_000_000) {
      return formatYmd(new Date((val + 978307200) * 1000));
    }
    // Unix epoch seconds
    if (val >= 1_000_000_000 && val < 4_200_000_000) {
      return formatYmd(new Date(val * 1000));
    }
    // Unix epoch milliseconds
    if (val >= 1_000_000_000_000 && val < 4_200_000_000_000) {
      return formatYmd(new Date(val));
    }
  }
  if (typeof val === 'string' && val.trim()) {
    const s = val.trim();
    const isoPrefix = s.match(/^(\d{4}-\d{2}-\d{2})T/);
    if (isoPrefix) return isoPrefix[1];
    return parseFlexibleDate(s);
  }
  return null;
}

function parseCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseStructuredExternalData(
  rawText: string,
  fallbackTodayYmd = formatYmd(new Date())
):
  | { mode: 'full_backup'; store: AppStorage }
  | { mode: 'single_profile'; sourcePlayer: 'P1' | 'P2'; profile: ProfileData }
  | { mode: 'external_cards'; cards: UserCard[]; missingDateCount: number }
  | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. JSON formats: Card Pilot Full Backup, Card Pilot Single-Player (P1/P2), or 3rd-party App JSON (e.g. Reward Radar / CardPointers)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown> | unknown[];

      if (!Array.isArray(parsed) && parsed && typeof parsed === 'object') {
        // Card Pilot full P1+P2 backup
        if (
          parsed.P1 &&
          parsed.P2 &&
          typeof parsed.P1 === 'object' &&
          typeof parsed.P2 === 'object' &&
          Array.isArray((parsed.P1 as ProfileData).cards) &&
          Array.isArray((parsed.P2 as ProfileData).cards)
        ) {
          return {
            mode: 'full_backup',
            store: {
              activePlayer: parsed.activePlayer === 'P2' ? 'P2' : 'P1',
              P1: parsed.P1 as ProfileData,
              P2: parsed.P2 as ProfileData,
            },
          };
        }

        // Card Pilot single-player backup (P1 or P2 exported independently)
        if (
          parsed.profile &&
          typeof parsed.profile === 'object' &&
          Array.isArray((parsed.profile as ProfileData).cards)
        ) {
          return {
            mode: 'single_profile',
            sourcePlayer: parsed.exportedPlayer === 'P2' ? 'P2' : 'P1',
            profile: parsed.profile as ProfileData,
          };
        }
      }

      // Extract card list from top-level array or common wrapper keys (cards, userCards, myCards, items, data)
      let rawArray: unknown[] | null = Array.isArray(parsed) ? parsed : null;
      if (!rawArray && parsed && typeof parsed === 'object') {
        for (const key of ['cards', 'userCards', 'myCards', 'wallet', 'items', 'data']) {
          const candidate = (parsed as Record<string, unknown>)[key];
          if (Array.isArray(candidate)) {
            rawArray = candidate;
            break;
          }
        }
      }

      if (rawArray && rawArray.length > 0) {
        const cards: UserCard[] = [];
        let missingDateCount = 0;

        for (const elem of rawArray) {
          if (!elem || typeof elem !== 'object') continue;
          const obj = elem as Record<string, unknown>;

          // Native Card Pilot UserCard array
          if (
            typeof obj.name === 'string' &&
            typeof obj.openedDate === 'string' &&
            typeof obj.issuer === 'string' &&
            typeof obj.reportsToPersonal === 'boolean'
          ) {
            cards.push({
              ...(obj as unknown as UserCard),
              id: typeof obj.id === 'string' && obj.id ? obj.id : crypto.randomUUID(),
            });
            continue;
          }

          const rawName =
            obj.customName ??
            obj.cardName ??
            obj.card_name ??
            obj.displayName ??
            obj.productName ??
            obj.cardTitle ??
            obj.name ??
            obj.title ??
            obj.card;
          if (typeof rawName !== 'string' || !rawName.trim()) continue;

          const rawIssuer = obj.issuer ?? obj.bank ?? obj.institution;
          const fullLookupName =
            typeof rawIssuer === 'string' &&
            rawIssuer.trim() &&
            !rawName.toLowerCase().includes(rawIssuer.trim().toLowerCase())
              ? `${rawIssuer.trim()} ${rawName.trim()}`
              : rawName.trim();

          const rawOpen =
            obj.openedDate ??
            obj.openDate ??
            obj.open_date ??
            obj.dateOpened ??
            obj.date_opened ??
            obj.applicationDate ??
            obj.approvedDate ??
            obj.startDate ??
            obj.anniversaryDate ??
            obj.createdAt ??
            obj.created_at ??
            obj.date;

          let openedYmd = parseAnyDateValue(rawOpen);
          if (!openedYmd) {
            openedYmd = fallbackTodayYmd;
            missingDateCount++;
          }

          const rawFee = obj.annualFee ?? obj.annual_fee ?? obj.fee;
          const explicitFee =
            typeof rawFee === 'number' && Number.isFinite(rawFee)
              ? Math.max(0, rawFee)
              : typeof rawFee === 'string' && /^\$?\d+(?:\.\d+)?$/.test(rawFee.trim())
              ? Math.max(0, Number(rawFee.trim().replace('$', '')))
              : null;

          const closedDate = parseAnyDateValue(
            obj.closedDate ?? obj.closeDate ?? obj.closed_date ?? obj.dateClosed
          ) ?? undefined;

          const isClosed =
            obj.closed === true ||
            obj.isClosed === true ||
            obj.isArchived === true ||
            obj.isActive === false ||
            Boolean(closedDate) ||
            (typeof obj.status === 'string' &&
              /^(?:closed|canceled|cancelled|inactive|已关|关卡)$/i.test(obj.status.trim()));

          const isAu =
            obj.isAu === true ||
            obj.authorizedUser === true ||
            (typeof obj.kind === 'string' && /^au$/i.test(obj.kind)) ||
            (typeof obj.type === 'string' && /authorized|\bau\b|副卡/i.test(obj.type)) ||
            (typeof obj.role === 'string' && /authorized|\bau\b|副卡/i.test(obj.role));

          const isBiz =
            obj.isBusiness === true ||
            (typeof obj.kind === 'string' && /business|biz|商/i.test(obj.kind)) ||
            (typeof obj.type === 'string' && /business|biz|商/i.test(obj.type)) ||
            (typeof obj.cardType === 'string' && /business|biz|商/i.test(obj.cardType));

          const decoratedName = `${fullLookupName}${isAu ? ' (AU)' : isBiz ? ' Business' : ''}`;
          const built = buildUserCardFromNameAndDate(
            decoratedName,
            openedYmd,
            explicitFee,
            isClosed,
            closedDate
          );
          if (built) cards.push(built);
        }

        if (cards.length > 0) {
          return { mode: 'external_cards', cards, missingDateCount };
        }
      }
    } catch {
      // Not valid JSON; continue
    }
  }

  // 2. Header-based CSV (CardPointers / Travel Freely / Notion / Excel / Numbers / future Reward Radar CSV)
  const csvLines = trimmed
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (csvLines.length >= 2 && csvLines[0].includes(',')) {
    const headers = parseCsvRow(csvLines[0]).map((h) => h.toLowerCase().replace(/^\ufeff/, ''));
    const nameCol = headers.findIndex((h) =>
      /^(?:card(?:\s*name)?|name|product(?:\s*name)?|title|custom\s*name|卡名|卡片(?:名称)?)$/.test(h)
    );
    const openCol = headers.findIndex((h) =>
      /^(?:open(?:ed)?(?:\s*date)?|date\s*opened|approved(?:\s*date)?|application\s*date|start\s*date|anniversary(?:\s*date)?|date|开卡(?:日|日期)?)$/.test(
        h
      )
    );

    if (nameCol >= 0 && headers.length >= 2) {
      const issuerCol = headers.findIndex((h) => /^(?:issuer|bank|institution|发卡行|银行)$/.test(h));
      const feeCol = headers.findIndex((h) => /^(?:annual\s*fee|fee|af|年费)$/.test(h));
      const statusCol = headers.findIndex((h) => /^(?:status|state|状态)$/.test(h));
      const closeCol = headers.findIndex((h) =>
        /^(?:close(?:d)?(?:\s*date)?|date\s*closed|关卡(?:日|日期)?)$/.test(h)
      );
      const kindCol = headers.findIndex((h) =>
        /^(?:type|card\s*type|kind|ownership|responsibility|role|类型)$/.test(h)
      );

      const cards: UserCard[] = [];
      let missingDateCount = 0;

      for (let r = 1; r < csvLines.length; r++) {
        const row = parseCsvRow(csvLines[r]);
        const rawName = row[nameCol]?.trim();
        if (!rawName) continue;

        const issuerVal = issuerCol >= 0 ? row[issuerCol]?.trim() : '';
        const fullName =
          issuerVal && !rawName.toLowerCase().includes(issuerVal.toLowerCase())
            ? `${issuerVal} ${rawName}`
            : rawName;

        const openRaw = openCol >= 0 ? row[openCol]?.trim() : '';
        let openYmd = parseAnyDateValue(openRaw);
        if (!openYmd) {
          openYmd = fallbackTodayYmd;
          missingDateCount++;
        }

        const closeRaw = closeCol >= 0 ? row[closeCol]?.trim() : '';
        const closedDate = parseAnyDateValue(closeRaw) ?? undefined;

        const statusRaw = statusCol >= 0 ? row[statusCol]?.trim() : '';
        const isClosed =
          Boolean(closedDate) ||
          /^(?:closed|canceled|cancelled|inactive|archived|已关|关卡)$/i.test(statusRaw);

        const feeRaw = feeCol >= 0 ? row[feeCol]?.trim().replace(/[$,]/g, '') : '';
        const explicitFee =
          feeRaw && /^\d+(?:\.\d+)?$/.test(feeRaw) ? Math.max(0, Math.round(Number(feeRaw))) : null;

        const kindRaw = kindCol >= 0 ? row[kindCol]?.trim() : '';
        const isAu = /authorized|\bau\b|副卡/i.test(kindRaw);
        const isBiz = /business|\bbiz\b|商/i.test(kindRaw);

        const built = buildUserCardFromNameAndDate(
          `${fullName}${isAu ? ' (AU)' : isBiz ? ' Business' : ''}`,
          openYmd,
          explicitFee,
          isClosed,
          closedDate
        );
        if (built) cards.push(built);
      }

      if (cards.length > 0) {
        return { mode: 'external_cards', cards, missingDateCount };
      }
    }
  }

  return null;
}

/**
 * Unified smart text importer: routes CP1 / CP1P sync codes, JSON/CSV backups & app exports,
 * full credit report dumps, or spreadsheet/Notion "Card + Date" lines automatically.
 */
export function smartParseImportText(rawText: string):
  | { mode: 'sync'; store: AppStorage }
  | { mode: 'sync_single'; sourcePlayer: 'P1' | 'P2'; profile: ProfileData }
  | { mode: 'external_cards'; cards: UserCard[]; missingDateCount: number }
  | { mode: 'credit_report'; result: CreditReportParseResult }
  | { mode: 'bulk_lines'; cards: UserCard[] } {
  const trimmed = rawText.trim();
  if (trimmed.startsWith(SINGLE_SYNC_PREFIX)) {
    const single = decodeSingleProfileSyncCode(trimmed);
    if (single) return { mode: 'sync_single', ...single };
  }
  if (trimmed.startsWith(SYNC_PREFIX)) {
    const store = decodeSyncCode(trimmed);
    if (store) return { mode: 'sync', store };
  }

  const structured = parseStructuredExternalData(trimmed);
  if (structured) {
    if (structured.mode === 'full_backup') {
      return { mode: 'sync', store: structured.store };
    }
    if (structured.mode === 'single_profile') {
      return {
        mode: 'sync_single',
        sourcePlayer: structured.sourcePlayer,
        profile: structured.profile,
      };
    }
    return structured;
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
/**
 * Product change (转卡 / PC): same account → keeps open date (5/24 clock, AF anniversary), closed status and
 * shutdown flags; switches the product (catalogId, annual fee, Amex slot, family rules, downgrade path).
 * Name keeps the ORIGINAL product as the left side: "Chase Sapphire Preferred (CSP) → Chase Freedom Unlimited (CFU)".
 */
export function productChangeCard(card: UserCard, catalog: CatalogCard): UserCard {
  if (card.unidentified && !card.catalogId) return upgradeUnidentifiedCard(card, catalog);
  const origin = card.name.split(/\s*(?:->|→)\s*/).filter(Boolean)[0] ?? card.name;
  const originCat = findCatalogCardByText(origin);
  // PC back to the original product → drop the arrow entirely
  const name =
    originCat?.id === catalog.id || origin === catalog.name ? catalog.name : `${origin} → ${catalog.name}`;
  const keepAu = card.kind === 'au';
  return {
    ...card,
    catalogId: catalog.id,
    name,
    issuer: catalog.issuer,
    annualFee: catalog.annualFee,
    amexSlot: catalog.amexSlot,
    reportsToPersonal: keepAu ? true : catalog.reportsToPersonal,
    downgradeTo: catalog.downgradeTo,
    unidentified: false,
  };
}

/** Common real-world PC lanes (DoC / USCardForum DPs) — shown first in the 转卡 dropdown */
const PC_LANES: string[][] = [
  ['chase-csr', 'chase-csp', 'chase-cff', 'chase-cfu', 'chase-freedom-og', 'chase-freedom-rise'],
  ['chase-marriott-boundless', 'chase-marriott-bountiful', 'chase-marriott-bold', 'chase-ritz'],
  ['chase-ihg-premier', 'chase-ihg-traveler'],
  ['chase-ua-gateway', 'chase-ua-explorer', 'chase-ua-quest', 'chase-ua-club'],
  ['chase-sw-plus', 'chase-sw-premier', 'chase-sw-priority'],
  ['chase-cic', 'chase-ciu', 'chase-cip', 'chase-ci-premier', 'chase-csr-biz'],
  ['amex-plat', 'amex-plat-schwab', 'amex-plat-ms', 'amex-gold', 'amex-green'],
  ['amex-aspire', 'amex-surpass', 'amex-hilton'],
  ['amex-brilliant', 'amex-bevy', 'amex-marriott-legacy'],
  ['amex-bce', 'amex-bcp', 'amex-everyday'],
  ['amex-delta-blue', 'amex-delta-gold', 'amex-delta-plat', 'amex-delta-reserve'],
  ['amex-delta-gold-biz', 'amex-delta-plat-biz', 'amex-delta-reserve-biz'],
  ['amex-biz-plat', 'amex-biz-gold', 'amex-biz-green', 'amex-plum'],
  ['citi-strata-elite', 'citi-strata-premier', 'citi-strata', 'citi-custom-cash', 'citi-double-cash', 'citi-syw-legacy'],
  ['citi-aa-mileup', 'citi-aa-plat', 'citi-aa-globe', 'citi-aa-exec'],
  ['boa-123', 'boa-123-affiliate', 'boa-ucr', 'boa-tr', 'boa-pr', 'boa-pre'],
  ['boa-atmos-ascent', 'boa-atmos-summit'],
  ['c1-vx', 'c1-venture', 'c1-ventureone', 'c1-savor', 'c1-quicksilver'],
  ['usb-uar', 'usb-connect', 'usb-go', 'usb-cash-plus', 'usb-smartly', 'usb-shopper'],
  ['wf-autograph', 'wf-autograph-journey', 'wf-active-cash'],
  ['bilt-blue', 'bilt-obsidian', 'bilt-palladium'],
];

/** Plausible PC targets: same issuer & personal/business line (Amex: Charge↔Charge, Credit↔Credit); common PC lane first */
export function getProductChangeCandidates(card: UserCard): { sameFamily: CatalogCard[]; others: CatalogCard[] } {
  const cur = card.catalogId ? CARD_CATALOG.find((c) => c.id === card.catalogId) : undefined;
  const wantKind = card.kind === 'business' ? 'business' : 'personal';
  const pool = CARD_CATALOG.filter(
    (c) =>
      c.issuer === card.issuer &&
      c.id !== card.catalogId &&
      c.kind === wantKind &&
      (card.issuer !== 'Amex' || !card.amexSlot || c.amexSlot === card.amexSlot)
  );
  const lane = cur ? PC_LANES.find((l) => l.includes(cur.id)) : undefined;
  const fam = cur?.family;
  const sameFamily = lane
    ? lane.map((id) => pool.find((c) => c.id === id)).filter((c): c is CatalogCard => Boolean(c))
    : fam
    ? pool.filter((c) => c.family === fam)
    : [];
  const others = pool.filter((c) => !sameFamily.includes(c));
  return { sameFamily, others };
}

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
// Flag bitmask: 1=closed, 2=business, 4=au, 8=reportsToPersonal, 16=unidentified, 32=amexCharge, 64=closedByGrantor
type CompactCatalogTuple = [1, string, string, number, number?, string?];
type CompactCustomTuple = [0, string, IssuerId, string, number, number, string?];
type CompactCardTuple = CompactCatalogTuple | CompactCustomTuple;

type CompactHpTuple = [string, Bureau, (IssuerId | '')?, (0 | 1)?, string?];
type CompactShutdownTuple = [0 | 1, string?];

interface CompactProfile {
  s: string; // state
  b: 0 | 1; // hasBoaRelationship
  a: 0 | 1; // excludeAuFrom524
  c: CompactCardTuple[];
  t?: number; // optional manualHpTotal6m
  m?: Partial<Record<Bureau, number>>; // optional manualHp6m
  h?: CompactHpTuple[]; // optional hardPulls
  x?: Partial<Record<IssuerId, CompactShutdownTuple>>; // optional shutdowns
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
    (card.amexSlot === 'charge' ? 32 : 0) |
    (card.closedByGrantor ? 64 : 0);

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
      ...(flags & 64 ? { closedByGrantor: true } : {}),
    };
  }

  const [, name, issuer, openedDate, flags, annualFee, closedDate] = t;
  if (typeof name !== 'string' || typeof openedDate !== 'string') return null;
  const kind: CardKind = flags & 4 ? 'au' : flags & 2 ? 'business' : 'personal';
  const unidentified = Boolean(flags & 16);
  const amexSlot: AmexSlotType | undefined =
    issuer === 'Amex' ? (flags & 32 ? 'charge' : 'credit') : undefined;
  const arrowRight = name.split(/\s*(?:->|→)\s*/).filter(Boolean);
  const cat = !unidentified
    ? (arrowRight.length >= 2 ? findCatalogCardByText(arrowRight[arrowRight.length - 1]) : undefined) ??
      findCatalogCardByText(name)
    : undefined;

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
    ...(flags & 64 ? { closedByGrantor: true } : {}),
    ...(unidentified ? { unidentified: true } : {}),
  };
}

function packProfile(p: ProfileData): CompactProfile {
  const out: CompactProfile = {
    s: p.state || 'CA',
    b: p.hasBoaRelationship ? 1 : 0,
    a: p.excludeAuFrom524 ? 1 : 0,
    c: p.cards.map(packCard),
  };
  if (typeof p.manualHpTotal6m === 'number' && Number.isFinite(p.manualHpTotal6m)) {
    out.t = Math.max(0, Math.round(p.manualHpTotal6m));
  }
  if (p.manualHp6m && Object.keys(p.manualHp6m).length > 0) {
    const cleanM: Partial<Record<Bureau, number>> = {};
    for (const bur of ['EX', 'EQ', 'TU'] as const) {
      const v = p.manualHp6m[bur];
      if (typeof v === 'number' && Number.isFinite(v)) {
        cleanM[bur] = Math.max(0, Math.round(v));
      }
    }
    if (Object.keys(cleanM).length > 0) out.m = cleanM;
  }
  if (p.hardPulls && p.hardPulls.length > 0) {
    out.h = p.hardPulls.map((hp): CompactHpTuple => {
      const isBiz: 0 | 1 = hp.kind === 'business' ? 1 : 0;
      if (hp.label) return [hp.date, hp.bureau, hp.issuer ?? '', isBiz, hp.label];
      if (isBiz) return [hp.date, hp.bureau, hp.issuer ?? '', 1];
      if (hp.issuer) return [hp.date, hp.bureau, hp.issuer];
      return [hp.date, hp.bureau];
    });
  }
  if (p.shutdowns && Object.keys(p.shutdowns).length > 0) {
    const cleanX: Partial<Record<IssuerId, CompactShutdownTuple>> = {};
    for (const [k, rec] of Object.entries(p.shutdowns)) {
      if (!rec || typeof rec.active !== 'boolean') continue;
      cleanX[k as IssuerId] = rec.date ? [rec.active ? 1 : 0, rec.date] : [rec.active ? 1 : 0];
    }
    if (Object.keys(cleanX).length > 0) out.x = cleanX;
  }
  return out;
}

function unpackProfile(cp: CompactProfile): ProfileData | null {
  if (!cp || typeof cp !== 'object' || !Array.isArray(cp.c)) return null;
  const cards: UserCard[] = [];
  for (const item of cp.c) {
    const c = unpackCard(item);
    if (c) cards.push(c);
  }
  const manualHpTotal6m =
    typeof cp.t === 'number' && Number.isFinite(cp.t) ? Math.max(0, Math.round(cp.t)) : undefined;
  let manualHp6m: Partial<Record<Bureau, number>> | undefined;
  if (cp.m && typeof cp.m === 'object') {
    const cleanM: Partial<Record<Bureau, number>> = {};
    for (const bur of ['EX', 'EQ', 'TU'] as const) {
      const v = cp.m[bur];
      if (typeof v === 'number' && Number.isFinite(v)) {
        cleanM[bur] = Math.max(0, Math.round(v));
      }
    }
    if (Object.keys(cleanM).length > 0) manualHp6m = cleanM;
  }
  let hardPulls: HardPullRecord[] | undefined;
  if (Array.isArray(cp.h) && cp.h.length > 0) {
    const list: HardPullRecord[] = [];
    for (const t of cp.h) {
      if (!Array.isArray(t) || typeof t[0] !== 'string' || !['EX', 'EQ', 'TU'].includes(t[1])) continue;
      list.push({
        id: crypto.randomUUID(),
        date: t[0],
        bureau: t[1],
        ...(t[2] ? { issuer: t[2] as IssuerId } : {}),
        ...(t[3] === 1 ? { kind: 'business' } : {}),
        ...(typeof t[4] === 'string' && t[4] ? { label: t[4] } : {}),
      });
    }
    if (list.length > 0) hardPulls = list;
  }
  let shutdowns: Partial<Record<IssuerId, IssuerShutdownRecord>> | undefined;
  if (cp.x && typeof cp.x === 'object') {
    const cleanX: Partial<Record<IssuerId, IssuerShutdownRecord>> = {};
    for (const [k, tup] of Object.entries(cp.x)) {
      if (!Array.isArray(tup) || (tup[0] !== 0 && tup[0] !== 1)) continue;
      cleanX[k as IssuerId] = {
        active: tup[0] === 1,
        ...(typeof tup[1] === 'string' && tup[1] ? { date: tup[1] } : {}),
      };
    }
    if (Object.keys(cleanX).length > 0) shutdowns = cleanX;
  }
  return {
    state: typeof cp.s === 'string' && cp.s.length === 2 ? cp.s : 'CA',
    hasBoaRelationship: Boolean(cp.b),
    excludeAuFrom524: Boolean(cp.a),
    cards,
    ...(manualHpTotal6m !== undefined ? { manualHpTotal6m } : {}),
    ...(manualHp6m ? { manualHp6m } : {}),
    ...(hardPulls ? { hardPulls } : {}),
    ...(shutdowns ? { shutdowns } : {}),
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

interface CompactSingleSyncPayload {
  p: 'P1' | 'P2';
  d: CompactProfile;
}

export function encodeSingleProfileSyncCode(
  profile: ProfileData,
  sourcePlayer: 'P1' | 'P2'
): string {
  const payload: CompactSingleSyncPayload = {
    p: sourcePlayer,
    d: packProfile(profile),
  };
  return `${SINGLE_SYNC_PREFIX}${utf8ToBase64Url(JSON.stringify(payload))}`;
}

export function decodeSingleProfileSyncCode(
  rawCode: string
): { sourcePlayer: 'P1' | 'P2'; profile: ProfileData } | null {
  try {
    const trimmed = rawCode.trim();
    if (!trimmed.startsWith(SINGLE_SYNC_PREFIX)) return null;
    const json = base64UrlToUtf8(trimmed.slice(SINGLE_SYNC_PREFIX.length).trim());
    const parsed = JSON.parse(json) as CompactSingleSyncPayload;
    const profile = unpackProfile(parsed.d);
    if (!profile) return null;
    return {
      sourcePlayer: parsed.p === 'P2' ? 'P2' : 'P1',
      profile,
    };
  } catch {
    return null;
  }
}

export function buildSingleProfileBackupJson(
  profile: ProfileData,
  player: 'P1' | 'P2',
  exportedAt: string
): SingleProfileBackupJson {
  return {
    kind: 'card_pilot_single_profile_v1',
    exportedPlayer: player,
    exportedAt,
    profile,
  };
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
  lang: Language,
  importedHpCount = 0,
  finalWalletCards?: UserCard[]
): string {
  const en = lang === 'en';
  const closedCount = res.cards.filter((c) => c.closed).length;
  const auCount = res.cards.filter((c) => c.kind === 'au').length;
  const skippedTotal = res.skippedNonCardCount + (importedHpCount > 0 ? 0 : res.skippedInquiryCount);

  const checkCards = finalWalletCards ?? res.cards;
  const autoShutdownHits: { issuer: IssuerId; count: number }[] = [];
  const suspectHits: { issuer: IssuerId; count: number }[] = [];
  const importedIssuers = new Set<IssuerId>(res.cards.map((c) => c.issuer));
  const resolved = resolveIssuerShutdowns({
    state: 'CA',
    hasBoaRelationship: false,
    excludeAuFrom524: false,
    cards: checkCards,
  });
  for (const iss of importedIssuers) {
    const sd = resolved.active[iss];
    if (sd && sd.source === 'auto') {
      autoShutdownHits.push({ issuer: iss, count: sd.grantorClosedCount });
      continue;
    }
    const hint = resolved.singleHints[iss];
    if (hint?.reason === 'mass' && hint.count) {
      suspectHits.push({ issuer: iss, count: hint.count });
    }
  }

  if (en) {
    const parts: string[] = [`Imported ${res.cards.length} credit card${res.cards.length === 1 ? '' : 's'}`];
    const sub: string[] = [];
    if (closedCount > 0) sub.push(`${closedCount} closed`);
    if (auCount > 0) sub.push(`${auCount} AU`);
    if (sub.length > 0) parts[0] += ` (${sub.join(', ')})`;
    if (importedHpCount > 0) {
      parts.push(`synced ${importedHpCount} Hard Pull${importedHpCount === 1 ? '' : 's'}`);
    }
    if (autoShutdownHits.length > 0) {
      const sdLabels = autoShutdownHits
        .map((h) => `${getIssuerLabel(h.issuer, 'en')} (${h.count} grantor-closed)`)
        .join(', ');
      parts.push(`auto-flagged Shutdown blacklist for ${sdLabels}`);
    }
    if (suspectHits.length > 0) {
      const sLabels = suspectHits
        .map((h) => `${getIssuerLabel(h.issuer, 'en')} (${h.count} closed same month)`)
        .join(', ');
      parts.push(`possible shutdown: ${sLabels} — tap the bank tile to mark`);
    }
    if (skippedTotal > 0) {
      parts.push(
        `auto-skipped ${skippedTotal} non-card ${importedHpCount > 0 ? 'loan' : 'loan/HP'} item${
          skippedTotal === 1 ? '' : 's'
        }`
      );
    }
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
  if (importedHpCount > 0) {
    parts.push(`同步带入 ${importedHpCount} 条 Hard Pull`);
  }
  if (autoShutdownHits.length > 0) {
    const sdLabels = autoShutdownHits
      .map((h) => `${getIssuerLabel(h.issuer, 'zh')} (${h.count} 张银行主动关户)`)
      .join('、');
    parts.push(`自动识别 ${sdLabels} 标为杀全家`);
  }
  if (suspectHits.length > 0) {
    const sLabels = suspectHits
      .map((h) => `${getIssuerLabel(h.issuer, 'zh')} (${h.count} 张同月关闭)`)
      .join('、');
    parts.push(`疑似杀全家：${sLabels}，点对应银行卡片可一键标记`);
  }
  if (skippedTotal > 0) {
    parts.push(`已自动过滤 ${skippedTotal} 项${importedHpCount > 0 ? '车贷/房贷' : '车贷/房贷/HP'}`);
  }
  if (res.unidentifiedCount > 0) {
    parts.push(`5/24 已就绪，可在卡包点击「选具体卡种」补全 ${res.unidentifiedCount} 张卡的年费与互斥`);
  }
  return parts.join(' · ');
}
