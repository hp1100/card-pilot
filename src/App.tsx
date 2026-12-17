import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Clock,
  Copy,
  Download,
  FileText,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  CARD_CATALOG,
  getCatalogCardName,
  getIssuerLabel,
  ISSUER_BADGE_COLORS,
} from './data/cardCatalog';
import {
  getBureauAdvice,
  getStateDisplayName,
  isChaseMostlyExOnly,
  US_STATES,
} from './data/stateBureauData';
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
  RuleStatus,
  UserCard,
} from './types';
import {
  buildIcsContent,
  checkTargetCardEligibility,
  computeAnnualFeeTimeline,
  computeBureauHpSnapshot,
  diffDays,
  evaluateAllRules,
  findCatalogCardByText,
  formatYmd,
  get524DropDates,
  getIssuerShutdownMetaCopy,
  getUserCardDisplayName,
  getUserCardDowngrade,
  inferIssuerFromName,
  isCardIn524,
  isCardOpenedBy,
  mergeImportedCards,
  mergeImportedHardPulls,
  parseLocalDate,
  resolveIssuerShutdowns,
  SHUTDOWN_TRACKED_ISSUERS,
} from './utils/ruleEngine';
import {
  buildSingleProfileBackupJson,
  encodeSingleProfileSyncCode,
  encodeSyncCode,
  formatReportImportSummary,
  parseCreditReportText,
  smartParseImportText,
  upgradeUnidentifiedCard,
  productChangeCard,
  getProductChangeCandidates,
} from './utils/creditReportParser';
import { extractTextFromPdfFile } from './utils/pdfExtractor';
import {
  canvasToPngBlob,
  getGaugeSegments,
  renderShareCardCanvas,
  svgElementToImage,
} from './utils/shareCard';

const STORAGE_KEY = 'card_pilot_v1';
const LANG_STORAGE_KEY = 'card_pilot_lang_v1';
const LEGACY_LOCAL_SEED_KEY = 'card_pilot_user_seed_20261215_v2';
const FEE_BANNER_DISMISS_KEY = 'card_pilot_fee_banner_dismissed_v1';

const BUREAU_ISSUERS: { id: IssuerId; label: string }[] = [
  { id: 'Chase', label: 'Chase' },
  { id: 'Amex', label: 'Amex' },
  { id: 'Citi', label: 'Citi' },
  { id: 'BoA', label: 'BoA' },
  { id: 'CapitalOne', label: 'C1' },
  { id: 'USBank', label: 'U.S. Bank' },
  { id: 'Barclays', label: 'Barclays' },
  { id: 'WellsFargo', label: 'WF' },
  { id: 'Bilt', label: 'Bilt' },
];

const BIG_FIVE_ISSUERS = new Set<IssuerId>(['Chase', 'Amex', 'Citi', 'BoA', 'CapitalOne']);

const CARD_SURFACE =
  'bg-white border border-zinc-200/80 rounded-xl p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]';

type QuickPickGroupKey = 'Chase' | 'Amex' | 'Citi' | 'BoA' | 'Others';

const POPULAR_QUICK_PICKS: Record<
  QuickPickGroupKey,
  { id: string; zh: string; en: string }[]
> = {
  Chase: [
    { id: 'chase-csp', zh: 'CSP', en: 'CSP' },
    { id: 'chase-csr', zh: 'CSR', en: 'CSR' },
    { id: 'chase-cff', zh: 'CFF', en: 'CFF' },
    { id: 'chase-cfu', zh: 'CFU', en: 'CFU' },
    { id: 'chase-hyatt', zh: 'Hyatt 凯悦', en: 'Hyatt' },
    { id: 'chase-ihg-premier', zh: 'IHG Premier', en: 'IHG Premier' },
    { id: 'chase-marriott-boundless', zh: 'Boundless 万豪', en: 'Boundless' },
    { id: 'chase-ritz', zh: 'Ritz 栗子', en: 'Ritz-Carlton' },
    { id: 'chase-ua-explorer', zh: 'UA Explorer', en: 'UA Explorer' },
    { id: 'chase-amazon', zh: 'Amazon Prime', en: 'Amazon Prime' },
    { id: 'chase-cic', zh: 'CIC 商', en: 'Ink Cash (Biz)' },
    { id: 'chase-ciu', zh: 'CIU 商', en: 'Ink Unlim (Biz)' },
    { id: 'chase-cip', zh: 'CIP 商', en: 'Ink Pref (Biz)' },
  ],
  Amex: [
    { id: 'amex-plat', zh: 'Plat 普白', en: 'Platinum' },
    { id: 'amex-plat-schwab', zh: '嘉信白', en: 'Schwab Plat' },
    { id: 'amex-plat-ms', zh: '大摩白', en: 'MS Plat' },
    { id: 'amex-gold', zh: 'Gold 金卡', en: 'Gold' },
    { id: 'amex-green', zh: 'Green 绿卡', en: 'Green' },
    { id: 'amex-aspire', zh: 'Aspire 水钻', en: 'Hilton Aspire' },
    { id: 'amex-surpass', zh: 'Surpass', en: 'Hilton Surpass' },
    { id: 'amex-hilton', zh: 'Hilton 无年费', en: 'Hilton $0' },
    { id: 'amex-brilliant', zh: '大聪明', en: 'Brilliant' },
    { id: 'amex-bce', zh: 'BCE', en: 'BCE' },
    { id: 'amex-delta-gold', zh: 'Delta Gold', en: 'Delta Gold' },
    { id: 'amex-biz-plat', zh: '商白 Biz Plat', en: 'Biz Platinum' },
    { id: 'amex-biz-gold', zh: '商金 Biz Gold', en: 'Biz Gold' },
    { id: 'amex-bbp', zh: 'BBP 商', en: 'BBP (Biz)' },
    { id: 'amex-marriott-biz', zh: '万豪商卡', en: 'Marriott Biz' },
  ],
  Citi: [
    { id: 'citi-strata-premier', zh: 'Strata Premier', en: 'Strata Premier' },
    { id: 'citi-strata-elite', zh: 'Strata Elite', en: 'Strata Elite' },
    { id: 'citi-custom-cash', zh: 'Custom Cash', en: 'Custom Cash' },
    { id: 'citi-double-cash', zh: 'Double Cash', en: 'Double Cash' },
    { id: 'citi-aa-plat', zh: 'AA Platinum', en: 'AA Platinum' },
    { id: 'citi-aa-mileup', zh: 'AA MileUp', en: 'AA MileUp' },
    { id: 'citi-costco', zh: 'Costco', en: 'Costco Visa' },
    { id: 'citi-aa-biz', zh: 'AA 商卡', en: 'AA Biz' },
  ],
  BoA: [
    { id: 'boa-123', zh: 'BoA 123', en: 'BoA 123' },
    { id: 'boa-pr', zh: 'Premium ($95)', en: 'Premium ($95)' },
    { id: 'boa-pre', zh: 'PR Elite ($550)', en: 'PR Elite ($550)' },
    { id: 'boa-tr', zh: 'Travel Rewards', en: 'Travel Rewards' },
    { id: 'boa-atmos-ascent', zh: 'Atmos Ascent', en: 'Atmos Ascent' },
    { id: 'boa-atmos-summit', zh: 'Atmos Summit', en: 'Atmos Summit' },
    { id: 'boa-atmos-biz', zh: 'Atmos 商卡', en: 'Atmos Biz' },
    { id: 'boa-biz-123', zh: 'BoA 123 商', en: 'Biz Cash 123' },
  ],
  Others: [
    { id: 'c1-vx', zh: 'Venture X', en: 'Venture X' },
    { id: 'c1-venture', zh: 'Venture ($95)', en: 'Venture ($95)' },
    { id: 'c1-savor', zh: 'C1 Savor', en: 'C1 Savor' },
    { id: 'bilt-blue', zh: 'Bilt Blue ($0)', en: 'Bilt Blue ($0)' },
    { id: 'bilt-obsidian', zh: 'Bilt Obsidian', en: 'Bilt Obsidian' },
    { id: 'bilt-palladium', zh: 'Bilt Palladium', en: 'Bilt Palladium' },
    { id: 'usb-cash-plus', zh: 'USB Cash+', en: 'USB Cash+' },
    { id: 'usb-connect', zh: 'USB Connect', en: 'USB Connect' },
    { id: 'wf-autograph', zh: 'WF Autograph', en: 'WF Autograph' },
    { id: 'discover-it', zh: 'Discover it', en: 'Discover it' },
    { id: 'barclays-aviator-red', zh: 'Barclays 红飞', en: 'Aviator Red' },
    { id: 'other-apple-card', zh: 'Apple Card', en: 'Apple Card' },
  ],
};

/**
 * Bank tile headline — "metric + unit" pattern (Stripe / Vercel / Linear dashboards):
 * the number always comes FIRST so every tile's figure starts on the same left edge,
 * and any word (卡槽 / 全行 / 天 / 通过 / slots / clear) becomes ONE muted suffix unit
 * (~0.75× size, medium weight, 4px gap), e.g. "4/5 卡槽", "0/65 天".
 */
const TILE_LABEL_TOKEN_RE = /^(?:[\u4e00-\u9fff]+|[A-Za-z]{2,}|\(\d+m\))$/;
const TILE_LABEL_SPLIT_RE = /([\u4e00-\u9fff]+|[A-Za-z]{2,}|\(\d+m\))/;

function renderTileHeadline(text: string): React.ReactNode {
  // Non-metric headlines (e.g. shutdown "7年观察期" / "期限不定") stay as one phrase
  if (!/\d\s*\/\s*\d/.test(text)) {
    return <span className="text-[15px]">{text}</span>;
  }
  const parts = text
    .split(TILE_LABEL_SPLIT_RE)
    .map((p) => p.trim())
    .filter(Boolean);
  const metric = parts.filter((p) => !TILE_LABEL_TOKEN_RE.test(p)).join(' ');
  const unit = parts
    .filter((p) => TILE_LABEL_TOKEN_RE.test(p))
    .map((p) => (/^[A-Z][a-z]+$/.test(p) ? p.toLowerCase() : p))
    .join(' ');
  return (
    <>
      <span>{metric}</span>
      {unit && (
        <span className="ml-1 text-[13px] font-medium tracking-normal text-zinc-500">{unit}</span>
      )}
    </>
  );
}

/** Segmented quota bar: one segment per allowed card (limit 0 → single "should be empty" segment) */
const GaugeBar: React.FC<{ used: number; limit: number; status: RuleStatus }> = ({ used, limit, status }) => {
  const { total, filled } = getGaugeSegments(used, limit);
  const fillCls =
    status === 'blocked' ? 'bg-rose-500' : status === 'warn' ? 'bg-amber-500' : 'bg-zinc-800';
  return (
    <div className="mt-1.5 flex gap-[3px]" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={`h-1 flex-1 rounded-full ${i < filled ? fillCls : 'bg-zinc-200'}`} />
      ))}
    </div>
  );
};

const PHONE_LINK_SPLIT_RE = /(\b(?:1-)?8\d{2}-\d{3}-\d{4}\b)/g;
const PHONE_LINK_TEST_RE = /^(?:1-)?8\d{2}-\d{3}-\d{4}$/;

function renderWithPhoneLinks(text: string): React.ReactNode {
  if (!/\b8\d{2}-\d{3}-\d{4}\b/.test(text)) return text;
  const parts = text.split(PHONE_LINK_SPLIT_RE);
  return parts.map((part, idx) => {
    if (PHONE_LINK_TEST_RE.test(part)) {
      const digits = part.replace(/^1-/, '').replace(/-/g, '');
      return (
        <a
          key={idx}
          href={`tel:+1${digits}`}
          className="font-medium underline decoration-zinc-300 underline-offset-2 hover:text-zinc-950 hover:decoration-zinc-600 transition-colors tabular-nums"
        >
          {part}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/**
 * Uniform 18x18px (1:1 squircle) official vector brand app-icons
 * 100% inline SVG, zero external network requests, identical 18x18 footprint & vertical text alignment.
 */
const IssuerMark: React.FC<{ issuer: IssuerId }> = ({ issuer }) => {
  const box = 'w-[18px] h-[18px] rounded-[4.5px] overflow-hidden shrink-0';
  switch (issuer) {
    case 'Chase':
      return (
        <svg viewBox="0 0 24 24" className={box} aria-hidden="true">
          <rect width="24" height="24" fill="#117ACA" />
          <g transform="translate(4.2 4.2) scale(0.65)">
            <path
              fill="#FFFFFF"
              d="M0 15.415c0 .468.38.85.848.85h5.937V.575L0 7.72v7.695m15.416 8.582c.467 0 .846-.38.846-.849v-5.937H.573l7.146 6.785h7.697M24 8.587a.844.844 0 0 0-.847-.846h-5.938V23.43l6.782-7.148L24 8.586M8.585.003a.847.847 0 0 0-.847.847v5.94h15.688L16.282.003H8.585Z"
            />
          </g>
        </svg>
      );
    case 'Amex':
      return (
        <svg viewBox="0 0 24 24" className={box} aria-hidden="true">
          <rect width="24" height="24" fill="#FFFFFF" />
          <path
            fill="#006FCF"
            d="M16.015 14.378c0-.32-.135-.496-.344-.622-.21-.12-.464-.135-.81-.135h-1.543v2.82h.675v-1.027h.72c.24 0 .39.024.478.125.12.13.104.38.104.55v.35h.66v-.555c-.002-.25-.017-.376-.108-.516-.06-.08-.18-.18-.33-.234l.02-.008c.18-.072.48-.297.48-.747zm-.87.407l-.028-.002c-.09.053-.195.058-.33.058h-.81v-.63h.824c.12 0 .24 0 .33.05.098.048.156.147.15.255 0 .12-.045.215-.134.27zM20.297 15.837H19v.6h1.304c.676 0 1.05-.278 1.05-.884 0-.28-.066-.448-.187-.582-.153-.133-.392-.193-.73-.207l-.376-.015c-.104 0-.18 0-.255-.03-.09-.03-.15-.105-.15-.21 0-.09.017-.166.09-.21.083-.046.177-.066.272-.06h1.23v-.602h-1.35c-.704 0-.958.437-.958.84 0 .9.776.855 1.407.87.104 0 .18.015.225.06.046.03.082.106.082.18 0 .077-.035.15-.08.18-.06.053-.15.07-.277.07zM0 0v10.096L.81 8.22h1.75l.225.464V8.22h2.043l.45 1.02.437-1.013h6.502c.295 0 .56.057.756.236v-.23h1.787v.23c.307-.17.686-.23 1.12-.23h2.606l.24.466v-.466h1.918l.254.465v-.466h1.858v3.948H20.87l-.36-.6v.585h-2.353l-.256-.63h-.583l-.27.614h-1.213c-.48 0-.84-.104-1.08-.24v.24h-2.89v-.884c0-.12-.03-.12-.105-.135h-.105v1.036H6.067v-.48l-.21.48H4.69l-.202-.48v.465H2.235l-.256-.624H1.4l-.256.624H0V24h24v-7.108c-.48.135-.827.18-1.187.18H21.09v-.255c-.21.165-.57.255-.914.255H14.71v-.9c0-.12-.018-.12-.12-.12h-.075v1.022h-1.8v-1.066c-.298.136-.643.15-.928.136h-.214v.915h-2.18l-.54-.617-.57.6H4.742v-3.93h3.61l.518.602.554-.6h2.412c.28 0 .74.03.942.225v-.24h2.177c.202 0 .644.045.903.225v-.24h3.265v.24c.163-.164.508-.24.803-.24h1.89v.24c.194-.15.464-.24.84-.24H24V0H0zM21.156 14.955c.004.005.006.012.01.016.01.01.024.01.032.02l-.042-.035zM23.828 13.082h.065v.555h-.065zM23.865 15.03v-.005c-.03-.025-.046-.048-.075-.07-.15-.153-.39-.215-.764-.225l-.36-.012c-.12 0-.194-.007-.27-.03-.09-.03-.15-.105-.15-.21 0-.09.03-.16.09-.204.076-.045.15-.05.27-.05h1.223v-.588h-1.283c-.69 0-.96.437-.96.84 0 .9.78.855 1.41.87.104 0 .18.015.224.06.046.03.076.106.076.18 0 .07-.034.138-.09.18-.045.056-.136.07-.27.07h-1.288v.605h1.287c.42 0 .734-.118.9-.36h.03c.09-.134.135-.3.135-.523 0-.24-.045-.39-.135-.526zM18.597 14.208v-.583h-2.235V16.458h2.235v-.585h-1.57v-.57h1.533v-.584h-1.532v-.51M13.51 8.787h.685V11.6h-.684zM13.126 9.543l-.007.006c0-.314-.13-.5-.34-.624-.217-.125-.47-.135-.81-.135H10.43v2.82h.674v-1.034h.72c.24 0 .39.03.487.12.122.136.107.378.107.548v.354h.677v-.553c0-.25-.016-.375-.11-.516-.09-.107-.202-.19-.33-.237.172-.07.472-.3.472-.75zm-.855.396h-.015c-.09.054-.195.056-.33.056H11.1v-.623h.825c.12 0 .24.004.33.05.09.04.15.128.15.25s-.047.22-.134.266zM15.92 9.373h.632v-.6h-.644c-.464 0-.804.105-1.02.33-.286.3-.362.69-.362 1.11 0 .512.123.833.36 1.074.232.238.645.31.97.31h.78l.255-.627h1.39l.262.627h1.36v-2.11l1.272 2.11h.95l.002.002V8.786h-.684v1.963l-1.18-1.96h-1.02V11.4L18.11 8.744h-1.004l-.943 2.22h-.3c-.177 0-.362-.03-.468-.134-.125-.15-.186-.36-.186-.662 0-.285.08-.51.194-.63.133-.135.272-.165.516-.165zm1.668-.108l.464 1.118v.002h-.93l.466-1.12zM2.38 10.97l.254.628H4V9.393l.972 2.205h.584l.973-2.202.015 2.202h.69v-2.81H6.118l-.807 1.904-.876-1.905H3.343v2.663L2.205 8.787h-.997L.01 11.597h.72l.26-.626h1.39zm-.688-1.705l.46 1.118-.003.002h-.915l.457-1.12zM11.856 13.62H9.714l-.85.923-.825-.922H5.346v2.82H8l.855-.932.824.93h1.302v-.94h.838c.6 0 1.17-.164 1.17-.945l-.006-.003c0-.78-.598-.93-1.128-.93zM7.67 15.853l-.014-.002H6.02v-.557h1.47v-.574H6.02v-.51H7.7l.733.82-.764.824zm2.642.33l-1.03-1.147 1.03-1.108v2.253zm1.553-1.258h-.885v-.717h.885c.24 0 .42.098.42.344 0 .243-.15.372-.42.372zM9.967 9.373v-.586H7.73V11.6h2.237v-.58H8.4v-.564h1.527V9.88H8.4v-.507"
          />
        </svg>
      );
    case 'Citi':
      return (
        <svg viewBox="0 0 24 24" className={box} aria-hidden="true">
          <rect width="24" height="24" fill="#052C5C" />
          <g transform="translate(2.5 6.4) scale(0.34)">
            <g transform="translate(-16.5485 -28.4944)">
              <path
                d="M16.549,50.274C16.549,44.5 21.277,40.005 27.438,40.005C31.004,40.005 34.259,41.593 36.119,43.996L33.445,46.67C32.736,45.762 31.831,45.026 30.798,44.516C29.765,44.006 28.629,43.736 27.477,43.725C23.796,43.725 20.85,46.477 20.85,50.274C20.85,54.111 23.796,56.863 27.477,56.863C28.671,56.861 29.848,56.584 30.917,56.053C31.985,55.522 32.917,54.751 33.639,53.801L36.274,56.398C34.492,58.917 31.081,60.583 27.438,60.583C21.277,60.583 16.549,56.088 16.549,50.274Z"
                fill="#FFFFFF"
              />
              <rect x="39.762" y="40.702" width="4.224" height="19.183" fill="#FFFFFF" />
              <path
                d="M51.854,54.731L51.854,44.268L47.242,44.268L47.242,40.702L52.047,40.702L52.047,36.594L56,34.656L56,40.702L62.279,40.702L62.279,44.268L56,44.268L56,54.034C56,55.971 57.086,56.824 59.14,56.824C60.208,56.829 61.266,56.605 62.24,56.165L62.24,59.808C61.019,60.344 59.697,60.608 58.364,60.583C54.605,60.583 51.854,58.529 51.854,54.731Z"
                fill="#FFFFFF"
              />
              <rect x="65.612" y="40.702" width="4.224" height="19.183" fill="#FFFFFF" />
              <path
                d="M54.76,28.494C58.23,28.486 61.65,29.313 64.732,30.905C67.815,32.497 70.469,34.807 72.471,37.641L67.549,37.641C65.936,35.847 63.964,34.414 61.761,33.432C59.557,32.451 57.172,31.943 54.76,31.943C52.348,31.943 49.963,32.451 47.76,33.432C45.557,34.414 43.585,35.847 41.971,37.641L37.05,37.641C39.051,34.807 41.706,32.497 44.788,30.905C47.871,29.313 51.291,28.486 54.76,28.494Z"
                fill="#FF3C28"
              />
            </g>
          </g>
        </svg>
      );
    case 'BoA':
      return (
        <svg
          viewBox="0 0 24 24"
          className={`${box} ring-1 ring-inset ring-zinc-200/90`}
          aria-hidden="true"
        >
          <rect width="24" height="24" fill="#FFFFFF" />
          <g transform="translate(2.7 6.95) scale(0.14)">
            <g transform="translate(-587 0)">
              <path
                d="M653.3 72.1c21-18 50.5-35.5 66.7-41.8-2.5-1.6-6.4-3.9-10.8-6.4-20.9 6.9-45.3 22.2-67.1 39.5 3.7 2.8 7.6 5.7 11.2 8.7z"
                fill="#E31837"
              />
              <path
                d="M643.7 23.2c-3.1-1.5-6.5-2.9-9.1-4.1-7.9 3.9-18.2 9.8-31.2 19.1 2.8 1.5 5.8 3.3 9 5.1 10-7.4 20.1-14.4 31.3-20.1z"
                fill="#012169"
              />
              <path
                d="M662.4 14.6c-3.8-2.1-17-7-26.1-9.1-2.7 1-6.5 2.5-9.1 3.6 3.3.9 15.6 4.2 26.1 9.5 2.7-1.3 6.5-2.9 9.1-4z"
                fill="#E31837"
              />
              <path
                d="M617.7 13.3c-11.7 5.4-24 12.8-30.7 17.1 2.4 1.1 4.8 2 8.1 3.6 14.8-10 26.4-16.1 31-18.1-3.3-1.2-6.4-2-8.4-2.6z"
                fill="#012169"
              />
              <path
                d="M671.2 11.5c2.7-.9 5.8-1.7 8.5-2.5-7.8-3.3-17.6-6.8-26.4-9-1.4.4-5.6 1.5-8.5 2.4 3 .9 12.9 3.2 26.4 9.1zm-49.3 37.6c3.2 1.9 6.6 4.5 9.9 6.7 21.9-17 43.5-30.1 67.2-37.5-3.3-1.7-6.2-3.2-9.9-5-14.2 3.6-38.5 13.3-67.2 35.8z"
                fill="#E31837"
              />
            </g>
          </g>
        </svg>
      );
    case 'CapitalOne':
      return (
        <svg
          viewBox="0 0 24 24"
          className={`${box} ring-1 ring-inset ring-zinc-200/90`}
          aria-hidden="true"
        >
          <rect width="24" height="24" fill="#FFFFFF" />
          <g transform="translate(2.3 5.5) scale(0.088)">
            <g transform="translate(-185 0)">
              <path
                d="M283.7,108.5h-.1c-17.8,12.6-38.8,25.8-61.5,39.7l-.9.5a.7.7,0,1,0,.8,1.1l.7-.4c19.3-10,41.4-21.9,63.6-34.2l.4-.2A24.7,24.7,0,0,1,283.7,108.5ZM400.5,13.9c-28-30.9-208.6-3.1-285.3,13.7l-1.8.4a.8.8,0,0,0-.6.8.6.6,0,0,0,.8.5l1.8-.3C179,17.7,311.3,2,339.7,30.2c8.7,8.6,6.7,19.7-3.4,32.8a25.7,25.7,0,0,1,11,15.8C386.6,52.7,413,27.7,400.5,13.9Z"
                fill="#D03027"
              />
            </g>
          </g>
        </svg>
      );
    default:
      return (
        <svg
          viewBox="0 0 24 24"
          className={`${box} ring-1 ring-inset ring-zinc-200/90`}
          aria-hidden="true"
        >
          <rect width="24" height="24" fill="#FFFFFF" />
          <g transform="translate(2.43 4.08) scale(0.22)">
            <polygon points="0 54.5 43.5 72 87 54.5 87 0 0 0 0 54.5" fill="#CF2A36" />
            <path
              d="M63.83,85.76c-1.9,3.15-6.08,4.47-9.74,4.47-8.87,0-13.85-6.45-13.85-14.21V53H51.38V73.67c0,3.52,1.9,6.3,5.86,6.3,3.74,0,6.08-2.56,6.08-6.22V53H74.46V82.9a58.43,58.43,0,0,0,.36,6.52H64.13A25.91,25.91,0,0,1,63.83,85.76Z"
              transform="translate(-30.74 -38.59)"
              fill="#FFFFFF"
            />
            <path
              d="M88.31,77.41c.15,2.49,1.91,4.91,5.72,4.91,2.86,0,4.25-1.54,4.25-3.15,0-1.32-.88-2.42-3.59-3l-4.18-1C82.75,73.53,79.67,69.13,79.67,64c0-6.66,5.86-12.09,14-12.09,10.55,0,14.22,6.6,14.58,10.85L99,64.44A4.78,4.78,0,0,0,93.81,60c-2.13,0-4,1.25-4,3.15,0,1.54,1.25,2.42,2.86,2.71l4.84,1c7.54,1.53,11.2,6.08,11.2,11.42,0,6.23-4.76,12.31-14.5,12.31-11.43,0-15.09-7.4-15.39-11.43Z"
              transform="translate(-30.74 -38.59)"
              fill="#FFFFFF"
            />
          </g>
        </svg>
      );
  }
};

function createEmptyProfile(): ProfileData {
  return {
    state: 'CA',
    hasBoaRelationship: true,
    excludeAuFrom524: false,
    cards: [],
  };
}

const LEGACY_CATALOG_FEE_NAMES = new Set([
  'Amex Hilton Honors (无年费)',
  'Amex Hilton Honors ($0 AF)',
  'Amex Marriott Bonvoy ($95 老版 SPG / 转卡版)',
  'Amex Marriott Bonvoy ($95 Legacy SPG / PC Only)',
  'Citi Strata (无年费 · 原 Rewards+)',
  'Citi Strata ($0 AF · Formerly Rewards+)',
  'Capital One Spark Cash Plus ($150 Charge)',
  'Capital One Venture Business ($95 · 不上个人信报)',
  'Capital One Venture Business ($95 · No Personal Reporting)',
  'Wells Fargo Choice Privileges Select ($95)',
  'Wells Fargo One Key+ ($99)',
  'Barclays Wyndham Earner Plus ($75)',
]);

function formatCardWithFee(label: string, fee: number): string {
  if (new RegExp(`\\$\\s*${fee}\\b`).test(label)) return label;
  return `${label} ($${fee})`;
}

function migrateProfileCards(cards: UserCard[]): UserCard[] {
  return cards.map((c) => {
    if (c.unidentified && !c.catalogId) return c;
    const cat = c.catalogId
      ? CARD_CATALOG.find((x) => x.id === c.catalogId)
      : findCatalogCardByText(c.name);
    if (!cat) return c;
    return {
      ...c,
      name: LEGACY_CATALOG_FEE_NAMES.has(c.name) ? cat.name : c.name,
      catalogId: cat.id,
      downgradeTo: cat.downgradeTo,
      amexSlot: c.amexSlot ?? cat.amexSlot,
    };
  });
}

function loadInitialLanguage(): Language {
  try {
    const urlLang = new URLSearchParams(window.location.search).get('lang');
    if (urlLang === 'en' || urlLang === 'zh') return urlLang;
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // Ignore storage/URL errors
  }
  return 'zh';
}

function loadInitialStorage(): AppStorage {
  try {
    if (localStorage.getItem(LEGACY_LOCAL_SEED_KEY)) {
      localStorage.removeItem(LEGACY_LOCAL_SEED_KEY);
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(FEE_BANNER_DISMISS_KEY);
      return {
        activePlayer: 'P1',
        P1: createEmptyProfile(),
        P2: createEmptyProfile(),
      };
    }

    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppStorage;
      if (parsed && parsed.P1 && parsed.P2) {
        return {
          ...parsed,
          P1: { ...parsed.P1, cards: migrateProfileCards(parsed.P1.cards || []) },
          P2: { ...parsed.P2, cards: migrateProfileCards(parsed.P2.cards || []) },
        };
      }
    }
  } catch {
    // Fallback to clean state
  }
  return {
    activePlayer: 'P1',
    P1: createEmptyProfile(),
    P2: createEmptyProfile(),
  };
}

function buildSampleCards(today = new Date()): UserCard[] {
  const shiftMonths = (monthsAgo: number, day = 12) => {
    const d = new Date(today.getFullYear(), today.getMonth() - monthsAgo, day);
    return formatYmd(d);
  };

  const picks: { id: string; date: string }[] = [
    { id: 'chase-csr', date: shiftMonths(11, 28) },
    { id: 'amex-aspire', date: shiftMonths(10, 15) },
    { id: 'chase-cic', date: shiftMonths(7, 8) },
    { id: 'amex-gold', date: shiftMonths(5, 20) },
    { id: 'citi-strata-premier', date: shiftMonths(22, 18) },
  ];

  return picks.map(({ id, date }) => {
    const cat = CARD_CATALOG.find((c) => c.id === id)!;
    return {
      id: crypto.randomUUID(),
      catalogId: cat.id,
      name: cat.name,
      issuer: cat.issuer,
      openedDate: date,
      kind: cat.kind,
      annualFee: cat.annualFee,
      amexSlot: cat.amexSlot,
      reportsToPersonal: cat.reportsToPersonal,
      downgradeTo: cat.downgradeTo,
    };
  });
}

function getStatusStyles(
  lang: Language
): Record<RuleStatus, { dot: string; badge: string; text: string }> {
  const en = lang === 'en';
  return {
    ok: {
      dot: 'bg-emerald-500',
      badge: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
      text: en ? 'Clear' : '可申',
    },
    warn: {
      dot: 'bg-amber-500',
      badge: 'bg-amber-50 text-amber-700 border-amber-200/80',
      text: en ? 'Watch' : '留意',
    },
    blocked: {
      dot: 'bg-rose-500',
      badge: 'bg-rose-50 text-rose-700 border-rose-200/80',
      text: en ? 'Blocked' : '受限',
    },
  };
}

type WalletFilter = 'all' | 'in524' | 'active' | 'business' | 'closed';
type MobileTab = 'rules' | 'wallet' | 'fees';

export const App: React.FC = () => {
  const [lang, setLang] = useState<Language>(() => loadInitialLanguage());
  const [store, setStore] = useState<AppStorage>(() => loadInitialStorage());
  const [mobileTab, setMobileTab] = useState<MobileTab>(() =>
    loadInitialStorage().P1.cards.length === 0 ? 'wallet' : 'rules'
  );
  const [selectedBureauIssuer, setSelectedBureauIssuer] = useState<IssuerId>('Chase');
  const [issuerFilterMode, setIssuerFilterMode] = useState<'single' | 'other_group'>('single');
  const [targetCardId, setTargetCardId] = useState<string>('');
  const [walletFilter, setWalletFilter] = useState<WalletFilter>('all');
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [simDateYmd, setSimDateYmd] = useState<string>(() => formatYmd(new Date()));
  const [simBarOpen, setSimBarOpen] = useState(false);
  const [shutdownBarOpen, setShutdownBarOpen] = useState(false);
  const [addFormManualOpen, setAddFormManualOpen] = useState(false);
  const [showAllFees, setShowAllFees] = useState(false);
  const [feeHighlight, setFeeHighlight] = useState(false);
  const [dismissedFeeSig, setDismissedFeeSig] = useState<string>(() => {
    try {
      return localStorage.getItem(FEE_BANNER_DISMISS_KEY) || '';
    } catch {
      return '';
    }
  });

  // Quick-add form state
  const [quickPickOpen, setQuickPickOpen] = useState(false);
  const [quickPickGroup, setQuickPickGroup] = useState<QuickPickGroupKey>('Chase');
  const [quickIsAu, setQuickIsAu] = useState(false);
  const [quickIsClosed, setQuickIsClosed] = useState(false);
  const [lastQuickAdded, setLastQuickAdded] = useState<{
    id: string;
    zh: string;
    en: string;
  } | null>(null);
  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [pickedCatalog, setPickedCatalog] = useState<CatalogCard | null>(null);
  const [openedDate, setOpenedDate] = useState(() => formatYmd(new Date()));
  const [kind, setKind] = useState<CardKind>('personal');
  const [annualFee, setAnnualFee] = useState<string>('0');
  const [amexSlot, setAmexSlot] = useState<AmexSlotType>('credit');

  // Inline card edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editFee, setEditFee] = useState('0');
  const [editKind, setEditKind] = useState<CardKind>('personal');
  const [editFeeOpen, setEditFeeOpen] = useState(false);

  // Smart Import (PDF / Credit Report / Bulk Paste / Sync Code) drawer state
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [importReportHps, setImportReportHps] = useState(true);
  const [pdfParsing, setPdfParsing] = useState(false);
  const [pdfDragActive, setPdfDragActive] = useState(false);
  const [importNotice, setImportNotice] = useState<{
    tone: 'ok' | 'warn';
    zh: string;
    en: string;
  } | null>(null);

  // Optional Hard Pull (single total by default, or split by EX/EQ/TU) & unapproved Application inline bar state
  const [hpBarOpen, setHpBarOpen] = useState(false);
  const [hpSplitDraft, setHpSplitDraft] = useState(false);
  const [unapprovedFormOpen, setUnapprovedFormOpen] = useState(false);
  const [showReportHpDetails, setShowReportHpDetails] = useState(false);
  const [hpFormTarget, setHpFormTarget] = useState<
    'Citi_personal' | 'Citi_business' | 'USBank' | 'Chase' | 'BoA' | 'Other'
  >('Citi_personal');
  const [hpFormBureau, setHpFormBureau] = useState<Bureau>('EX');
  const [hpFormDate, setHpFormDate] = useState(() => formatYmd(new Date()));
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const pasteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const walletMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const feeSectionRef = useRef<HTMLElement | null>(null);

  const en = lang === 'en';
  const statusStyles = useMemo(() => getStatusStyles(lang), [lang]);

  useEffect(() => {
    try {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // Ignore storage errors
    }
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title =
      lang === 'en'
        ? 'Card Pilot — Credit Card Velocity Rules · Bureau Freeze · Annual Fee Calendar'
        : 'Card Pilot — 美卡申卡排雷 · 按州锁局 · 年费降级日历';
  }, [lang]);

  useEffect(() => {
    try {
      if (localStorage.getItem(LEGACY_LOCAL_SEED_KEY)) {
        localStorage.removeItem(LEGACY_LOCAL_SEED_KEY);
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(FEE_BANNER_DISMISS_KEY);
        setStore({
          activePlayer: 'P1',
          P1: createEmptyProfile(),
          P2: createEmptyProfile(),
        });
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignore storage quota errors
    }
  }, [store]);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
      if (walletMenuRef.current && !walletMenuRef.current.contains(e.target as Node)) {
        setWalletMenuOpen(false);
      }
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const profile = store[store.activePlayer];

  const updateProfile = (patch: Partial<ProfileData>) => {
    setStore((prev) => ({
      ...prev,
      [prev.activePlayer]: {
        ...prev[prev.activePlayer],
        ...patch,
      },
    }));
  };

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return CARD_CATALOG.filter((c) => !c.discontinued).slice(0, 8);
    return CARD_CATALOG.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.nameEn && c.nameEn.toLowerCase().includes(q)) ||
        c.issuer.toLowerCase().includes(q) ||
        c.aliases.some((a) => a.includes(q))
    ).slice(0, 8);
  }, [query]);

  const handleSelectCatalog = (item: CatalogCard) => {
    setPickedCatalog(item);
    setQuery(getCatalogCardName(item, lang));
    setKind(item.kind);
    setAnnualFee(String(item.annualFee));
    if (item.amexSlot) setAmexSlot(item.amexSlot);
    setDropdownOpen(false);
  };

  const handleAddCard = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = query.trim();
    if (!cleanName || !openedDate) return;

    const matched =
      pickedCatalog &&
      (pickedCatalog.name === cleanName || pickedCatalog.nameEn === cleanName)
        ? pickedCatalog
        : findCatalogCardByText(cleanName);

    const issuer: IssuerId = matched ? matched.issuer : inferIssuerFromName(cleanName);
    const resolvedKind: CardKind =
      pickedCatalog ? kind : matched && kind === 'personal' ? matched.kind : kind;
    const resolvedFee =
      pickedCatalog || annualFee !== '0'
        ? Math.max(0, Number(annualFee) || 0)
        : matched?.annualFee ?? 0;

    const reportsToPersonal =
      resolvedKind === 'business'
        ? matched
          ? matched.reportsToPersonal
          : /spark\s+(?:miles|cash\s+select)|discover/i.test(cleanName)
        : true;

    const newCard: UserCard = {
      id: crypto.randomUUID(),
      catalogId: matched?.id,
      name:
        matched && (pickedCatalog || cleanName.length <= 8) ? matched.name : cleanName,
      issuer,
      openedDate,
      kind: resolvedKind,
      annualFee: resolvedFee,
      amexSlot: issuer === 'Amex' ? matched?.amexSlot ?? amexSlot : undefined,
      reportsToPersonal,
      downgradeTo: matched?.downgradeTo || '查看同系列无年费降级选项',
    };

    updateProfile({ cards: [newCard, ...profile.cards] });
    setQuery('');
    setPickedCatalog(null);
    setKind('personal');
    setAnnualFee('0');
  };

  const startEditCard = (card: UserCard) => {
    setEditingId(card.id);
    setEditDate(card.openedDate);
    setEditFee(String(card.annualFee));
    setEditKind(card.kind);
    const editCat = card.catalogId ? CARD_CATALOG.find((x) => x.id === card.catalogId) : undefined;
    // Catalog cards with the standard fee: show a compact "$95 ✎" chip; custom / overridden fees: show the input
    setEditFeeOpen(!editCat || editCat.annualFee !== card.annualFee);
  };

  const saveEditCard = (card: UserCard) => {
    const cat = card.catalogId ? CARD_CATALOG.find((x) => x.id === card.catalogId) : undefined;
    const reportsToPersonal =
      editKind === 'business'
        ? cat
          ? cat.reportsToPersonal
          : /spark\s+(?:miles\s+select|cash\s+select|classic)|ventureone\s+business|discover|td\s+bank/i.test(
              card.name
            )
        : true;
    updateProfile({
      cards: profile.cards.map((c) =>
        c.id === card.id
          ? {
              ...c,
              openedDate: editDate || c.openedDate,
              annualFee: Math.max(0, Number(editFee) || 0),
              kind: editKind,
              reportsToPersonal,
            }
          : c
      ),
    });
    setEditingId(null);
  };

  const handleToggleClosed = (id: string) => {
    updateProfile({
      cards: profile.cards.map((c) => (c.id === id ? { ...c, closed: !c.closed } : c)),
    });
  };

  const handleDeleteCard = (id: string) => {
    updateProfile({
      cards: profile.cards.filter((c) => c.id !== id),
    });
    if (lastQuickAdded?.id === id) {
      setLastQuickAdded(null);
    }
  };

  const handleUpgradeCardProduct = (cardId: string, catalogId: string) => {
    const cat = CARD_CATALOG.find((c) => c.id === catalogId);
    if (!cat) return;
    updateProfile({
      cards: profile.cards.map((c) => (c.id === cardId ? upgradeUnidentifiedCard(c, cat) : c)),
    });
  };

  const handleProductChange = (cardId: string, catalogId: string) => {
    const cat = CARD_CATALOG.find((c) => c.id === catalogId);
    if (!cat) return;
    updateProfile({
      cards: profile.cards.map((c) => (c.id === cardId ? productChangeCard(c, cat) : c)),
    });
    setEditFee(String(cat.annualFee));
  };

  const handleQuickYearMonth = (targetYear: number, targetMonth: number) => {
    const now = new Date();
    const clampedMonth =
      targetYear === now.getFullYear()
        ? Math.min(targetMonth, now.getMonth() + 1)
        : targetMonth;
    const parts = openedDate.split('-').map(Number);
    const curDay = parts[2] || 15;
    const daysInTargetMonth = new Date(targetYear, clampedMonth, 0).getDate();
    let day = Math.min(curDay, daysInTargetMonth);
    if (targetYear === now.getFullYear() && clampedMonth === now.getMonth() + 1) {
      day = Math.min(day, now.getDate());
    }
    setOpenedDate(
      `${targetYear}-${String(clampedMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    );
  };

  const handleQuickPickAdd = (catalogId: string, zhLabel: string, enLabel: string) => {
    const cat = CARD_CATALOG.find((c) => c.id === catalogId);
    if (!cat) return;
    const resolvedKind: CardKind = quickIsAu ? 'au' : cat.kind;
    const newCard: UserCard = {
      id: crypto.randomUUID(),
      catalogId: cat.id,
      name: cat.name,
      issuer: cat.issuer,
      openedDate,
      kind: resolvedKind,
      annualFee: cat.annualFee,
      amexSlot: cat.amexSlot,
      reportsToPersonal: quickIsAu ? true : cat.reportsToPersonal,
      downgradeTo: cat.downgradeTo,
      closed: quickIsClosed,
    };
    const ym = openedDate.slice(0, 7);
    updateProfile({ cards: [newCard, ...profile.cards] });
    setLastQuickAdded({
      id: newCard.id,
      zh: `${zhLabel} (${ym})`,
      en: `${enLabel} (${ym})`,
    });
  };

  const showTransientNotice = (tone: 'ok' | 'warn', zhText: string, enText: string) => {
    setImportNotice({ tone, zh: zhText, en: enText });
  };

  const copyTextToClipboard = (text: string, onCopied: () => void) => {
    const fallbackCopy = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      onCopied();
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(onCopied).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  };

  const handleCopySyncCode = (scope: 'P1' | 'P2' | 'single' | 'all' = 'all') => {
    if (scope !== 'all') {
      const player: 'P1' | 'P2' = scope === 'single' ? store.activePlayer : scope;
      const code = encodeSingleProfileSyncCode(store[player], player);
      copyTextToClipboard(code, () => {
        showTransientNotice(
          'ok',
          `已复制 ${player} 单人同步码（${store[player].cards.length} 张卡）！粘贴时仅写入目标设备当前选中的卡包，不覆盖另一方。`,
          `Copied ${player}-only sync code (${store[player].cards.length} cards)! Restores into whichever P1/P2 tab is active without overwriting the other.`
        );
      });
      return;
    }

    const code = encodeSyncCode(store);
    copyTextToClipboard(code, () => {
      showTransientNotice(
        'ok',
        '已复制 P1+P2 全量跨端同步码！可在系统 Safari 或电脑端点击「导入信报 / 粘贴」直接粘贴恢复。',
        'Copied P1+P2 full sync code! Open "Import / Paste" in Safari or desktop and paste to restore.'
      );
    });
  };

  const applyImportedTextPayload = (rawInput: string): boolean => {
    const trimmed = rawInput.trim();
    if (!trimmed) return false;
    const parsed = smartParseImportText(trimmed);

    if (parsed.mode === 'sync') {
      setStore({
        ...parsed.store,
        P1: { ...parsed.store.P1, cards: migrateProfileCards(parsed.store.P1.cards || []) },
        P2: { ...parsed.store.P2, cards: migrateProfileCards(parsed.store.P2.cards || []) },
      });
      setPasteText('');
      setPasteOpen(false);
      setMobileTab('rules');
      const totalRestored = parsed.store.P1.cards.length + parsed.store.P2.cards.length;
      showTransientNotice(
        'ok',
        `已恢复 P1+P2 全量备份（共 ${totalRestored} 张卡）。`,
        `Restored full P1+P2 backup (${totalRestored} card${totalRestored === 1 ? '' : 's'} total).`
      );
      return true;
    }

    if (parsed.mode === 'sync_single') {
      const targetPlayer = store.activePlayer;
      const migratedIncoming = migrateProfileCards(parsed.profile.cards || []);
      setStore((prev) => {
        const cur = prev[targetPlayer];
        const wasCurEmpty = cur.cards.length === 0;
        return {
          ...prev,
          [targetPlayer]: {
            state: wasCurEmpty ? parsed.profile.state || cur.state : cur.state,
            hasBoaRelationship: wasCurEmpty
              ? parsed.profile.hasBoaRelationship
              : cur.hasBoaRelationship,
            excludeAuFrom524: wasCurEmpty ? parsed.profile.excludeAuFrom524 : cur.excludeAuFrom524,
            cards: mergeImportedCards(cur.cards, migratedIncoming),
            manualHpTotal6m: wasCurEmpty
              ? parsed.profile.manualHpTotal6m ?? cur.manualHpTotal6m
              : cur.manualHpTotal6m,
            manualHp6m: wasCurEmpty ? parsed.profile.manualHp6m ?? cur.manualHp6m : cur.manualHp6m,
            hardPulls: parsed.profile.hardPulls
              ? mergeImportedHardPulls(cur.hardPulls, parsed.profile.hardPulls)
              : cur.hardPulls,
            shutdowns: wasCurEmpty
              ? parsed.profile.shutdowns ?? cur.shutdowns
              : cur.shutdowns,
          },
        };
      });
      setPasteText('');
      setPasteOpen(false);
      setMobileTab('rules');
      const otherPlayer = targetPlayer === 'P1' ? 'P2' : 'P1';
      showTransientNotice(
        'ok',
        `已将单人卡包（${migratedIncoming.length} 张卡）导入至当前 ${targetPlayer}（${otherPlayer} 数据保持不变）。`,
        `Imported single-player wallet (${migratedIncoming.length} card${
          migratedIncoming.length === 1 ? '' : 's'
        }) into ${targetPlayer} (${otherPlayer} kept intact).`
      );
      return true;
    }

    if (parsed.mode === 'external_cards') {
      const wasEmpty = profile.cards.length === 0;
      const migrated = migrateProfileCards(parsed.cards);
      updateProfile({ cards: mergeImportedCards(profile.cards, migrated) });
      setPasteText('');
      setPasteOpen(false);
      if (wasEmpty) setMobileTab('rules');
      const missingNoteZh =
        parsed.missingDateCount > 0
          ? `（其中 ${parsed.missingDateCount} 张原文件未含开卡日，已暂填今天，可点铅笔修改）`
          : '';
      const missingNoteEn =
        parsed.missingDateCount > 0
          ? ` (${parsed.missingDateCount} card${
              parsed.missingDateCount === 1 ? '' : 's'
            } lacked an open date and defaulted to today — tap edit to adjust)`
          : '';
      showTransientNotice(
        'ok',
        `已导入外部 JSON/CSV 卡片 ${migrated.length} 张至 ${store.activePlayer}${missingNoteZh}。`,
        `Imported ${migrated.length} card${migrated.length === 1 ? '' : 's'} from JSON/CSV into ${
          store.activePlayer
        }${missingNoteEn}.`
      );
      return true;
    }

    if (parsed.mode === 'credit_report') {
      const wasEmpty = profile.cards.length === 0;
      const incomingHps = importReportHps ? parsed.result.hardPulls : [];
      const nextPatch: Partial<ProfileData> = {
        cards: mergeImportedCards(profile.cards, parsed.result.cards),
      };
      if (incomingHps.length > 0) {
        nextPatch.hardPulls = mergeImportedHardPulls(profile.hardPulls, incomingHps);
        nextPatch.manualHpTotal6m = undefined;
        if (profile.manualHp6m) {
          const cleanedManual = { ...profile.manualHp6m };
          for (const hp of incomingHps) {
            delete cleanedManual[hp.bureau];
          }
          nextPatch.manualHp6m =
            Object.keys(cleanedManual).length > 0 ? cleanedManual : undefined;
        }
      }
      updateProfile(nextPatch);
      setPasteText('');
      setPasteOpen(false);
      if (parsed.result.unidentifiedCount > 0) {
        setMobileTab('wallet');
      } else if (wasEmpty) {
        setMobileTab('rules');
      }
      showTransientNotice(
        'ok',
        formatReportImportSummary(parsed.result, 'zh', incomingHps.length, nextPatch.cards),
        formatReportImportSummary(parsed.result, 'en', incomingHps.length, nextPatch.cards)
      );
      return true;
    }

    if (parsed.cards.length === 0) {
      showTransientNotice(
        'warn',
        '未识别到有效的「卡名 + 开卡日期」、信报文本、JSON/CSV 或同步码。',
        'No recognizable card + open date lines, credit report, JSON/CSV, or sync code found.'
      );
      return false;
    }

    const wasEmpty = profile.cards.length === 0;
    updateProfile({ cards: mergeImportedCards(profile.cards, parsed.cards) });
    setPasteText('');
    setPasteOpen(false);
    if (wasEmpty) setMobileTab('rules');
    showTransientNotice(
      'ok',
      `已识别并导入 ${parsed.cards.length} 张卡片至 ${store.activePlayer}。`,
      `Imported ${parsed.cards.length} card${parsed.cards.length === 1 ? '' : 's'} into ${
        store.activePlayer
      }.`
    );
    return true;
  };

  const handleBulkImport = () => {
    applyImportedTextPayload(pasteText);
  };

  const processUploadedFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.json') || lowerName.endsWith('.csv') || file.type === 'application/json' || file.type === 'text/csv') {
      const text = await file.text();
      applyImportedTextPayload(text);
      return;
    }

    setPdfParsing(true);
    try {
      const rawText = await extractTextFromPdfFile(file);
      const res = parseCreditReportText(rawText);
      if (res.cards.length === 0) {
        showTransientNotice(
          'warn',
          '未在该 PDF 中识别到信用卡记录。请确认是三大局或 AnnualCreditReport 原生文字版 PDF（非纯图片扫描件）。',
          'No credit card tradelines found in this PDF. Make sure it is an Experian / Equifax / TransUnion text PDF (not a scanned image).'
        );
        return;
      }
      const incomingHps = importReportHps ? res.hardPulls : [];
      const nextPatch: Partial<ProfileData> = {
        cards: mergeImportedCards(profile.cards, res.cards),
      };
      if (incomingHps.length > 0) {
        nextPatch.hardPulls = mergeImportedHardPulls(profile.hardPulls, incomingHps);
        nextPatch.manualHpTotal6m = undefined;
        if (profile.manualHp6m) {
          const cleanedManual = { ...profile.manualHp6m };
          for (const hp of incomingHps) {
            delete cleanedManual[hp.bureau];
          }
          nextPatch.manualHp6m =
            Object.keys(cleanedManual).length > 0 ? cleanedManual : undefined;
        }
      }
      updateProfile(nextPatch);
      setPasteOpen(false);
      setMobileTab(res.unidentifiedCount > 0 ? 'wallet' : 'rules');
      showTransientNotice(
        'ok',
        formatReportImportSummary(res, 'zh', incomingHps.length, nextPatch.cards),
        formatReportImportSummary(res, 'en', incomingHps.length, nextPatch.cards)
      );
    } catch {
      showTransientNotice(
        'warn',
        '本地解析 PDF 失败（可能设有打开密码或文件损坏），请解除密码后重试或直接粘贴信报网页文字。',
        'Could not read PDF locally (password-protected or corrupted). Try unlocking it or pasting Credit Karma text.'
      );
    } finally {
      setPdfParsing(false);
    }
  };

  const handlePdfInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void processUploadedFile(file);
  };

  const handleExportJson = (scope: 'P1' | 'P2' | 'single' | 'all' = 'all') => {
    const dateTag = formatYmd(new Date());
    const singlePlayer: 'P1' | 'P2' | null =
      scope === 'all' ? null : scope === 'single' ? store.activePlayer : scope;
    const payload = singlePlayer
      ? buildSingleProfileBackupJson(store[singlePlayer], singlePlayer, dateTag)
      : store;
    const filename = singlePlayer
      ? `card-pilot-${singlePlayer.toLowerCase()}-${dateTag}.json`
      : `card-pilot-p1-p2-${dateTag}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void processUploadedFile(file);
  };

  const today = useMemo(() => new Date(), []);
  const todayYmd = useMemo(() => formatYmd(today), [today]);
  const evalDate = useMemo(
    () => parseLocalDate(simDateYmd || todayYmd),
    [simDateYmd, todayYmd]
  );
  const isTimeTravel = simDateYmd !== todayYmd;
  const useEx = isChaseMostlyExOnly(profile.state);

  const realTodayEvaluation = useMemo(
    () => evaluateAllRules(profile, today, lang),
    [profile, today, lang]
  );

  const evaluation = useMemo(
    () => evaluateAllRules(profile, evalDate, lang),
    [profile, evalDate, lang]
  );
  const feeTimeline = useMemo(
    () => computeAnnualFeeTimeline(profile.cards, evalDate, lang),
    [profile.cards, evalDate, lang]
  );

  // ===== Share result image (privacy-safe summary PNG, rendered 100% on-device) =====
  const [shareCard, setShareCard] = useState<{ url: string; blob: Blob } | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const canCopyImage =
    typeof window !== 'undefined' &&
    typeof (window as unknown as { ClipboardItem?: unknown }).ClipboardItem !== 'undefined' &&
    Boolean(navigator.clipboard?.write);

  const handleOpenShareCard = async () => {
    const logos: Partial<Record<IssuerId, HTMLImageElement>> = {};
    await Promise.all(
      evaluation.rules.map(async (r) => {
        const svg = document.querySelector(`[data-share-logo="${r.issuer}"] svg`) as SVGElement | null;
        if (svg) {
          const img = await svgElementToImage(svg);
          if (img) logos[r.issuer] = img;
        }
      })
    );
    const canvas = renderShareCardCanvas({
      rules: evaluation.rules,
      lang,
      dateYmd: simDateYmd,
      isSimDate: isTimeTravel,
      statusText: {
        ok: statusStyles.ok.text,
        warn: statusStyles.warn.text,
        blocked: statusStyles.blocked.text,
      },
      logos,
    });
    const blob = await canvasToPngBlob(canvas);
    if (!blob) return;
    if (shareCard) URL.revokeObjectURL(shareCard.url);
    setShareCopied(false);
    setShareCard({ url: URL.createObjectURL(blob), blob });
  };

  const closeShareCard = () => {
    if (shareCard) URL.revokeObjectURL(shareCard.url);
    setShareCard(null);
  };

  const handleCopyShareImage = async () => {
    if (!shareCard) return;
    try {
      const Item = (window as unknown as { ClipboardItem: new (d: Record<string, Blob>) => ClipboardItem })
        .ClipboardItem;
      await navigator.clipboard.write([new Item({ 'image/png': shareCard.blob })]);
      setShareCopied(true);
    } catch {
      setShareCopied(false);
    }
  };

  const shareFileName = `card-pilot-${simDateYmd}.png`;
  const canNativeShare =
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    (() => {
      try {
        return navigator.canShare({ files: [new File([new Blob()], 'x.png', { type: 'image/png' })] });
      } catch {
        return false;
      }
    })();

  const handleNativeShare = async () => {
    if (!shareCard) return;
    try {
      await navigator.share({
        files: [new File([shareCard.blob], shareFileName, { type: 'image/png' })],
      });
    } catch {
      // user cancelled
    }
  };
  const realTodayFeeTimeline = useMemo(
    () => computeAnnualFeeTimeline(profile.cards, today, lang),
    [profile.cards, today, lang]
  );
  const bureauAdvice = useMemo(
    () => getBureauAdvice(profile.state, selectedBureauIssuer, lang),
    [profile.state, selectedBureauIssuer, lang]
  );

  const hpSnapshot = useMemo(
    () => computeBureauHpSnapshot(profile, evalDate),
    [profile, evalDate]
  );

  const handleToggleHpBar = (issuerId: IssuerId) => {
    const nextOpen = !hpBarOpen;
    setHpBarOpen(nextOpen);
    if (nextOpen) {
      setHpFormTarget(issuerId === 'Citi' ? 'Citi_personal' : 'USBank');
      const primaryBur = getBureauAdvice(profile.state, issuerId, lang).primary[0];
      if (primaryBur) setHpFormBureau(primaryBur);
      setHpFormDate(simDateYmd);
    }
  };

  const handleAdjustTotalHp = (delta: number) => {
    const totalDated =
      hpSnapshot.dated6m.EX + hpSnapshot.dated6m.EQ + hpSnapshot.dated6m.TU;
    const nextVal = Math.max(totalDated, Math.min(30, hpSnapshot.total6m + delta));
    updateProfile({ manualHpTotal6m: nextVal, manualHp6m: undefined });
  };

  const handleAdjustBureauHp = (bureau: Bureau, delta: number) => {
    const curVal = hpSnapshot.hp6m[bureau];
    const minVal = hpSnapshot.dated6m[bureau];
    const nextVal = Math.max(minVal, Math.min(30, curVal + delta));
    const nextManual: Partial<Record<Bureau, number>> = {
      EX: profile.manualHp6m?.EX ?? hpSnapshot.hp6m.EX,
      EQ: profile.manualHp6m?.EQ ?? hpSnapshot.hp6m.EQ,
      TU: profile.manualHp6m?.TU ?? hpSnapshot.hp6m.TU,
      [bureau]: nextVal,
    };
    updateProfile({ manualHpTotal6m: undefined, manualHp6m: nextManual });
  };

  const handleSwitchToSplitHp = (activePrimary: Bureau[]) => {
    setHpSplitDraft(true);
    if (hpSnapshot.mode === 'total') {
      const seedBur = activePrimary[0] ?? 'EX';
      const baseDated = hpSnapshot.dated6m;
      const datedSum = baseDated.EX + baseDated.EQ + baseDated.TU;
      const remainder = Math.max(0, hpSnapshot.total6m - datedSum);
      updateProfile({
        manualHpTotal6m: undefined,
        manualHp6m: {
          EX: baseDated.EX + (seedBur === 'EX' ? remainder : 0),
          EQ: baseDated.EQ + (seedBur === 'EQ' ? remainder : 0),
          TU: baseDated.TU + (seedBur === 'TU' ? remainder : 0),
        },
      });
    }
  };

  const handleSwitchToTotalHp = () => {
    setHpSplitDraft(false);
    if (hpSnapshot.mode === 'per_bureau') {
      updateProfile({
        manualHpTotal6m: hpSnapshot.total6m,
        manualHp6m: undefined,
      });
    }
  };

  const handleAddUnapprovedApp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hpFormDate) return;
    const issuerMap: Record<typeof hpFormTarget, { issuer?: IssuerId; kind?: 'personal' | 'business' }> = {
      Citi_personal: { issuer: 'Citi', kind: 'personal' },
      Citi_business: { issuer: 'Citi', kind: 'business' },
      USBank: { issuer: 'USBank', kind: 'personal' },
      Chase: { issuer: 'Chase', kind: 'personal' },
      BoA: { issuer: 'BoA', kind: 'personal' },
      Other: { issuer: 'Other', kind: 'personal' },
    };
    const meta = issuerMap[hpFormTarget];
    const rec: HardPullRecord = {
      id: crypto.randomUUID(),
      date: hpFormDate,
      bureau: hpFormBureau,
      issuer: meta.issuer,
      kind: meta.kind,
      fromReport: false,
    };
    const nextHps = [rec, ...(profile.hardPulls ?? [])].sort((a, b) => b.date.localeCompare(a.date));
    const patch: Partial<ProfileData> = { hardPulls: nextHps };
    const dDays = diffDays(parseLocalDate(hpFormDate), evalDate);
    if (dDays >= 0 && dDays <= 183) {
      if (typeof profile.manualHpTotal6m === 'number') {
        const totalDated =
          hpSnapshot.dated6m.EX + hpSnapshot.dated6m.EQ + hpSnapshot.dated6m.TU;
        patch.manualHpTotal6m = Math.max(profile.manualHpTotal6m, totalDated + 1);
      } else if (typeof profile.manualHp6m?.[hpFormBureau] === 'number') {
        patch.manualHp6m = {
          ...profile.manualHp6m,
          [hpFormBureau]: Math.max(
            profile.manualHp6m[hpFormBureau]!,
            hpSnapshot.dated6m[hpFormBureau] + 1
          ),
        };
      }
    }
    updateProfile(patch);
    setUnapprovedFormOpen(false);
  };

  const handleDeleteHardPull = (hpId: string) => {
    const nextHps = (profile.hardPulls ?? []).filter((h) => h.id !== hpId);
    updateProfile({ hardPulls: nextHps.length > 0 ? nextHps : undefined });
  };

  const handleClearAllHps = () => {
    updateProfile({
      manualHpTotal6m: undefined,
      manualHp6m: undefined,
      hardPulls: undefined,
    });
    setHpSplitDraft(false);
    setUnapprovedFormOpen(false);
    setShowReportHpDetails(false);
  };

  const realTodayShutdownInfo = useMemo(
    () => resolveIssuerShutdowns(profile, today),
    [profile, today]
  );

  const activeShutdownCount = Object.keys(evaluation.shutdowns).length;

  const hasAutoGrantorShutdownTrigger = (iss: IssuerId): boolean => {
    const issPrimary = profile.cards.filter((c) => c.issuer === iss && c.kind !== 'au');
    const openCnt = issPrimary.filter((c) => !c.closed).length;
    const grantorCnt = issPrimary.filter((c) => c.closed && c.closedByGrantor).length;
    return openCnt === 0 && grantorCnt >= 2;
  };

  const inferLatestIssuerClosedDate = (iss: IssuerId): string | undefined => {
    const closedDates = profile.cards
      .filter((c) => c.issuer === iss && c.kind !== 'au' && c.closed && Boolean(c.closedDate))
      .map((c) => c.closedDate!)
      .sort();
    return closedDates.length > 0 ? closedDates[closedDates.length - 1] : undefined;
  };

  const handleEnableShutdown = (iss: IssuerId, seedDate?: string) => {
    const effectiveDate = seedDate ?? inferLatestIssuerClosedDate(iss);
    const nextMap: Partial<Record<IssuerId, IssuerShutdownRecord>> = {
      ...(profile.shutdowns ?? {}),
      [iss]: {
        active: true,
        ...(effectiveDate ? { date: effectiveDate } : {}),
      },
    };
    updateProfile({ shutdowns: nextMap });
    if (BUREAU_ISSUERS.some((b) => b.id === iss)) {
      setSelectedBureauIssuer(iss);
      setIssuerFilterMode(BIG_FIVE_ISSUERS.has(iss) ? 'single' : 'single');
    } else {
      setSelectedBureauIssuer('USBank');
      setIssuerFilterMode('other_group');
    }
  };

  const handleDismissShutdown = (iss: IssuerId) => {
    const nextMap: Partial<Record<IssuerId, IssuerShutdownRecord>> = {
      ...(profile.shutdowns ?? {}),
    };
    if (hasAutoGrantorShutdownTrigger(iss)) {
      nextMap[iss] = { active: false };
    } else {
      delete nextMap[iss];
    }
    updateProfile({
      shutdowns: Object.keys(nextMap).length > 0 ? nextMap : undefined,
    });
  };

  const handleToggleIssuerShutdown = (iss: IssuerId) => {
    if (realTodayShutdownInfo.active[iss]) {
      handleDismissShutdown(iss);
    } else {
      handleEnableShutdown(iss);
    }
  };

  const handleSetShutdownDate = (iss: IssuerId, nextDate: string) => {
    const nextMap: Partial<Record<IssuerId, IssuerShutdownRecord>> = {
      ...(profile.shutdowns ?? {}),
      [iss]: {
        active: true,
        ...(nextDate ? { date: nextDate } : {}),
      },
    };
    updateProfile({ shutdowns: nextMap });
  };

  const selectedRuleSummary = useMemo(() => {
    const ruleKey: IssuerId = BIG_FIVE_ISSUERS.has(selectedBureauIssuer)
      ? selectedBureauIssuer
      : 'USBank';
    return evaluation.rules.find((r) => r.issuer === ruleKey) ?? evaluation.rules[0];
  }, [evaluation.rules, selectedBureauIssuer]);

  const targetCheck = useMemo(() => {
    if (!targetCardId) return null;
    const target = CARD_CATALOG.find((c) => c.id === targetCardId);
    if (!target) return null;
    return checkTargetCardEligibility(target, profile, evalDate, lang);
  }, [targetCardId, profile, evalDate, lang]);

  const sortedCards = useMemo(
    () => [...profile.cards].sort((a, b) => b.openedDate.localeCompare(a.openedDate)),
    [profile.cards]
  );

  const walletCounts = useMemo(() => {
    let in524 = 0;
    let active = 0;
    let business = 0;
    let closed = 0;
    for (const c of sortedCards) {
      if (isCardIn524(c, evalDate, profile.excludeAuFrom524, useEx)) in524++;
      if (c.closed) closed++;
      else active++;
      if (c.kind === 'business') business++;
    }
    return { all: sortedCards.length, in524, active, business, closed };
  }, [sortedCards, evalDate, profile.excludeAuFrom524, useEx]);

  const filteredCards = useMemo(() => {
    switch (walletFilter) {
      case 'in524':
        return sortedCards.filter((c) => isCardIn524(c, evalDate, profile.excludeAuFrom524, useEx));
      case 'active':
        return sortedCards.filter((c) => !c.closed);
      case 'business':
        return sortedCards.filter((c) => c.kind === 'business');
      case 'closed':
        return sortedCards.filter((c) => Boolean(c.closed));
      default:
        return sortedCards;
    }
  }, [sortedCards, walletFilter, evalDate, profile.excludeAuFrom524, useEx]);

  const isAddFormOpen = profile.cards.length < 5 || addFormManualOpen;

  // Adaptive 12-col Grid:
  // - Compact wallets (0–5 cards, Quick-Pick closed): Row 1 pairs Wallet (5 cols) flush with Rules (7 cols),
  //   and State Bureau Guide expands to full-width Row 2 (12 cols) — eliminating any bottom-left void!
  // - Tall wallets (>=6 visible cards or Quick-Pick open): Wallet spans Row 1 + Row 2 (5 cols) flush alongside Rules + Bureau (7 cols).
  const isTallTwoRowWallet = filteredCards.length >= 6 || (isAddFormOpen && quickPickOpen);
  const shouldStretchWallet =
    sortedCards.length > 0 && filteredCards.length >= 6 && !(isAddFormOpen && quickPickOpen);

  const urgentFeeItems = useMemo(
    () => realTodayFeeTimeline.filter((item) => item.daysFromToday <= 30),
    [realTodayFeeTimeline]
  );

  const feeBannerSignature = useMemo(
    () =>
      urgentFeeItems.length === 0
        ? ''
        : `${store.activePlayer}:${formatYmd(today)}:${urgentFeeItems
            .map((i) => i.card.id)
            .join(',')}`,
    [store.activePlayer, today, urgentFeeItems]
  );

  const showUrgentFeeBanner =
    urgentFeeItems.length > 0 && dismissedFeeSig !== feeBannerSignature;

  const handleDismissFeeBanner = () => {
    setDismissedFeeSig(feeBannerSignature);
    try {
      localStorage.setItem(FEE_BANNER_DISMISS_KEY, feeBannerSignature);
    } catch {
      // Ignore storage errors
    }
  };

  const { visibleFeeItems, hiddenFeeCount } = useMemo(() => {
    if (showAllFees || feeTimeline.length <= 4) {
      return { visibleFeeItems: feeTimeline, hiddenFeeCount: 0 };
    }
    const within90 = feeTimeline.filter((item) => item.daysFromToday <= 90);
    const defaultSlice = within90.length > 0 ? within90 : feeTimeline.slice(0, 3);
    return {
      visibleFeeItems: defaultSlice,
      hiddenFeeCount: Math.max(0, feeTimeline.length - defaultSlice.length),
    };
  }, [feeTimeline, showAllFees]);

  const handleJumpToFees = () => {
    setMobileTab('fees');
    window.requestAnimationFrame(() => {
      feeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    setFeeHighlight(true);
    window.setTimeout(() => setFeeHighlight(false), 1800);
  };

  const groupedTargetOptions = useMemo(() => {
    const activeCards = CARD_CATALOG.filter((c) => !c.discontinued);
    if (issuerFilterMode === 'single') {
      const issuerCards = activeCards.filter((c) => c.issuer === selectedBureauIssuer);
      const personal = issuerCards.filter((c) => c.kind === 'personal');
      const business = issuerCards.filter((c) => c.kind === 'business');
      const issuerName = getIssuerLabel(selectedBureauIssuer, lang);
      const groups: { label: string; cards: CatalogCard[] }[] = [];
      if (personal.length > 0) {
        groups.push({
          label: en ? `${issuerName} · Personal` : `${issuerName} · 个人卡`,
          cards: personal,
        });
      }
      if (business.length > 0) {
        groups.push({
          label: en ? `${issuerName} · Business` : `${issuerName} · 商业卡`,
          cards: business,
        });
      }
      return { groups, totalCount: issuerCards.length };
    }

    const otherCards = activeCards.filter((c) => !BIG_FIVE_ISSUERS.has(c.issuer));
    const byIssuer = new Map<IssuerId, CatalogCard[]>();
    for (const c of otherCards) {
      const list = byIssuer.get(c.issuer) ?? [];
      list.push(c);
      byIssuer.set(c.issuer, list);
    }
    const groups = Array.from(byIssuer.entries()).map(([issuerId, cards]) => ({
      label: getIssuerLabel(issuerId, lang),
      cards,
    }));
    return { groups, totalCount: otherCards.length };
  }, [issuerFilterMode, selectedBureauIssuer, lang, en]);

  const totalActiveAnnualFee = useMemo(
    () =>
      profile.cards
        .filter((c) => !c.closed && c.annualFee > 0)
        .reduce((sum, c) => sum + c.annualFee, 0),
    [profile.cards]
  );

  const handleSelectRuleTile = (ruleIssuer: IssuerId) => {
    const nextMode: 'single' | 'other_group' = BIG_FIVE_ISSUERS.has(ruleIssuer)
      ? 'single'
      : 'other_group';
    setSelectedBureauIssuer(ruleIssuer);
    setIssuerFilterMode(nextMode);

    if (targetCardId) {
      const cur = CARD_CATALOG.find((c) => c.id === targetCardId);
      const stillMatches =
        cur &&
        (nextMode === 'single' ? cur.issuer === ruleIssuer : !BIG_FIVE_ISSUERS.has(cur.issuer));
      if (!stillMatches) {
        setTargetCardId('');
      }
    }
  };

  const handleSelectBureauPill = (pillIssuer: IssuerId) => {
    setSelectedBureauIssuer(pillIssuer);
    setIssuerFilterMode('single');
    if (targetCardId) {
      const cur = CARD_CATALOG.find((c) => c.id === targetCardId);
      if (!cur || cur.issuer !== pillIssuer) {
        setTargetCardId('');
      }
    }
  };

  const handleTargetCardChange = (id: string) => {
    setTargetCardId(id);
    const card = CARD_CATALOG.find((c) => c.id === id);
    if (card && BUREAU_ISSUERS.some((b) => b.id === card.issuer)) {
      setSelectedBureauIssuer(card.issuer);
    }
  };

  const handleExportIcs = () => {
    if (feeTimeline.length === 0) return;
    const content = buildIcsContent(feeTimeline, store.activePlayer, lang);
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `card-pilot-${store.activePlayer.toLowerCase()}-anniversary.ics`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const inferredCustomIssuer =
    !pickedCatalog && query.trim() ? inferIssuerFromName(query.trim()) : pickedCatalog?.issuer;

  const selectedIssuerDisplay = getIssuerLabel(selectedBureauIssuer, lang);

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-zinc-900">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-zinc-200/80">
        <div className="max-w-6xl mx-auto px-3.5 sm:px-4 h-13 sm:h-14 flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-semibold tracking-tight text-[15px] sm:text-base text-zinc-950 shrink-0">
              Card Pilot
            </span>
            <span className="hidden md:inline-flex items-center gap-1.5 text-xs text-zinc-400 truncate">
              <Lock className="w-3 h-3 stroke-[1.75] text-zinc-400 shrink-0" />
              {en
                ? '100% Local Storage · Velocity Rules & Fee Calendar'
                : '纯本地存储 · 申卡排雷与降级日历'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Language Slider: 中 / EN */}
            <div
              role="group"
              aria-label="Language switch"
              className="inline-flex rounded-lg bg-zinc-100 p-0.5 text-xs font-medium"
            >
              {(
                [
                  { id: 'zh' as const, label: '中' },
                  { id: 'en' as const, label: 'EN' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setLang(opt.id);
                    if (pickedCatalog) {
                      setQuery(getCatalogCardName(pickedCatalog, opt.id));
                    }
                  }}
                  className={`px-2 py-1 rounded-md transition-all ${
                    lang === opt.id
                      ? 'bg-white text-zinc-950 shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* P1 / P2 Switch */}
            <div className="inline-flex rounded-lg bg-zinc-100 p-0.5 text-xs font-medium">
              {(['P1', 'P2'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setStore((prev) => ({ ...prev, activePlayer: p }))}
                  className={`px-2 sm:px-2.5 py-1 rounded-md transition-all ${
                    store.activePlayer === p
                      ? 'bg-white text-zinc-950 shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            {/* State Selector (Crisp visual pill + 16px native overlay select clipped via overflow-hidden so hit-box never bleeds onto adjacent buttons) */}
            <div className="relative overflow-hidden h-8 rounded-lg border border-zinc-200/80 bg-white px-2 sm:px-2.5 text-xs font-medium text-zinc-700 shadow-[0_1px_2px_rgba(0,0,0,0.02)] inline-flex items-center gap-1 focus-within:border-zinc-400">
              <span className="sm:hidden tabular-nums">{profile.state}</span>
              <span className="hidden sm:inline truncate max-w-[148px]">
                {getStateDisplayName(
                  US_STATES.find((s) => s.code === profile.state) ?? US_STATES[4],
                  lang
                )}
              </span>
              <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
              <select
                aria-label={en ? 'State' : '所在州'}
                value={profile.state}
                onChange={(e) => updateProfile({ state: e.target.value })}
                className="absolute inset-0 w-full h-full min-w-0 max-w-full opacity-0 cursor-pointer"
              >
                {US_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {getStateDisplayName(s, lang)}
                  </option>
                ))}
              </select>
            </div>

            {/* Import Report PDF / Paste & Backup */}
            <button
              type="button"
              onClick={() => setPasteOpen((v) => !v)}
              title={en ? 'Import Credit Report PDF / Paste' : '导入信报 PDF / 批量粘贴'}
              className="h-8 px-2 sm:px-2.5 rounded-lg border border-zinc-200/80 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-700 shadow-[0_1px_2px_rgba(0,0,0,0.02)] inline-flex items-center gap-1 transition-colors"
            >
              <ClipboardPaste className="w-3.5 h-3.5 text-zinc-500" />
              <span className="hidden sm:inline">{en ? 'Import / Paste' : '导入信报 / 粘贴'}</span>
            </button>

            {/* Export Menu (Separate P1/P2 vs Full Backup + Sync Codes) */}
            <div ref={exportMenuRef} className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => setExportMenuOpen((v) => !v)}
                aria-label={en ? 'Export options' : '导出备份选项'}
                title={en ? 'Export P1 / P2 or full JSON backup' : '分开导出 P1 / P2 或全量备份'}
                className="inline-flex h-8 px-2 rounded-lg border border-zinc-200/80 bg-white hover:bg-zinc-50 text-xs text-zinc-600 shadow-[0_1px_2px_rgba(0,0,0,0.02)] items-center gap-0.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <ChevronDown className="w-2.5 h-2.5 text-zinc-400" />
              </button>
              {exportMenuOpen && (
                <div className="absolute right-0 z-30 mt-1 w-56 rounded-lg border border-zinc-200/80 bg-white shadow-md py-1 text-xs tabular-nums">
                  {(['P1', 'P2'] as const).map((pl) => (
                    <button
                      key={pl}
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        handleExportJson(pl);
                      }}
                      className={`w-full px-3 py-1.5 text-left hover:bg-zinc-50 flex items-center justify-between gap-2 ${
                        store.activePlayer === pl ? 'text-zinc-900 font-medium' : 'text-zinc-700'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <Download className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        {en ? `Export ${pl} Only (.json)` : `仅导出 ${pl} 卡包 (.json)`}
                      </span>
                      <span className="text-[11px] text-zinc-400">({store[pl].cards.length})</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      handleExportJson('all');
                    }}
                    className="w-full px-3 py-1.5 text-left text-zinc-700 hover:bg-zinc-50 flex items-center justify-between gap-2"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Download className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      {en ? 'Export P1 + P2 All (.json)' : '导出 P1 + P2 全部 (.json)'}
                    </span>
                    <span className="text-[11px] text-zinc-400">
                      ({store.P1.cards.length}+{store.P2.cards.length})
                    </span>
                  </button>
                  <div className="my-1 border-t border-zinc-100" />
                  {(['P1', 'P2'] as const).map((pl) => (
                    <button
                      key={`sync-${pl}`}
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        handleCopySyncCode(pl);
                      }}
                      className="w-full px-3 py-1.5 text-left text-zinc-700 hover:bg-zinc-50 flex items-center justify-between gap-2"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Copy className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        {en ? `Copy ${pl} Sync Code` : `仅复制 ${pl} 同步码`}
                      </span>
                      <span className="text-[11px] text-zinc-400">({store[pl].cards.length})</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      handleCopySyncCode('all');
                    }}
                    className="w-full px-3 py-1.5 text-left text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-2"
                  >
                    <Copy className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    {en ? 'Copy P1 + P2 Sync Code' : '复制 P1 + P2 全量同步码'}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={en ? 'Import JSON / CSV backup' : '导入 JSON / CSV 卡包文件'}
              className="hidden sm:inline-flex h-8 px-2 rounded-lg border border-zinc-200/80 bg-white hover:bg-zinc-50 text-xs text-zinc-600 shadow-[0_1px_2px_rgba(0,0,0,0.02)] items-center transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,text/csv,.json,.csv"
              onChange={handleImportJson}
              className="hidden"
            />
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-3.5 sm:px-4 py-4 sm:py-6 pb-10">
        {/* Slide-down Smart Import Drawer: 100% Local Credit Report PDF + Text/Credit Karma + Cross-Device Sync Code */}
        {pasteOpen && (
          <div className={`mb-5 ${CARD_SURFACE}`}>
            <div className="flex items-center justify-between mb-2.5 gap-2">
              <span className="text-xs font-semibold text-zinc-800">
                {en
                  ? 'Quick Import — Credit Report PDF · Credit Karma Copy · Spreadsheet · Sync Code'
                  : '一键导入 — 信报 PDF 本地提取 · Credit Karma 全文 · 表格粘贴 · 跨端同步码'}
              </span>
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                className="text-xs text-zinc-400 hover:text-zinc-600 shrink-0"
              >
                {en ? 'Hide' : '收起'}
              </button>
            </div>

            {/* 100% Local Offline Credit Report PDF Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setPdfDragActive(true);
              }}
              onDragLeave={() => setPdfDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setPdfDragActive(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) void processUploadedFile(dropped);
              }}
              onClick={() => !pdfParsing && pdfInputRef.current?.click()}
              className={`mb-3 cursor-pointer rounded-lg border border-dashed px-3 py-2.5 transition-colors flex items-center justify-between gap-3 ${
                pdfDragActive
                  ? 'border-zinc-900 bg-zinc-100/80'
                  : 'border-zinc-300 bg-zinc-50/75 hover:bg-zinc-100/70'
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-zinc-800 flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                  <span className="truncate">
                    {pdfParsing
                      ? en
                        ? 'Parsing credit report PDF locally in browser…'
                        : '正在浏览器本地内存解析信报 PDF…'
                      : en
                      ? 'Upload Credit Report PDF or JSON / CSV Card List'
                      : '点击或拖入信报 PDF（三大局 / AnnualCreditReport）或 JSON / CSV 卡表'}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-500 flex items-start sm:items-center gap-1 leading-snug">
                  <Lock className="w-3 h-3 text-zinc-400 shrink-0 mt-0.5 sm:mt-0" />
                  <span>
                    {en
                      ? '100% offline in browser RAM · Official bureau PDFs only list bank codes (5/24 works right away; tap "Pick Card" for fees/family rules, or paste Credit Karma for card names).'
                      : '100% 本地离线解析，绝不上传 · 官方信报 PDF 仅含银行代码（5/24 即刻算准，点「选具体卡种」可补全年费与互斥；粘贴 Credit Karma 网页可直出卡名）'}
                  </span>
                </div>
              </div>
              <span className="shrink-0 px-2.5 py-1 rounded-md bg-white border border-zinc-200/80 text-xs font-medium text-zinc-700 shadow-2xs">
                {pdfParsing ? (en ? 'Parsing…' : '解析中…') : en ? 'Choose File' : '选择文件'}
              </span>
              <input
                ref={pdfInputRef}
                type="file"
                accept="application/pdf,.pdf,application/json,.json,text/csv,.csv"
                onChange={handlePdfInputChange}
                className="hidden"
              />
            </div>

            <label className="mb-2.5 inline-flex items-center gap-1.5 text-xs text-zinc-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={importReportHps}
                onChange={(e) => setImportReportHps(e.target.checked)}
                className="rounded border-zinc-300 accent-zinc-900"
              />
              <span>
                {en
                  ? 'Also import Hard Pull inquiries from credit reports (optional · refines Citi / USB & unapproved app cooldowns)'
                  : '同时导入信报中的 Hard Pull 记录（可选 · 用于精算 Citi / U.S. Bank 及未批申请冷却）'}
              </span>
            </label>

            <textarea
              ref={pasteTextareaRef}
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={
                en
                  ? 'Or paste here:\n• Credit Karma / Experian full-page text (Cmd+A / Select All → Copy)\n• Spreadsheet lines: CSR  2025-04-12  |  Amex Gold (AU) 2025-10-20\n• Cross-device Sync Code: CP1:...'
                  : '或在此直接粘贴：\n• Credit Karma / 三大局网页信报全选复制文本（自动识别开卡日、已关与 AU 副卡）\n• 表格或文本行：CSR\t2025-04-12  |  蓝宝石 2025年8月15日\n• 跨端同步码：CP1:...'
              }
              className="w-full rounded-lg border border-zinc-200/80 p-2.5 text-xs font-mono tabular-nums focus:outline-none focus:border-zinc-400"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-zinc-400 tabular-nums">
                  {en
                    ? 'Auto-detects Credit Reports, CSV/JSON, "Card + Date" lines & Sync Codes'
                    : '自动识别信报全文、CSV/JSON、「卡名+日期」及单人/双人同步码'}
                </span>
                {profile.cards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleCopySyncCode('single')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200/80 bg-zinc-50 hover:bg-zinc-100 text-[11px] font-medium text-zinc-700 transition-colors"
                  >
                    <Copy className="w-3 h-3 text-zinc-500" />
                    {en ? `Copy ${store.activePlayer} Code` : `复制 ${store.activePlayer} 同步码`}
                  </button>
                )}
                {store.P1.cards.length > 0 && store.P2.cards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleCopySyncCode('all')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200/80 bg-zinc-50 hover:bg-zinc-100 text-[11px] font-medium text-zinc-700 transition-colors"
                  >
                    <Copy className="w-3 h-3 text-zinc-500" />
                    {en ? 'Copy P1+P2 Code' : '复制 P1+P2 同步码'}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={handleBulkImport}
                disabled={!pasteText.trim()}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-40 transition-colors shrink-0"
              >
                {en ? 'Parse & Import' : '识别并导入'}
              </button>
            </div>
          </div>
        )}

        {/* Import / Sync Feedback Notice */}
        {importNotice && (
          <div
            className={`mb-4 flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl border text-xs shadow-[0_1px_2px_rgba(0,0,0,0.02)] ${
              importNotice.tone === 'warn'
                ? 'border-amber-200/90 bg-amber-50/80 text-amber-900'
                : 'border-emerald-200/90 bg-emerald-50/75 text-emerald-950'
            }`}
          >
            <span className="leading-relaxed tabular-nums">
              {en ? importNotice.en : importNotice.zh}
            </span>
            <button
              type="button"
              onClick={() => setImportNotice(null)}
              aria-label={en ? 'Dismiss notice' : '关闭提示'}
              className="shrink-0 p-1 rounded-md opacity-60 hover:opacity-100 transition-opacity"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Optional Full-Width Dismissible Urgent Fee Banner */}
        {showUrgentFeeBanner && (
          <div className="mb-5 flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl border border-amber-200/90 bg-amber-50/75 text-xs text-amber-900 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
            <button
              type="button"
              onClick={handleJumpToFees}
              className="flex-1 min-w-0 text-left flex items-center justify-between gap-3 hover:opacity-85 transition-opacity"
            >
              <span className="flex items-center gap-2 min-w-0 truncate tabular-nums">
                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="truncate">
                  <span className="font-semibold">
                    {en ? 'Annual Fee Window: ' : '年费窗口：'}
                  </span>
                  {urgentFeeItems
                    .slice(0, 2)
                    .map((item) => {
                      const cNameWithFee = formatCardWithFee(
                        getUserCardDisplayName(item.card, lang),
                        item.card.annualFee
                      );
                      if (item.daysFromToday === 0) {
                        return en
                          ? `${cNameWithFee} hits anniversary today`
                          : `${cNameWithFee} 今日满周年`;
                      }
                      if (item.daysFromToday < 0) {
                        return en
                          ? `${cNameWithFee} ${Math.abs(item.daysFromToday)}d past anniversary`
                          : `${cNameWithFee} 已满周年 ${Math.abs(
                              item.daysFromToday
                            )} 天`;
                      }
                      return en
                        ? `${cNameWithFee} in ${item.daysFromToday}d`
                        : `${item.daysFromToday} 天后 ${cNameWithFee}`;
                    })
                    .join(' · ')}
                  {urgentFeeItems.length > 2
                    ? en
                      ? ` (+${urgentFeeItems.length - 2} more)`
                      : ` 等 ${urgentFeeItems.length} 项`
                    : ''}
                </span>
              </span>
              <span className="shrink-0 font-medium text-amber-700">
                {en ? 'Downgrade paths ↓' : '查看降级 ↓'}
              </span>
            </button>
            <button
              type="button"
              onClick={handleDismissFeeBanner}
              aria-label={en ? 'Dismiss annual fee reminder' : '关闭年费提醒'}
              title={en ? 'Dismiss reminder for today' : '今日关闭此提醒'}
              className="shrink-0 p-1 rounded-md text-amber-700/60 hover:text-amber-900 hover:bg-amber-100/70 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Mobile 3-Tab Switcher (<lg only — eliminates 3000px vertical scroll on phones) */}
        <nav
          aria-label={en ? 'Mobile sections' : '手机视图切换'}
          className="lg:hidden mb-3.5 grid grid-cols-3 gap-1 rounded-xl bg-zinc-200/70 p-1 text-xs font-medium"
        >
          <button
            type="button"
            onClick={() => setMobileTab('rules')}
            className={`h-8 rounded-lg inline-flex items-center justify-center gap-1.5 transition-all tabular-nums ${
              mobileTab === 'rules'
                ? 'bg-white text-zinc-950 shadow-xs'
                : 'text-zinc-600 active:text-zinc-900'
            }`}
          >
            <span>{en ? 'Rules' : '申卡排雷'}</span>
            {profile.cards.length > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                  evaluation.count524 >= 5
                    ? 'bg-rose-100 text-rose-700'
                    : evaluation.count524 === 4
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {evaluation.count524}/24
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('wallet')}
            className={`h-8 rounded-lg inline-flex items-center justify-center gap-1 transition-all tabular-nums ${
              mobileTab === 'wallet'
                ? 'bg-white text-zinc-950 shadow-xs'
                : 'text-zinc-600 active:text-zinc-900'
            }`}
          >
            <span>{en ? 'Wallet' : '卡包'}</span>
            <span className="text-[11px] text-zinc-400">({profile.cards.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTab('fees')}
            className={`h-8 rounded-lg inline-flex items-center justify-center gap-1.5 transition-all tabular-nums ${
              mobileTab === 'fees'
                ? 'bg-white text-zinc-950 shadow-xs'
                : 'text-zinc-600 active:text-zinc-900'
            }`}
          >
            <span>{en ? 'Pulls & Fees' : '锁局 & 年费'}</span>
            {urgentFeeItems.length > 0 && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
            )}
          </button>
        </nav>

        <div
          className={`grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 ${
            shouldStretchWallet ? 'lg:min-h-[540px]' : ''
          }`}
        >
          {/* GRID ITEM 1 (LEFT): Card Wallet */}
          <div
            className={`${mobileTab === 'wallet' ? 'block' : 'hidden'} lg:flex lg:col-span-5 ${
              isTallTwoRowWallet ? 'lg:row-span-2' : ''
            } ${shouldStretchWallet ? 'lg:relative' : ''}`}
          >
            <section
              className={`${CARD_SURFACE} w-full flex flex-col ${
                shouldStretchWallet ? 'lg:absolute lg:inset-0' : ''
              }`}
            >
              <div className="shrink-0 flex items-center justify-between mb-2.5">
                <h2 className="text-sm font-semibold text-zinc-950">
                  {en ? `${store.activePlayer} Wallet` : `${store.activePlayer} 卡包`}
                  <span className="ml-1.5 text-xs font-normal text-zinc-400 tabular-nums">
                    ({profile.cards.length})
                  </span>
                </h2>
                <div className="flex items-center gap-1.5">
                  {profile.cards.length >= 5 && (
                    <button
                      type="button"
                      onClick={() => setAddFormManualOpen((v) => !v)}
                      className={`h-7 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                        addFormManualOpen
                          ? 'border-zinc-300 bg-zinc-100 text-zinc-800'
                          : 'border-zinc-200/80 bg-white hover:bg-zinc-50 text-zinc-700'
                      }`}
                    >
                      {addFormManualOpen ? (
                        <>
                          <X className="w-3 h-3" />
                          {en ? 'Hide' : '收起'}
                        </>
                      ) : (
                        <>
                          <Plus className="w-3.5 h-3.5" />
                          {en ? 'Add' : '添加'}
                        </>
                      )}
                    </button>
                  )}
                  <div ref={walletMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setWalletMenuOpen((v) => !v)}
                      aria-label={en ? 'More wallet actions' : '卡包更多操作'}
                      title={en ? 'More actions' : '更多操作'}
                      className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 transition-colors"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                    {walletMenuOpen && (
                      <div className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-zinc-200/80 bg-white shadow-md py-1 text-xs tabular-nums">
                        <button
                          type="button"
                          onClick={() => {
                            setWalletMenuOpen(false);
                            setPasteOpen(true);
                            window.setTimeout(() => pasteTextareaRef.current?.focus(), 60);
                          }}
                          className="w-full px-3 py-2 sm:py-1.5 text-left text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-2"
                        >
                          <FileText className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          {en ? 'Import PDF / CSV / Paste' : '导入信报 PDF / CSV / 粘贴'}
                        </button>
                        {(['P1', 'P2'] as const)
                          .filter((pl) => store[pl].cards.length > 0 || pl === store.activePlayer)
                          .map((pl) => (
                            <button
                              key={`m-exp-${pl}`}
                              type="button"
                              onClick={() => {
                                setWalletMenuOpen(false);
                                handleExportJson(pl);
                              }}
                              className="w-full px-3 py-2 sm:py-1.5 text-left text-zinc-700 hover:bg-zinc-50 flex items-center justify-between gap-2"
                            >
                              <span className="inline-flex items-center gap-2">
                                <Download className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                                {en ? `Export ${pl} Only (.json)` : `仅导出 ${pl} 卡包 (.json)`}
                              </span>
                              <span className="text-[11px] text-zinc-400">
                                ({store[pl].cards.length})
                              </span>
                            </button>
                          ))}
                        {store.P1.cards.length + store.P2.cards.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setWalletMenuOpen(false);
                              handleExportJson('all');
                            }}
                            className="w-full px-3 py-2 sm:py-1.5 text-left text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-2"
                          >
                            <Download className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                            {en ? 'Export P1 + P2 All (.json)' : '导出 P1 + P2 全部 (.json)'}
                          </button>
                        )}
                        {(['P1', 'P2'] as const)
                          .filter((pl) => store[pl].cards.length > 0)
                          .map((pl) => (
                            <button
                              key={`m-sync-${pl}`}
                              type="button"
                              onClick={() => {
                                setWalletMenuOpen(false);
                                handleCopySyncCode(pl);
                              }}
                              className="w-full px-3 py-2 sm:py-1.5 text-left text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-2"
                            >
                              <Copy className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              {en ? `Copy ${pl} Sync Code` : `仅复制 ${pl} 同步码`}
                            </button>
                          ))}
                        {store.P1.cards.length > 0 && store.P2.cards.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setWalletMenuOpen(false);
                              handleCopySyncCode('all');
                            }}
                            className="w-full px-3 py-2 sm:py-1.5 text-left text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-2"
                          >
                            <Copy className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                            {en ? 'Copy P1 + P2 Sync Code' : '复制 P1 + P2 全量同步码'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setWalletMenuOpen(false);
                            fileInputRef.current?.click();
                          }}
                          className="sm:hidden w-full px-3 py-2 text-left text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-2"
                        >
                          <Upload className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          {en ? 'Import JSON / CSV File' : '导入 JSON / CSV 文件'}
                        </button>
                        {(profile.cards.length > 0 || hpSnapshot.hasAnyHpInput) && (
                          <button
                            type="button"
                            onClick={() => {
                              setWalletMenuOpen(false);
                              const msg = en
                                ? `Clear all cards and optional HP data in ${store.activePlayer} wallet?`
                                : `确定清空 ${store.activePlayer} 当前所有卡片与可选 HP 记录吗？`;
                              if (confirm(msg)) {
                                updateProfile({
                                  cards: [],
                                  manualHpTotal6m: undefined,
                                  manualHp6m: undefined,
                                  hardPulls: undefined,
                                  shutdowns: undefined,
                                });
                                setWalletFilter('all');
                              }
                            }}
                            className="w-full px-3 py-2 sm:py-1.5 text-left text-rose-600 hover:bg-rose-50 transition-colors border-t border-zinc-100"
                          >
                            {en ? 'Clear Current Wallet' : '清空当前卡包'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Inline Quick-Add Form (Auto-open for new/empty wallets, toggleable when >= 3 cards) */}
              {isAddFormOpen && (
                <div className="shrink-0 space-y-2 pb-3 mb-2.5 border-b border-zinc-100">
                  <form onSubmit={handleAddCard} className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <div ref={searchBoxRef} className="relative flex-1 min-w-0">
                        <input
                          type="text"
                          value={query}
                          onFocus={() => setDropdownOpen(true)}
                          onChange={(e) => {
                            setQuery(e.target.value);
                            setPickedCatalog(null);
                            setDropdownOpen(true);
                          }}
                          placeholder={
                            en
                              ? 'Search card or alias (CSR / Aspire / Brilliant / CIC)'
                              : '搜简称或输入卡名（如 CSR / 水钻 / 大聪明 / 商白）'
                          }
                          className="w-full h-9 sm:h-8 rounded-lg border border-zinc-200/80 px-2.5 text-xs focus:outline-none focus:border-zinc-400"
                        />
                        {dropdownOpen && suggestions.length > 0 && (
                          <div className="absolute z-20 mt-1 w-full bg-white border border-zinc-200/80 rounded-lg shadow-md max-h-60 overflow-y-auto py-1">
                            {suggestions.map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => handleSelectCatalog(item)}
                                className="w-full px-3 py-2 sm:py-1.5 text-left hover:bg-zinc-50 flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="truncate font-medium text-zinc-800">
                                  {getCatalogCardName(item, lang)}
                                </span>
                                <span className="shrink-0 text-[11px] text-zinc-400 tabular-nums">
                                  {item.kind === 'business'
                                    ? en
                                      ? 'Biz'
                                      : '商卡'
                                    : en
                                    ? 'Personal'
                                    : '个人'}{' '}
                                  · ${item.annualFee}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                        {dropdownOpen &&
                          suggestions.length === 0 &&
                          query.trim().length > 0 &&
                          !pickedCatalog && (
                            <div className="absolute z-20 mt-1 w-full bg-white border border-zinc-200/80 rounded-lg shadow-md px-3 py-2 text-xs text-zinc-600 flex items-center justify-between gap-2">
                              <span className="leading-snug">
                                {en
                                  ? `Not in built-in catalog? Pick open date & tap "+ Add" to count "${query.trim()}" as a custom card.`
                                  : `未在内置库找到？选好日期与类型后直接点「+ 添加」，即可将「${query.trim()}」作为自定义卡计入。`}
                              </span>
                              <button
                                type="button"
                                onClick={() => setDropdownOpen(false)}
                                className="shrink-0 text-[11px] font-medium text-zinc-900 hover:underline"
                              >
                                {en ? 'OK' : '知道了'}
                              </button>
                            </div>
                          )}
                      </div>

                      <button
                        type="button"
                        onClick={() => setQuickPickOpen((v) => !v)}
                        className={`h-9 sm:h-8 px-2.5 shrink-0 rounded-lg border text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                          quickPickOpen
                            ? 'border-zinc-900 bg-zinc-900 text-white'
                            : 'border-zinc-200/80 bg-zinc-50 hover:bg-zinc-100 text-zinc-700'
                        }`}
                        title={
                          en
                            ? 'Zero-typing popular cards grid'
                            : '免打字热门卡点选（适合手机快速录入）'
                        }
                      >
                        <Zap className="w-3.5 h-3.5 shrink-0" />
                        <span>{en ? 'Quick Pick' : '热门点选'}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
                      <input
                        type="date"
                        value={openedDate}
                        onChange={(e) => setOpenedDate(e.target.value)}
                        className="h-9 sm:h-8 flex-1 min-w-[130px] sm:w-[124px] sm:flex-none shrink-0 rounded-lg border border-zinc-200/80 px-1.5 text-xs text-zinc-700 tabular-nums focus:outline-none focus:border-zinc-400"
                      />

                      <div className="relative overflow-hidden h-9 sm:h-8 shrink-0 rounded-lg border border-zinc-200/80 bg-white px-2 text-xs text-zinc-700 inline-flex items-center gap-1 focus-within:border-zinc-400">
                        <span>
                          {kind === 'business'
                            ? en
                              ? 'Biz'
                              : '商卡'
                            : kind === 'au'
                            ? en
                              ? 'AU'
                              : '副卡'
                            : en
                            ? 'Personal'
                            : '个人'}
                        </span>
                        <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                        <select
                          aria-label={en ? 'Card type' : '卡片类型'}
                          value={kind}
                          onChange={(e) => setKind(e.target.value as CardKind)}
                          className="absolute inset-0 w-full h-full min-w-0 max-w-full opacity-0 cursor-pointer"
                        >
                          <option value="personal">{en ? 'Personal' : '个人'}</option>
                          <option value="business">{en ? 'Biz' : '商卡'}</option>
                          <option value="au">{en ? 'AU' : '副卡'}</option>
                        </select>
                      </div>

                      <div className="flex items-center h-9 sm:h-8 shrink-0 rounded-lg border border-zinc-200/80 px-1.5 text-xs text-zinc-500 w-[76px] sm:w-[72px]">
                        <span className="mr-0.5">$</span>
                        <input
                          type="number"
                          min={0}
                          value={annualFee}
                          onChange={(e) => setAnnualFee(e.target.value)}
                          placeholder={en ? 'AF' : '年费'}
                          title={en ? 'Annual Fee (USD)' : '年费 (美元)'}
                          className="w-full text-zinc-800 tabular-nums focus:outline-none"
                        />
                      </div>

                      {inferredCustomIssuer === 'Amex' && !pickedCatalog && (
                        <div className="relative overflow-hidden h-9 sm:h-8 shrink-0 rounded-lg border border-zinc-200/80 bg-white px-2 text-xs text-zinc-700 inline-flex items-center gap-1 focus-within:border-zinc-400">
                          <span>
                            {amexSlot === 'charge' ? 'Charge' : en ? 'Credit' : '信用卡'}
                          </span>
                          <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                          <select
                            aria-label={en ? 'Amex slot type' : 'Amex 卡槽类型'}
                            value={amexSlot}
                            onChange={(e) => setAmexSlot(e.target.value as AmexSlotType)}
                            className="absolute inset-0 w-full h-full min-w-0 max-w-full opacity-0 cursor-pointer"
                          >
                            <option value="credit">{en ? 'Credit' : '信用卡'}</option>
                            <option value="charge">Charge</option>
                          </select>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={!query.trim()}
                        className="ml-auto h-9 sm:h-8 px-3 sm:px-2.5 shrink-0 rounded-lg bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-40 inline-flex items-center justify-center gap-1 transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {en ? 'Add' : '添加'}
                      </button>
                    </div>
                  </form>

                  {/* Zero-Typing Tap-to-Add Popular Cards Tray */}
                  {quickPickOpen && (() => {
                    const [selY, selM] = openedDate.split('-').map(Number);
                    const curYear = today.getFullYear();
                    const curMonth = today.getMonth() + 1;
                    const yearChoices = [
                      curYear,
                      curYear - 1,
                      curYear - 2,
                      curYear - 3,
                      curYear - 4,
                    ];

                    return (
                      <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/75 p-2.5 space-y-2">
                        {/* Year & Status Quick Bar */}
                        <div className="flex items-center justify-between gap-1.5 flex-wrap">
                          <div className="flex items-center gap-1 flex-wrap">
                            {yearChoices.map((yr) => (
                              <button
                                key={yr}
                                type="button"
                                onClick={() => handleQuickYearMonth(yr, selM || 1)}
                                className={`px-2 py-0.5 rounded text-[11px] font-medium tabular-nums transition-colors ${
                                  selY === yr
                                    ? 'bg-zinc-900 text-white'
                                    : 'bg-white border border-zinc-200/80 text-zinc-600 hover:bg-zinc-100'
                                }`}
                              >
                                {yr}
                              </button>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setQuickIsAu((v) => !v)}
                              className={`px-1.5 py-0.5 rounded border transition-colors ${
                                quickIsAu
                                  ? 'border-amber-300 bg-amber-50 text-amber-800 font-medium'
                                  : 'border-zinc-200/80 bg-white text-zinc-500'
                              }`}
                            >
                              {en ? 'AU' : '副卡'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setQuickIsClosed((v) => !v)}
                              className={`px-1.5 py-0.5 rounded border transition-colors ${
                                quickIsClosed
                                  ? 'border-zinc-400 bg-zinc-200/70 text-zinc-800 font-medium'
                                  : 'border-zinc-200/80 bg-white text-zinc-500'
                              }`}
                            >
                              {en ? 'Closed' : '已关'}
                            </button>
                          </div>
                        </div>

                        {/* 1..12 Month Grid */}
                        <div className="grid grid-cols-6 gap-1">
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((mo) => {
                            const isFuture = selY === curYear && mo > curMonth;
                            const active = selM === mo;
                            const enMoNames = [
                              'Jan',
                              'Feb',
                              'Mar',
                              'Apr',
                              'May',
                              'Jun',
                              'Jul',
                              'Aug',
                              'Sep',
                              'Oct',
                              'Nov',
                              'Dec',
                            ];
                            return (
                              <button
                                key={mo}
                                type="button"
                                disabled={isFuture}
                                onClick={() => handleQuickYearMonth(selY || curYear, mo)}
                                className={`h-6 rounded text-[11px] tabular-nums transition-colors ${
                                  active
                                    ? 'bg-zinc-900 text-white font-medium'
                                    : isFuture
                                    ? 'bg-zinc-100/60 text-zinc-300 cursor-not-allowed'
                                    : 'bg-white border border-zinc-200/70 text-zinc-600 hover:bg-zinc-100'
                                }`}
                              >
                                {en ? enMoNames[mo - 1] : `${mo}月`}
                              </button>
                            );
                          })}
                        </div>

                        {/* Issuer Filter Tabs */}
                        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pt-0.5">
                          {(
                            [
                              { id: 'Chase' as const, label: 'Chase' },
                              { id: 'Amex' as const, label: 'Amex' },
                              { id: 'Citi' as const, label: 'Citi' },
                              { id: 'BoA' as const, label: 'BoA' },
                              { id: 'Others' as const, label: en ? 'C1 / Others' : 'C1 / 其他' },
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setQuickPickGroup(tab.id)}
                              className={`shrink-0 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                                quickPickGroup === tab.id
                                  ? 'bg-zinc-200/90 text-zinc-900'
                                  : 'text-zinc-500 hover:text-zinc-800'
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>

                        {/* 1-Tap Card Chips */}
                        <div className="flex flex-wrap gap-1.5">
                          {POPULAR_QUICK_PICKS[quickPickGroup].map((item) => {
                            const countInWallet = profile.cards.filter(
                              (c) => c.catalogId === item.id
                            ).length;
                            const chipLabel = en ? item.en : item.zh;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => handleQuickPickAdd(item.id, item.zh, item.en)}
                                className="px-2 py-1 rounded-md border border-zinc-200/90 bg-white hover:border-zinc-400 active:bg-zinc-100 text-[11px] font-medium text-zinc-800 inline-flex items-center gap-1 transition-all shadow-2xs"
                              >
                                <span>+ {chipLabel}</span>
                                {countInWallet > 0 && (
                                  <span className="px-1 rounded bg-zinc-100 text-[10px] text-zinc-500 tabular-nums">
                                    {countInWallet}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>

                        {/* Last Quick-Added Feedback + 1-Tap Undo */}
                        {lastQuickAdded && (
                          <div className="pt-1 border-t border-zinc-200/60 flex items-center justify-between text-[11px] text-emerald-700 tabular-nums">
                            <span>
                              ✓{' '}
                              {en
                                ? `Added ${lastQuickAdded.en}`
                                : `已添加 ${lastQuickAdded.zh}`}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteCard(lastQuickAdded.id)}
                              className="inline-flex items-center gap-0.5 text-zinc-500 hover:text-zinc-900 font-medium"
                            >
                              <RotateCcw className="w-3 h-3" />
                              {en ? 'Undo' : '撤销'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Filter Capsules (Only when >= 5 cards to stay ultra-clean) */}
              {sortedCards.length >= 5 && (
                <div className="shrink-0 pb-2 border-b border-zinc-100 flex items-center gap-1 flex-wrap">
                  {(
                    [
                      {
                        id: 'all' as const,
                        label: en ? 'All' : '全部',
                        count: walletCounts.all,
                        show: true,
                      },
                      {
                        id: 'in524' as const,
                        label: en ? 'In 5/24' : '占 5/24',
                        count: walletCounts.in524,
                        show: true,
                      },
                      {
                        id: 'active' as const,
                        label: en ? 'Open' : '在用',
                        count: walletCounts.active,
                        show: true,
                      },
                      {
                        id: 'business' as const,
                        label: en ? 'Biz' : '商卡',
                        count: walletCounts.business,
                        show: walletCounts.business > 0 || walletFilter === 'business',
                      },
                      {
                        id: 'closed' as const,
                        label: en ? 'Closed' : '已关',
                        count: walletCounts.closed,
                        show: walletCounts.closed > 0 || walletFilter === 'closed',
                      },
                    ] as const
                  )
                    .filter((f) => f.show)
                    .map((f) => {
                      const active = walletFilter === f.id;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setWalletFilter(f.id)}
                          className={`px-2 py-0.5 rounded-md text-[11px] tabular-nums transition-colors ${
                            active
                              ? 'bg-zinc-900 text-white font-medium'
                              : 'text-zinc-500 hover:bg-zinc-100'
                          }`}
                        >
                          {f.label} {f.count}
                        </button>
                      );
                    })}
                </div>
              )}

              {/* Card List */}
              {sortedCards.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center py-7 text-center">
                  <p className="text-xs text-zinc-400 mb-3">
                    {en
                      ? 'Import a Credit Report PDF or tap Quick Pick to check 5/24, family rules & fee windows'
                      : '导入信报 PDF 或点选热门卡，自动测算 5/24、家族互斥与退年费日历'}
                  </p>
                  <div className="flex items-center justify-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setPasteOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-white transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      {en ? 'Import Report PDF / Paste' : '导入信报 PDF / 粘贴'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        updateProfile({ cards: buildSampleCards(today) });
                        setMobileTab('rules');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-lg border border-zinc-200/80 bg-zinc-50 hover:bg-zinc-100 text-xs font-medium text-zinc-700 transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-zinc-500" />
                      {en ? 'Sample Wallet' : '载入示例看效果'}
                    </button>
                  </div>
                </div>
              ) : filteredCards.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-400">
                  {en ? 'No cards match this filter · ' : '当前筛选下无卡片 · '}
                  <button
                    type="button"
                    onClick={() => setWalletFilter('all')}
                    className="text-zinc-700 underline hover:text-zinc-950"
                  >
                    {en ? 'Show All' : '查看全部'}
                  </button>
                </div>
              ) : (
                <ul
                  className={`divide-y divide-zinc-100 mt-1 overflow-y-auto ${
                    shouldStretchWallet ? 'lg:flex-1 lg:min-h-0' : ''
                  }`}
                >
                  {filteredCards.map((card) => {
                    const isPlannedFuture = !isCardOpenedBy(card, evalDate);
                    const in524 = isCardIn524(card, evalDate, profile.excludeAuFrom524, useEx);
                    const { exDrop, safeDrop } = get524DropDates(card.openedDate);
                    const dropStr = formatYmd(useEx ? exDrop : safeDrop).slice(0, 7);
                    const isEditing = editingId === card.id;
                    const displayCardName = getUserCardDisplayName(card, lang);

                    return (
                      <li
                        key={card.id}
                        className={`group py-2.5 ${card.closed ? 'opacity-50' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                                  ISSUER_BADGE_COLORS[card.issuer]
                                }`}
                              >
                                {getIssuerLabel(card.issuer, lang)}
                              </span>
                              <span
                                title={displayCardName}
                                className={`min-w-0 truncate text-xs font-medium ${
                                  card.closed ? 'line-through text-zinc-500' : 'text-zinc-900'
                                }`}
                              >
                                {displayCardName}
                              </span>
                              {isPlannedFuture && (
                                <button
                                  type="button"
                                  onClick={() => setSimDateYmd(card.openedDate)}
                                  title={
                                    en
                                      ? `Click to simulate on ${card.openedDate}`
                                      : `点击按 ${card.openedDate} 模拟`
                                  }
                                  className="shrink-0 px-1.5 py-0.5 rounded border border-amber-200/90 bg-amber-50 text-[10px] font-medium text-amber-800 hover:bg-amber-100/80 transition-colors"
                                >
                                  {en ? 'Planned' : '计划待开'}
                                </button>
                              )}
                              {card.closed && (
                                <span
                                  title={
                                    card.closedByGrantor
                                      ? en
                                        ? "Account closed at credit grantor's request"
                                        : '信报记录：银行主动关户 (Closed by credit grantor)'
                                      : undefined
                                  }
                                  className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] ${
                                    card.closedByGrantor
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200/75'
                                      : 'bg-zinc-100 text-zinc-500'
                                  }`}
                                >
                                  {card.closedByGrantor
                                    ? en
                                      ? 'Bank Closed'
                                      : '银行关户'
                                    : en
                                    ? 'Closed'
                                    : '已关'}
                                </span>
                              )}
                            </div>

                            {!isEditing && (
                              <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-400 tabular-nums flex-wrap">
                                <span>
                                  {card.openedDate}
                                  {card.closed && card.closedDate ? ` → ${card.closedDate}` : ''}
                                </span>
                                {card.annualFee > 0 && !card.closed && (
                                  <span>
                                    {en ? `· $${card.annualFee}/yr` : `· $${card.annualFee}/年`}
                                  </span>
                                )}
                                {card.kind === 'business' && !card.reportsToPersonal && (
                                  <span className="text-zinc-500">
                                    {en ? '· Biz (not in 5/24)' : '· 商卡不占 5/24'}
                                  </span>
                                )}
                                {card.kind === 'business' && card.reportsToPersonal && (
                                  <span className="text-amber-600 font-medium">
                                    {en ? '· Biz (reports to personal!)' : '· 商卡上个人信报'}
                                  </span>
                                )}
                                {card.kind === 'au' && (
                                  <span className="text-amber-600 font-medium">
                                    {en ? '· AU' : '· 副卡'}
                                  </span>
                                )}
                                {isPlannedFuture ? (
                                  <span className="text-amber-700">
                                    {en
                                      ? `· Active when Sim Date ≥ ${card.openedDate}`
                                      : `· 模拟日调至 ${card.openedDate} 后计入`}
                                  </span>
                                ) : (
                                  in524 && (
                                    <span className="text-zinc-600 font-medium">
                                      {en
                                        ? `· In 5/24 (drops ${dropStr})`
                                        : `· 占 5/24 (${dropStr} 出)`}
                                    </span>
                                  )
                                )}
                                {card.unidentified && !card.catalogId && (() => {
                                  const issuerName = getIssuerLabel(card.issuer, lang);
                                  const candidateGroups: { label: string; items: CatalogCard[] }[] = [];

                                  if (card.issuer === 'Amex') {
                                    const amexAll = CARD_CATALOG.filter((c) => c.issuer === 'Amex');
                                    const pCharge = amexAll.filter(
                                      (c) => c.kind === 'personal' && c.amexSlot === 'charge'
                                    );
                                    const pCredit = amexAll.filter(
                                      (c) => c.kind === 'personal' && c.amexSlot !== 'charge'
                                    );
                                    const biz = amexAll.filter((c) => c.kind === 'business');
                                    const firstGroup =
                                      card.amexSlot === 'charge'
                                        ? {
                                            label: en
                                              ? 'Amex · Personal Charge'
                                              : 'Amex · 个人签账卡 (Charge)',
                                            items: pCharge,
                                          }
                                        : {
                                            label: en
                                              ? 'Amex · Personal Credit'
                                              : 'Amex · 个人信用卡 (Credit)',
                                            items: pCredit,
                                          };
                                    const secondGroup =
                                      card.amexSlot === 'charge'
                                        ? {
                                            label: en
                                              ? 'Amex · Personal Credit'
                                              : 'Amex · 个人信用卡 (Credit)',
                                            items: pCredit,
                                          }
                                        : {
                                            label: en
                                              ? 'Amex · Personal Charge'
                                              : 'Amex · 个人签账卡 (Charge)',
                                            items: pCharge,
                                          };
                                    candidateGroups.push(firstGroup, secondGroup, {
                                      label: en ? 'Amex · Business' : 'Amex · 商业卡',
                                      items: biz,
                                    });
                                  } else if (card.issuer !== 'Other') {
                                    const sameIssuer = CARD_CATALOG.filter(
                                      (c) => c.issuer === card.issuer
                                    );
                                    const personal = sameIssuer.filter((c) => c.kind === 'personal');
                                    const biz = sameIssuer.filter((c) => c.kind === 'business');
                                    if (card.kind === 'business') {
                                      if (biz.length > 0) {
                                        candidateGroups.push({
                                          label: en
                                            ? `${issuerName} · Business`
                                            : `${issuerName} · 商业卡`,
                                          items: biz,
                                        });
                                      }
                                      if (personal.length > 0) {
                                        candidateGroups.push({
                                          label: en
                                            ? `${issuerName} · Personal`
                                            : `${issuerName} · 个人卡`,
                                          items: personal,
                                        });
                                      }
                                    } else {
                                      if (personal.length > 0) {
                                        candidateGroups.push({
                                          label: en
                                            ? `${issuerName} · Personal`
                                            : `${issuerName} · 个人卡`,
                                          items: personal,
                                        });
                                      }
                                      if (biz.length > 0) {
                                        candidateGroups.push({
                                          label: en
                                            ? `${issuerName} · Business`
                                            : `${issuerName} · 商业卡`,
                                          items: biz,
                                        });
                                      }
                                    }
                                  } else {
                                    candidateGroups.push(
                                      {
                                        label: en ? 'Other Issuers' : '其他常见卡',
                                        items: CARD_CATALOG.filter((c) => c.issuer === 'Other'),
                                      },
                                      {
                                        label: en ? 'Major Issuers' : '九大发卡行',
                                        items: CARD_CATALOG.filter((c) => c.issuer !== 'Other'),
                                      }
                                    );
                                  }

                                  return (
                                    <span className="relative overflow-hidden inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-amber-200/90 bg-amber-50 text-amber-800 text-[10px] font-medium hover:bg-amber-100/80 transition-colors">
                                      <span>{en ? 'Pick Card' : '选具体卡种'}</span>
                                      <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                                      <select
                                        aria-label={
                                          en ? 'Select exact card product' : '补选该笔信报记录的具体卡种'
                                        }
                                        value=""
                                        onChange={(e) => {
                                          if (e.target.value) {
                                            handleUpgradeCardProduct(card.id, e.target.value);
                                          }
                                        }}
                                        className="absolute inset-0 w-full h-full min-w-0 max-w-full opacity-0 cursor-pointer"
                                      >
                                        <option value="">
                                          {en
                                            ? `Select exact ${getIssuerLabel(card.issuer, 'en')} card…`
                                            : `选择具体 ${getIssuerLabel(card.issuer, 'zh')} 卡种（补全年费与家族互斥）…`}
                                        </option>
                                        {candidateGroups.map((grp) => (
                                          <optgroup key={grp.label} label={grp.label}>
                                            {grp.items.map((cand) => (
                                              <option key={cand.id} value={cand.id}>
                                                {formatCardWithFee(
                                                  getCatalogCardName(cand, lang),
                                                  cand.annualFee
                                                )}
                                              </option>
                                            ))}
                                          </optgroup>
                                        ))}
                                      </select>
                                    </span>
                                  );
                                })()}
                              </div>
                            )}
                          </div>

                          {!isEditing && (
                            <div className="flex items-center gap-1 shrink-0">
                              {/* Mobile touch-friendly edit trigger (32x32 hit box) */}
                              <button
                                type="button"
                                onClick={() => startEditCard(card)}
                                className="sm:hidden w-8 h-8 -mr-1 inline-flex items-center justify-center rounded-lg text-zinc-400 active:bg-zinc-100 hover:text-zinc-700"
                                title={en ? 'Edit or change status' : '编辑或更改状态'}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>

                              {/* Desktop hover-only actions: zero resting noise on active cards */}
                              <div className="hidden sm:flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={() => startEditCard(card)}
                                  className="p-1 text-zinc-400 hover:text-zinc-700"
                                  title={en ? 'Edit date, fee or product change' : '修改日期、年费或转卡'}
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleClosed(card.id)}
                                  className="px-1.5 py-0.5 rounded border border-zinc-200/80 text-[11px] text-zinc-500 hover:bg-zinc-50 bg-white"
                                  title={
                                    en
                                      ? 'Closed cards still count toward 5/24 within 24m, but free up card slots & annual fees'
                                      : '已关卡仍计入 24 个月内 5/24，但释放卡槽与年费提醒'
                                  }
                                >
                                  {card.closed
                                    ? en
                                      ? 'Reopen'
                                      : '恢复在用'
                                    : en
                                    ? 'Mark Closed'
                                    : '标为已关'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCard(card.id)}
                                  className="p-1 text-zinc-400 hover:text-rose-500"
                                  title={en ? 'Delete' : '删除'}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>

                        {isEditing && (
                          <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                            <input
                              type="date"
                              value={editDate}
                              onChange={(e) => setEditDate(e.target.value)}
                              className="h-8 sm:h-7 rounded border border-zinc-200/80 px-1.5 text-xs tabular-nums"
                            />
                            <div className="relative overflow-hidden h-8 sm:h-7 rounded border border-zinc-200/80 bg-white px-2 text-xs inline-flex items-center gap-1">
                              <span>
                                {editKind === 'business'
                                  ? en
                                    ? 'Biz'
                                    : '商卡'
                                  : editKind === 'au'
                                  ? en
                                    ? 'AU'
                                    : '副卡'
                                  : en
                                  ? 'Personal'
                                  : '个人'}
                              </span>
                              <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                              <select
                                value={editKind}
                                onChange={(e) => setEditKind(e.target.value as CardKind)}
                                className="absolute inset-0 w-full h-full min-w-0 max-w-full opacity-0 cursor-pointer"
                              >
                                <option value="personal">{en ? 'Personal' : '个人'}</option>
                                <option value="business">{en ? 'Biz' : '商卡'}</option>
                                <option value="au">{en ? 'AU' : '副卡'}</option>
                              </select>
                            </div>
                            {editFeeOpen ? (
                              <div className="flex items-center h-8 sm:h-7 rounded border border-zinc-200/80 px-1.5 text-xs w-20">
                                <span className="text-zinc-400 mr-0.5">$</span>
                                <input
                                  type="number"
                                  min={0}
                                  value={editFee}
                                  onChange={(e) => setEditFee(e.target.value)}
                                  aria-label={en ? 'Annual fee' : '年费'}
                                  className="w-full tabular-nums focus:outline-none"
                                />
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setEditFeeOpen(true)}
                                title={
                                  en
                                    ? 'Annual fee (tap to override, e.g. grandfathered or waived fee)'
                                    : '年费（老年费未涨 / 挑战免年费等可点击修改）'
                                }
                                className="h-8 sm:h-7 px-1.5 rounded text-xs text-zinc-500 tabular-nums inline-flex items-center gap-0.5 hover:bg-zinc-50 hover:text-zinc-800"
                              >
                                ${editFee}
                                <Pencil className="w-2.5 h-2.5 opacity-60" />
                              </button>
                            )}
                            {card.issuer !== 'Other' &&
                              (() => {
                                const { sameFamily, others } = getProductChangeCandidates(card);
                                if (sameFamily.length + others.length === 0) return null;
                                return (
                                  <div
                                    className="relative overflow-hidden h-8 sm:h-7 rounded border border-zinc-200/80 bg-white px-2 text-xs inline-flex items-center gap-1 hover:bg-zinc-50"
                                    title={
                                      en
                                        ? 'Product change keeps the same account: open date, 5/24 clock & AF anniversary stay unchanged'
                                        : '转卡保留同一账户：开卡日、5/24 计时与年费周年日不变'
                                    }
                                  >
                                    <span>{en ? 'Product change' : '转卡 PC'}</span>
                                    <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                                    <select
                                      aria-label={en ? 'Product change to another card' : '转卡到同行其他卡种'}
                                      value=""
                                      onChange={(e) => {
                                        if (e.target.value) handleProductChange(card.id, e.target.value);
                                      }}
                                      className="absolute inset-0 w-full h-full min-w-0 max-w-full opacity-0 cursor-pointer"
                                    >
                                      <option value="">
                                        {en ? 'Product change to…' : '转卡为…（开卡日不变）'}
                                      </option>
                                      {sameFamily.length > 0 && (
                                        <optgroup label={en ? 'Common PC paths' : '常见转卡路径'}>
                                          {sameFamily.map((cand) => (
                                            <option key={cand.id} value={cand.id}>
                                              {formatCardWithFee(getCatalogCardName(cand, lang), cand.annualFee)}
                                            </option>
                                          ))}
                                        </optgroup>
                                      )}
                                      {others.length > 0 && (
                                        <optgroup
                                          label={
                                            en
                                              ? `Other ${getIssuerLabel(card.issuer, 'en')} cards`
                                              : `${getIssuerLabel(card.issuer, 'zh')} 其他卡`
                                          }
                                        >
                                          {others.map((cand) => (
                                            <option key={cand.id} value={cand.id}>
                                              {formatCardWithFee(getCatalogCardName(cand, lang), cand.annualFee)}
                                            </option>
                                          ))}
                                        </optgroup>
                                      )}
                                    </select>
                                  </div>
                                );
                              })()}
                            <button
                              type="button"
                              onClick={() => {
                                handleToggleClosed(card.id);
                                setEditingId(null);
                              }}
                              className="h-8 sm:h-7 px-2.5 sm:px-2 rounded border border-zinc-200/80 text-zinc-600 hover:bg-zinc-50 text-xs"
                            >
                              {card.closed
                                ? en
                                  ? 'Reopen'
                                  : '恢复在用'
                                : en
                                ? 'Close'
                                : '标已关'}
                            </button>
                            <button
                              type="button"
                              onClick={() => saveEditCard(card)}
                              className="h-8 sm:h-7 px-2.5 sm:px-2 rounded bg-zinc-900 text-white text-xs inline-flex items-center gap-0.5"
                            >
                              <Check className="w-3 h-3" />
                              {en ? 'Save' : '保存'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCard(card.id)}
                              className="h-8 sm:h-7 px-2 sm:px-1.5 rounded border border-zinc-200/80 text-rose-500 hover:bg-rose-50 text-xs inline-flex items-center"
                              title={en ? 'Delete card' : '删除卡片'}
                            >
                              <Trash2 className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="h-8 sm:h-7 px-2 sm:px-1.5 rounded border border-zinc-200/80 text-zinc-500 text-xs inline-flex items-center"
                            >
                              <X className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* GRID ITEM 2 (TOP RIGHT): All-Issuer Velocity Rules + Target Card Pre-flight */}
          <section
            className={`${
              mobileTab === 'rules' ? 'block' : 'hidden'
            } lg:flex lg:flex-col lg:justify-between lg:col-span-7 ${CARD_SURFACE}`}
          >
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-semibold text-zinc-950 truncate min-w-0">
                  {en ? (
                    <>
                      <span className="sm:hidden">Velocity Rules</span>
                      <span className="hidden sm:inline">Issuer Velocity &amp; Slot Rules</span>
                    </>
                  ) : (
                    '各行申卡红线'
                  )}
                </h2>
                <div className="flex items-center gap-1.5 shrink-0">
                  {profile.cards.length === 0 && !isTimeTravel && (
                    <button
                      type="button"
                      onClick={() => setMobileTab('wallet')}
                      className="lg:hidden text-xs font-medium text-zinc-600 underline mr-0.5"
                    >
                      {en ? '+ Add' : '+ 加卡'}
                    </button>
                  )}

                  {/* Issuer Shutdown ("杀全家") Toggle & Policy Bar Trigger */}
                  <button
                    type="button"
                    onClick={() => setShutdownBarOpen((v) => !v)}
                    title={
                      en
                        ? 'Mark issuer shutdowns / blacklists (Chase ~7y, BoA 99y, Amex/Citi/C1 indefinite)'
                        : '标记曾被杀全家的银行（Chase ~7年、BoA 99年、Amex/Citi 等期限不定）'
                    }
                    className={`h-7 px-2 sm:px-2.5 rounded-lg border text-xs font-medium tabular-nums inline-flex items-center gap-1 transition-colors ${
                      activeShutdownCount > 0
                        ? 'border-rose-200 bg-rose-50/85 hover:bg-rose-100/80 text-rose-700'
                        : shutdownBarOpen
                        ? 'border-zinc-300 bg-zinc-100 text-zinc-800'
                        : 'border-zinc-200/80 bg-zinc-50/70 hover:bg-zinc-100 text-zinc-600'
                    }`}
                  >
                    <Ban className="w-3 h-3 shrink-0" />
                    <span>
                      {en ? 'Shutdown' : '杀全家'}
                      {activeShutdownCount > 0 ? ` (${activeShutdownCount})` : ''}
                    </span>
                    <ChevronDown className="hidden sm:block w-3 h-3 opacity-70 shrink-0" />
                  </button>

                  {/* Time-Travel Simulation Date Trigger */}
                  <button
                    type="button"
                    onClick={() => setSimBarOpen((v) => !v)}
                    className={`h-7 px-2 sm:px-2.5 rounded-lg border text-xs font-medium tabular-nums inline-flex items-center gap-1 transition-colors ${
                      isTimeTravel
                        ? 'border-zinc-900 bg-zinc-900 text-white'
                        : simBarOpen
                        ? 'border-zinc-300 bg-zinc-100 text-zinc-800'
                        : 'border-zinc-200/80 bg-zinc-50/70 hover:bg-zinc-100 text-zinc-600'
                    }`}
                    title={
                      en
                        ? 'Simulate eligibility on a future application date'
                        : '切换模拟基准日期，推演未来某天申卡时的 5/24 与各行冷却'
                    }
                  >
                    <Calendar className="w-3 h-3 shrink-0" />
                    {isTimeTravel ? (
                      <span>
                        <span className="hidden sm:inline">{en ? 'Sim: ' : '模拟日：'}</span>
                        {simDateYmd}
                      </span>
                    ) : (
                      <span>
                        <span className="sm:hidden">{en ? 'Today' : '今天'}</span>
                        <span className="hidden sm:inline">
                          {en ? 'Sim Date: Today' : '模拟日：今天'}
                        </span>
                      </span>
                    )}
                    <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
                  </button>
                  {isTimeTravel && (
                    <button
                      type="button"
                      onClick={() => setSimDateYmd(todayYmd)}
                      aria-label={en ? 'Reset to Today' : '重置回今天'}
                      title={en ? 'Reset to Today' : '重置回今天'}
                      className="h-7 px-1.5 sm:px-2 rounded-lg border border-zinc-200/80 bg-white hover:bg-zinc-50 text-xs text-zinc-500 hover:text-zinc-900 inline-flex items-center justify-center transition-colors"
                    >
                      <X className="sm:hidden w-3.5 h-3.5" />
                      <span className="hidden sm:inline">{en ? 'Reset' : '回今天'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleOpenShareCard}
                    aria-label={en ? 'Share result as image' : '生成分享图'}
                    title={
                      en
                        ? 'Generate a privacy-safe result image (no card names / numbers) to paste into forum posts'
                        : '生成排雷结果图（不含卡名与卡号），可直接粘贴到泥潭回帖'
                    }
                    className="h-7 w-7 rounded-lg border border-zinc-200/80 bg-zinc-50/70 hover:bg-zinc-100 text-zinc-600 inline-flex items-center justify-center transition-colors"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Expandable Issuer Shutdown ("杀全家" / 7-Year Blacklist) Selector Bar */}
              {shutdownBarOpen && (() => {
                const activeList = SHUTDOWN_TRACKED_ISSUERS.map(
                  (iss) => realTodayShutdownInfo.active[iss]
                ).filter((x): x is NonNullable<typeof x> => Boolean(x));

                const shortPillLabel = (iss: IssuerId): string => {
                  if (iss === 'CapitalOne') return 'C1';
                  if (iss === 'WellsFargo') return 'WF';
                  if (iss === 'USBank') return 'U.S. Bank';
                  return iss;
                };

                return (
                  <div className="mb-3 rounded-lg border border-zinc-200/80 bg-zinc-50/75 px-2.5 py-2 text-xs tabular-nums space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <span className="text-zinc-500 mr-0.5 leading-6 shrink-0">
                          {en ? 'Shutdown:' : '杀全家：'}
                        </span>
                        {SHUTDOWN_TRACKED_ISSUERS.map((iss) => {
                          const isOn = Boolean(realTodayShutdownInfo.active[iss]);
                          return (
                            <button
                              key={iss}
                              type="button"
                              onClick={() => handleToggleIssuerShutdown(iss)}
                              className={`h-6 px-1.5 rounded-md border text-[11px] font-medium transition-colors ${
                                isOn
                                  ? 'border-rose-300 bg-rose-600 text-white'
                                  : 'border-zinc-200/85 bg-white text-zinc-600 hover:bg-zinc-100'
                              }`}
                            >
                              {shortPillLabel(iss)}
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        onClick={() => setShutdownBarOpen(false)}
                        className="h-6 px-2 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white text-[11px] font-medium transition-colors shrink-0"
                      >
                        {en ? 'Done' : '完成'}
                      </button>
                    </div>

                    {activeList.length === 0 ? (
                      <p className="text-[11px] text-zinc-400">
                        {en
                          ? 'Select any bank that shut down your accounts (Chase tracks a ~7y window; BoA is 99y/permanent; Amex/Citi/C1/USB have no fixed release timer. Importing a credit report PDF with 2+ bank-closed cards & 0 open cards auto-detects Shutdown).'
                          : '点选曾被杀全家的银行（各行封禁机制不同：Chase 约 7 年观察期、BoA 俗称 99 年终身黑名单、Amex / Citi / C1 等无固定解封年限；导入信报 PDF 若某行 0 在用卡且 ≥2 张银行主动关户也会自动识别）。'}
                      </p>
                    ) : (
                      <div className="pt-1.5 border-t border-zinc-200/70 space-y-1.5">
                        {activeList.map((sd) => {
                          const metaCopy = getIssuerShutdownMetaCopy(sd, lang, evaluation.count524);
                          return (
                            <div
                              key={sd.issuer}
                              className="flex flex-wrap items-center justify-between gap-2"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-rose-800 min-w-[56px]">
                                  {getIssuerLabel(sd.issuer, lang)}
                                </span>
                                {sd.policy === 'chase_7y' ? (
                                  <>
                                    <span className="text-zinc-500">
                                      {en ? 'Closed:' : '被杀日：'}
                                    </span>
                                    <input
                                      type="date"
                                      aria-label={
                                        en
                                          ? `${getIssuerLabel(sd.issuer, 'en')} shutdown date`
                                          : `${getIssuerLabel(sd.issuer, 'zh')} 被杀日期`
                                      }
                                      value={sd.shutdownDate ?? ''}
                                      onChange={(e) =>
                                        handleSetShutdownDate(sd.issuer, e.target.value)
                                      }
                                      className="h-7 rounded-md border border-zinc-200/90 bg-white px-1.5 text-xs text-zinc-800 focus:outline-none focus:border-zinc-400"
                                    />
                                  </>
                                ) : (
                                  sd.shutdownDate && (
                                    <span className="text-[11px] text-zinc-500">
                                      {en
                                        ? `Closed ${sd.shutdownDate}`
                                        : `关户 ${sd.shutdownDate}`}
                                    </span>
                                  )
                                )}
                                <span className="text-[11px] text-zinc-500">
                                  {metaCopy.drawerHint}
                                </span>
                                {sd.source === 'auto' && (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200/70 text-[10px] text-rose-700">
                                    {en
                                      ? `Auto (${sd.grantorClosedCount} bank-closed)`
                                      : `信报识别 (${sd.grantorClosedCount}张)`}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleDismissShutdown(sd.issuer)}
                                className="text-[11px] text-zinc-400 hover:text-rose-600 transition-colors ml-auto"
                              >
                                {sd.source === 'auto'
                                  ? en
                                    ? 'Not shutdown'
                                    : '非杀全家·解除'
                                  : en
                                  ? 'Remove'
                                  : '解除'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Expandable Future-Date Time-Travel Bar */}
              {(simBarOpen || isTimeTravel) && (() => {
                const shiftMonthsFromToday = (months: number) =>
                  formatYmd(new Date(today.getFullYear(), today.getMonth() + months, today.getDate()));
                const realUnlock524 = useEx
                  ? realTodayEvaluation.exUnlockDate
                  : realTodayEvaluation.safeUnlockDate;
                const latestCardOpen =
                  sortedCards.length > 0 && sortedCards[0].openedDate > todayYmd
                    ? sortedCards[0].openedDate
                    : null;

                const presets: { label: string; ymd: string }[] = [
                  { label: en ? 'Today' : '今天', ymd: todayYmd },
                  { label: en ? '+1m' : '+1月', ymd: shiftMonthsFromToday(1) },
                  { label: en ? '+3m' : '+3月', ymd: shiftMonthsFromToday(3) },
                  { label: en ? '+6m' : '+6月', ymd: shiftMonthsFromToday(6) },
                  { label: en ? '+1y' : '+1年', ymd: shiftMonthsFromToday(12) },
                ];
                if (realUnlock524 && realUnlock524 > todayYmd) {
                  presets.push({
                    label: en ? `5/24 Drop (${realUnlock524})` : `出 5/24 (${realUnlock524})`,
                    ymd: realUnlock524,
                  });
                }
                if (latestCardOpen) {
                  presets.push({
                    label: en ? `Planned (${latestCardOpen})` : `计划卡日 (${latestCardOpen})`,
                    ymd: latestCardOpen,
                  });
                }
                const selectedShutdown7y =
                  realTodayShutdownInfo.active[selectedBureauIssuer]?.sevenYearDate;
                if (selectedShutdown7y && selectedShutdown7y > todayYmd) {
                  presets.push({
                    label: en
                      ? `${getIssuerLabel(selectedBureauIssuer, 'en')} 7y (${selectedShutdown7y})`
                      : `${getIssuerLabel(selectedBureauIssuer, 'zh')} 满7年 (${selectedShutdown7y})`,
                    ymd: selectedShutdown7y,
                  });
                }

                return (
                  <div className="mb-3 rounded-lg border border-zinc-200/80 bg-zinc-50/75 px-2.5 py-2 flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                    <span className="text-zinc-500 shrink-0">
                      {en ? 'Target Date:' : '推演日期：'}
                    </span>
                    <input
                      type="date"
                      aria-label={en ? 'Simulation target date' : '模拟申卡基准日期'}
                      value={simDateYmd}
                      onChange={(e) => {
                        if (e.target.value) setSimDateYmd(e.target.value);
                      }}
                      className="h-8 sm:h-7 rounded-md border border-zinc-200/90 bg-white px-1.5 text-xs text-zinc-800 focus:outline-none focus:border-zinc-400"
                    />
                    <div className="flex items-center gap-1 flex-wrap">
                      {presets.map((p) => (
                        <button
                          key={`${p.label}-${p.ymd}`}
                          type="button"
                          onClick={() => setSimDateYmd(p.ymd)}
                          className={`h-7 sm:h-6 px-2 rounded-md text-[11px] font-medium transition-colors ${
                            simDateYmd === p.ymd
                              ? 'bg-zinc-900 text-white'
                              : 'bg-white border border-zinc-200/80 text-zinc-600 hover:bg-zinc-100'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {/* Automatic Planned Future-Cards Hint Banner (Appears whenever wallet contains cards opened AFTER current simDateYmd) */}
              {evaluation.futureCardsCount > 0 && evaluation.latestFutureOpenDate && (
                <div className="mb-3 rounded-lg border border-amber-200/90 bg-amber-50/70 px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs text-amber-900 tabular-nums">
                  <span className="min-w-0 leading-relaxed">
                    {en
                      ? `${evaluation.futureCardsCount} planned card${
                          evaluation.futureCardsCount === 1 ? '' : 's'
                        } dated after ${simDateYmd} (not counted in current 5/24 & slots yet)`
                      : `卡包内含 ${evaluation.futureCardsCount} 张未来计划卡（晚于基准日 ${simDateYmd}，暂未计入当前 5/24 与卡槽）`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSimDateYmd(evaluation.latestFutureOpenDate!)}
                    className="shrink-0 font-semibold text-amber-800 underline underline-offset-2 hover:text-amber-950"
                  >
                    {en
                      ? `Sim at ${evaluation.latestFutureOpenDate} →`
                      : `按 ${evaluation.latestFutureOpenDate} 模拟 →`}
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-2.5">
                {evaluation.rules.map((rule) => {
                  const st = statusStyles[rule.status];
                  const isSelected = BIG_FIVE_ISSUERS.has(rule.issuer)
                    ? selectedBureauIssuer === rule.issuer
                    : !BIG_FIVE_ISSUERS.has(selectedBureauIssuer);
                  return (
                    <button
                      key={rule.issuer}
                      type="button"
                      onClick={() => handleSelectRuleTile(rule.issuer)}
                      className={`text-left rounded-lg border p-2.5 sm:p-3 transition-all duration-150 ${
                        isSelected
                          ? 'border-zinc-900 ring-1 ring-zinc-900 bg-zinc-50/40 shadow-[0_1px_3px_rgba(0,0,0,0.06)]'
                          : 'border-zinc-200/80 hover:border-zinc-300 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.02)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5 mb-1.5">
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <span data-share-logo={rule.issuer} className="inline-flex shrink-0">
                            <IssuerMark issuer={rule.issuer} />
                          </span>
                          <span className="text-xs font-medium text-zinc-700 truncate">
                            <span className="sm:hidden">
                              {rule.issuer === 'CapitalOne'
                                ? 'C1'
                                : rule.issuer === 'USBank'
                                ? en
                                  ? 'USB +'
                                  : 'USB / 其他'
                                : rule.label}
                            </span>
                            <span className="hidden sm:inline">{rule.label}</span>
                          </span>
                        </span>
                        <span
                          className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${st.badge}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                          {rule.badgeText ?? st.text}
                        </span>
                      </div>
                      {rule.gauge ? (
                        <>
                          <div className="text-[11px] text-zinc-500 truncate">{rule.gauge.caption}</div>
                          <div className="mt-0.5 flex items-baseline gap-1 tabular-nums">
                            <span className="text-[19px] leading-tight font-semibold tracking-tight text-zinc-950">
                              {rule.gauge.used}
                            </span>
                            <span className="text-[12px] font-medium text-zinc-500 whitespace-nowrap">
                              / {rule.gauge.limitWord} {rule.gauge.limit}
                            </span>
                          </div>
                          <GaugeBar used={rule.gauge.used} limit={rule.gauge.limit} status={rule.status} />
                        </>
                      ) : (
                        <div className="text-[17px] leading-snug font-semibold tracking-tight text-zinc-950 tabular-nums whitespace-nowrap truncate">
                          {renderTileHeadline(rule.headline)}
                        </div>
                      )}
                      <div
                        className={`${
                          rule.gauge ? 'mt-1.5' : 'mt-0.5'
                        } text-[11px] text-zinc-500 truncate tabular-nums`}
                      >
                        {rule.subline}
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedRuleSummary && (
                <div className="mt-3 pt-3 border-t border-zinc-100">
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedRuleSummary.metrics.map((m) => {
                      const chipTone =
                        m.status === 'blocked'
                          ? 'bg-rose-50/60 border-rose-200/80 text-rose-900'
                          : m.status === 'warn'
                          ? 'bg-amber-50/60 border-amber-200/80 text-amber-900'
                          : 'bg-zinc-50 border-zinc-200/75 text-zinc-800';
                      if (m.isHpMetric) {
                        return (
                          <button
                            key={m.label}
                            type="button"
                            onClick={() => handleToggleHpBar(selectedRuleSummary.issuer)}
                            title={en ? 'Edit recent Hard Pulls' : '点击修改近期 Hard Pull'}
                            className={`px-2.5 py-1 rounded-lg border text-xs tabular-nums inline-flex items-center gap-1.5 transition-all cursor-pointer ${chipTone} ${
                              hpBarOpen
                                ? 'ring-1 ring-zinc-900/25 shadow-2xs'
                                : 'hover:border-zinc-300'
                            }`}
                          >
                            <span className="text-zinc-500">{m.label}</span>
                            <span className="font-semibold tracking-tight">{m.value}</span>
                            <Pencil className="w-3 h-3 opacity-55 shrink-0" />
                          </button>
                        );
                      }
                      return (
                        <div
                          key={m.label}
                          className={`px-2.5 py-1 rounded-lg border text-xs tabular-nums inline-flex items-center gap-1.5 ${chipTone}`}
                        >
                          <span className="text-zinc-500">{m.label}</span>
                          <span className="font-semibold tracking-tight">{m.value}</span>
                        </div>
                      );
                    })}

                    {selectedRuleSummary.issuer === 'BoA' && (
                      <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-zinc-600 cursor-pointer select-none tabular-nums">
                        <input
                          type="checkbox"
                          checked={profile.hasBoaRelationship}
                          onChange={(e) => updateProfile({ hasBoaRelationship: e.target.checked })}
                          className="rounded border-zinc-300 accent-zinc-900"
                        />
                        <span>{en ? 'BoA Deposits / PR (7/12)' : '有 BoA 厚砖/PR (7/12)'}</span>
                      </label>
                    )}

                    {selectedRuleSummary.issuer === 'Chase' &&
                      (evaluation.auIn524 > 0 || profile.excludeAuFrom524) && (
                        <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-zinc-600 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={profile.excludeAuFrom524}
                            onChange={(e) => updateProfile({ excludeAuFrom524: e.target.checked })}
                            className="rounded border-zinc-300 accent-zinc-900"
                          />
                          <span>{en ? 'Exclude AU via Recon' : 'Recon 剔除副卡'}</span>
                        </label>
                      )}

                    {(selectedRuleSummary.issuer === 'Citi' ||
                      selectedRuleSummary.issuer === 'USBank') &&
                      !hpSnapshot.hasAnyHpInput && (
                        <button
                          type="button"
                          onClick={() => handleToggleHpBar(selectedRuleSummary.issuer)}
                          className={`ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs tabular-nums transition-colors ${
                            hpBarOpen
                              ? 'border-zinc-300 bg-zinc-100 text-zinc-900 font-medium'
                              : 'border-dashed border-zinc-200/90 hover:border-zinc-300 bg-zinc-50/40 hover:bg-zinc-100/70 text-zinc-500 hover:text-zinc-800'
                          }`}
                        >
                          <Plus className="w-3 h-3 shrink-0" />
                          <span>{en ? 'Recent HPs (Optional)' : '近期 HP (可选)'}</span>
                        </button>
                      )}
                  </div>

                  {/* Expandable Optional HP Bar: Defaults to Single 6m Total, Progressive Disclosure to EX/EQ/TU + Unapproved App Tracker */}
                  {(selectedRuleSummary.issuer === 'Citi' ||
                    selectedRuleSummary.issuer === 'USBank') &&
                    hpBarOpen && (() => {
                      const activePrimary = getBureauAdvice(
                        profile.state,
                        selectedRuleSummary.issuer,
                        lang
                      ).primary;
                      const allHps = profile.hardPulls ?? [];
                      const manualApps = allHps.filter((h) => !h.fromReport);
                      const reportHps = allHps.filter((h) => h.fromReport);
                      const isSplitView =
                        hpSnapshot.mode === 'per_bureau' ||
                        (hpSnapshot.mode === 'none' && hpSplitDraft);
                      const totalDated6m =
                        hpSnapshot.dated6m.EX + hpSnapshot.dated6m.EQ + hpSnapshot.dated6m.TU;

                      const formatHpChipLabel = (hp: HardPullRecord) => {
                        const issuerText = hp.issuer
                          ? `${getIssuerLabel(hp.issuer, lang)}${
                              hp.kind === 'business' ? (en ? ' Biz' : ' 商卡') : ''
                            }`
                          : hp.label || (en ? 'Inquiry' : '查询');
                        return `${issuerText} · ${hp.date} (${hp.bureau})`;
                      };

                      return (
                        <div className="mt-2 rounded-lg border border-zinc-200/80 bg-zinc-50/75 px-2.5 py-2 text-xs tabular-nums space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            {!isSplitView ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-zinc-500 shrink-0">
                                  {en ? '6m HPs:' : '近半年 HP：'}
                                </span>
                                <div className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-1.5 py-0.5">
                                  <button
                                    type="button"
                                    onClick={() => handleAdjustTotalHp(-1)}
                                    disabled={hpSnapshot.total6m <= totalDated6m}
                                    aria-label={en ? 'Decrease 6m HP total' : '减少近半年 HP 总数'}
                                    className="w-6 h-6 sm:w-5 sm:h-5 rounded hover:bg-zinc-100 active:bg-zinc-200/70 text-zinc-600 disabled:opacity-30 inline-flex items-center justify-center font-medium transition-colors"
                                  >
                                    −
                                  </button>
                                  <span className="w-5 text-center font-semibold text-zinc-900">
                                    {hpSnapshot.total6m}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleAdjustTotalHp(1)}
                                    aria-label={en ? 'Increase 6m HP total' : '增加近半年 HP 总数'}
                                    className="w-6 h-6 sm:w-5 sm:h-5 rounded hover:bg-zinc-100 active:bg-zinc-200/70 text-zinc-600 inline-flex items-center justify-center font-medium transition-colors"
                                  >
                                    +
                                  </button>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleSwitchToSplitHp(activePrimary)}
                                  className="px-2 py-1 sm:py-0.5 rounded-md border border-dashed border-zinc-200/90 hover:border-zinc-300 bg-white/70 hover:bg-white text-[11px] text-zinc-500 hover:text-zinc-800 transition-colors"
                                >
                                  {en ? 'Split by bureau ▾' : '按局细分 ▾'}
                                </button>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-zinc-500 shrink-0">
                                  {en ? '6m HPs:' : '各局半年 HP：'}
                                </span>
                                {(['EX', 'EQ', 'TU'] as const).map((bur) => {
                                  const isPri = activePrimary.includes(bur);
                                  return (
                                    <div
                                      key={bur}
                                      title={
                                        isPri
                                          ? en
                                            ? `${profile.state} primary bureau for ${selectedRuleSummary.label}`
                                            : `${profile.state} 州 ${selectedRuleSummary.label} 主拉信用局`
                                          : undefined
                                      }
                                      className={`inline-flex items-center gap-1 rounded-md border bg-white px-1.5 py-0.5 ${
                                        isPri ? 'border-zinc-300' : 'border-zinc-200/80'
                                      }`}
                                    >
                                      <span
                                        className={`text-[11px] ${
                                          isPri
                                            ? 'font-semibold text-zinc-900'
                                            : 'font-medium text-zinc-400'
                                        }`}
                                      >
                                        {bur}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => handleAdjustBureauHp(bur, -1)}
                                        disabled={hpSnapshot.hp6m[bur] <= hpSnapshot.dated6m[bur]}
                                        aria-label={en ? `Decrease ${bur} 6m HP` : `减少 ${bur} 半年 HP`}
                                        className="w-6 h-6 sm:w-5 sm:h-5 rounded hover:bg-zinc-100 active:bg-zinc-200/70 text-zinc-600 disabled:opacity-30 inline-flex items-center justify-center font-medium transition-colors"
                                      >
                                        −
                                      </button>
                                      <span className="w-4 text-center font-semibold text-zinc-900">
                                        {hpSnapshot.hp6m[bur]}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => handleAdjustBureauHp(bur, 1)}
                                        aria-label={en ? `Increase ${bur} 6m HP` : `增加 ${bur} 半年 HP`}
                                        className="w-6 h-6 sm:w-5 sm:h-5 rounded hover:bg-zinc-100 active:bg-zinc-200/70 text-zinc-600 inline-flex items-center justify-center font-medium transition-colors"
                                      >
                                        +
                                      </button>
                                    </div>
                                  );
                                })}
                                {reportHps.length === 0 && (
                                  <button
                                    type="button"
                                    onClick={handleSwitchToTotalHp}
                                    className="px-1.5 py-0.5 rounded text-[11px] text-zinc-400 hover:text-zinc-700 transition-colors"
                                  >
                                    {en ? 'Single total' : '合为总数'}
                                  </button>
                                )}
                              </div>
                            )}

                            <div className="flex items-center gap-2 ml-auto">
                              <button
                                type="button"
                                onClick={() => {
                                  const next = !unapprovedFormOpen;
                                  setUnapprovedFormOpen(next);
                                  if (next) {
                                    setHpFormTarget(
                                      selectedRuleSummary.issuer === 'Citi'
                                        ? 'Citi_personal'
                                        : 'USBank'
                                    );
                                    if (activePrimary[0]) setHpFormBureau(activePrimary[0]);
                                    setHpFormDate(simDateYmd);
                                  }
                                }}
                                className={`px-2 py-1 sm:py-0.5 rounded-md border text-[11px] font-medium transition-colors ${
                                  unapprovedFormOpen
                                    ? 'border-zinc-900 bg-zinc-900 text-white'
                                    : 'border-zinc-200/90 bg-white hover:bg-zinc-100 text-zinc-700'
                                }`}
                              >
                                {en ? '+ Unapproved App' : '+ 记未批申请'}
                              </button>
                              {hpSnapshot.hasAnyHpInput && (
                                <button
                                  type="button"
                                  onClick={handleClearAllHps}
                                  className="text-[11px] text-zinc-400 hover:text-rose-600 transition-colors"
                                >
                                  {en ? 'Clear' : '清空'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setHpBarOpen(false)}
                                className="px-2 py-1 sm:py-0.5 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white text-[11px] font-medium transition-colors"
                              >
                                {en ? 'Done' : '完成'}
                              </button>
                            </div>
                          </div>

                          {unapprovedFormOpen && (
                            <form
                              onSubmit={handleAddUnapprovedApp}
                              className="pt-1.5 border-t border-zinc-200/70 flex flex-wrap items-center gap-1.5"
                            >
                              <select
                                aria-label={en ? 'Application issuer' : '未批申请银行'}
                                value={hpFormTarget}
                                onChange={(e) =>
                                  setHpFormTarget(e.target.value as typeof hpFormTarget)
                                }
                                className="h-7 rounded-md border border-zinc-200/90 bg-white px-2 text-xs text-zinc-800 focus:outline-none focus:border-zinc-400"
                              >
                                <option value="Citi_personal">
                                  {en ? 'Citi Personal (1/8 · 2/65)' : 'Citi 个人 (算入 1/8 · 2/65)'}
                                </option>
                                <option value="Citi_business">
                                  {en ? 'Citi Business (1/95)' : 'Citi 商卡 (算入 1/95)'}
                                </option>
                                <option value="USBank">U.S. Bank</option>
                                <option value="Chase">Chase</option>
                                <option value="BoA">BoA</option>
                                <option value="Other">{en ? 'Other Lender' : '其他机构'}</option>
                              </select>
                              <input
                                type="date"
                                aria-label={en ? 'Application / HP date' : '申请或 HP 日期'}
                                value={hpFormDate}
                                onChange={(e) => setHpFormDate(e.target.value)}
                                className="h-7 rounded-md border border-zinc-200/90 bg-white px-1.5 text-xs text-zinc-800 focus:outline-none focus:border-zinc-400"
                              />
                              <select
                                aria-label={en ? 'Pulled credit bureau' : '被拉信用局'}
                                value={hpFormBureau}
                                onChange={(e) => setHpFormBureau(e.target.value as Bureau)}
                                className="h-7 rounded-md border border-zinc-200/90 bg-white px-2 text-xs text-zinc-800 focus:outline-none focus:border-zinc-400"
                              >
                                <option value="EX">EX</option>
                                <option value="EQ">EQ</option>
                                <option value="TU">TU</option>
                              </select>
                              <button
                                type="submit"
                                className="h-7 px-2.5 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors"
                              >
                                {en ? 'Add' : '记录'}
                              </button>
                            </form>
                          )}

                          {manualApps.length > 0 && (
                            <div className="pt-1 border-t border-zinc-200/60 flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] text-zinc-400">
                                {en ? 'Unapproved apps:' : '未批申请：'}
                              </span>
                              {manualApps.map((hp) => (
                                <span
                                  key={hp.id}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-zinc-200/90 text-[11px] text-zinc-700"
                                >
                                  <span>{formatHpChipLabel(hp)}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteHardPull(hp.id)}
                                    aria-label={en ? 'Remove record' : '删除记录'}
                                    className="text-zinc-400 hover:text-rose-600"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}

                          {reportHps.length > 0 && (
                            <div className="pt-1 border-t border-zinc-200/60 space-y-1">
                              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                                <span>
                                  {en
                                    ? `${reportHps.length} dated HP${
                                        reportHps.length === 1 ? '' : 's'
                                      } synced from credit report (auto-age with Sim Date)`
                                    : `已从信报同步 ${reportHps.length} 条带日期 HP（随模拟日自动过期）`}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setShowReportHpDetails((v) => !v)}
                                  className="text-zinc-700 hover:text-zinc-950 font-medium shrink-0"
                                >
                                  {showReportHpDetails
                                    ? en
                                      ? 'Hide ▴'
                                      : '收起 ▴'
                                    : en
                                    ? 'Details ▾'
                                    : '查看明细 ▾'}
                                </button>
                              </div>
                              {showReportHpDetails && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                  {reportHps.map((hp) => (
                                    <span
                                      key={hp.id}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-zinc-200/80 text-[11px] text-zinc-600"
                                    >
                                      <span>{formatHpChipLabel(hp)}</span>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteHardPull(hp.id)}
                                        aria-label={en ? 'Remove HP' : '移除该条 HP'}
                                        className="text-zinc-400 hover:text-rose-600"
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                  {(() => {
                    const detailIssuer: IssuerId =
                      issuerFilterMode === 'single' ? selectedBureauIssuer : selectedRuleSummary.issuer;
                    const curSd =
                      evaluation.shutdowns[detailIssuer] ??
                      evaluation.shutdowns[selectedRuleSummary.issuer];
                    const singleHint =
                      !curSd
                        ? evaluation.singleGrantorHints[detailIssuer] ??
                          evaluation.singleGrantorHints[selectedRuleSummary.issuer]
                        : undefined;

                    if (curSd) {
                      const curMeta = getIssuerShutdownMetaCopy(curSd, lang, evaluation.count524);
                      return (
                        <div
                          className={`mt-2 rounded-lg border px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums ${
                            curSd.phase === 'active_ban'
                              ? 'border-rose-200/85 bg-rose-50/55 text-rose-900'
                              : 'border-amber-200/85 bg-amber-50/55 text-amber-900'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                            <Ban className="w-3.5 h-3.5 shrink-0 opacity-80" />
                            <span>
                              {getIssuerLabel(curSd.issuer, lang)}{' '}
                              {curSd.source === 'auto'
                                ? en
                                  ? `Auto-detected (${curSd.grantorClosedCount} bank-closed)`
                                  : `信报识别 (${curSd.grantorClosedCount} 张银行主动关户)`
                                : en
                                ? 'Marked Shutdown'
                                : '已标记杀全家'}
                              {curMeta.stripSuffix}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-2.5 shrink-0 ml-auto">
                            {curSd.policy === 'chase_7y' && (
                              <button
                                type="button"
                                onClick={() => setShutdownBarOpen((v) => !v)}
                                className="underline underline-offset-2 hover:opacity-80 font-medium"
                              >
                                {curSd.shutdownDate
                                  ? en
                                    ? 'Edit date'
                                    : '改关户日'
                                  : en
                                  ? 'Set date (~7y)'
                                  : '填日期算7年'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDismissShutdown(curSd.issuer)}
                              className="text-zinc-500 hover:text-zinc-900 transition-colors"
                            >
                              {curSd.source === 'auto'
                                ? en
                                  ? 'Not shutdown'
                                  : '非杀全家·解除'
                                : en
                                ? 'Clear'
                                : '解除'}
                            </button>
                          </span>
                        </div>
                      );
                    }

                    if (singleHint) {
                      return (
                        <div className="mt-2 rounded-lg border border-dashed border-zinc-200/90 bg-zinc-50/60 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600 tabular-nums">
                          <span>
                            {singleHint.reason === 'mass'
                              ? en
                                ? `${singleHint.count} ${getIssuerLabel(singleHint.issuer, 'en')} cards closed within the same month${
                                    singleHint.closedDate ? ` (${singleHint.closedDate.slice(0, 7)})` : ''
                                  }, none open — possible shutdown`
                                : `${getIssuerLabel(singleHint.issuer, 'zh')} 有 ${singleHint.count} 张卡同月关闭${
                                    singleHint.closedDate ? ` (${singleHint.closedDate.slice(0, 7)})` : ''
                                  }且已无在用卡，疑似杀全家`
                              : en
                              ? `1 bank-closed ${getIssuerLabel(singleHint.issuer, 'en')} card on report${
                                  singleHint.closedDate ? ` (${singleHint.closedDate})` : ''
                                } — ignore if closed for inactivity`
                              : `信报含 1 张 ${getIssuerLabel(singleHint.issuer, 'zh')} 银行主动关户${
                                  singleHint.closedDate ? ` (${singleHint.closedDate})` : ''
                                }（抽屉卡长期未刷被关可忽略）`}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleEnableShutdown(singleHint.issuer, singleHint.closedDate)
                            }
                            className="font-medium text-rose-700 hover:text-rose-900 underline underline-offset-2 shrink-0 ml-auto"
                          >
                            {en ? 'Mark Shutdown' : '属杀全家·标记'}
                          </button>
                        </div>
                      );
                    }

                    return null;
                  })()}

                  {selectedRuleSummary.alerts.length > 0 && (
                    <div className="mt-2 space-y-1 text-xs">
                      {selectedRuleSummary.alerts.map((al, i) => (
                        <div
                          key={i}
                          className={`tabular-nums leading-relaxed ${
                            al.level === 'blocked'
                              ? 'text-rose-700'
                              : al.level === 'warn'
                              ? 'text-amber-700'
                              : 'text-zinc-500'
                          }`}
                        >
                          · {renderWithPhoneLinks(al.text)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Compact Single-Line Target Card Pre-flight Selector (Scoped to Selected Issuer) */}
            </div>
            <div className="mt-3 pt-3 border-t border-zinc-100">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-500 shrink-0">
                    {issuerFilterMode === 'single'
                      ? en
                        ? `Check ${selectedIssuerDisplay}:`
                        : `模拟申 ${selectedIssuerDisplay}：`
                      : en
                      ? 'Check Others:'
                      : '模拟申其他行：'}
                  </span>
                  <div className="relative overflow-hidden flex-1 min-w-0 h-9 sm:h-8 rounded-lg border border-zinc-200/80 bg-zinc-50/60 px-2.5 text-xs text-zinc-700 tabular-nums inline-flex items-center justify-between gap-1.5 focus-within:border-zinc-400 transition-colors">
                    <span
                      className={`truncate ${targetCheck ? 'text-zinc-900 font-medium' : 'text-zinc-500'}`}
                    >
                      {targetCheck
                        ? formatCardWithFee(
                            getCatalogCardName(targetCheck.target, lang),
                            targetCheck.target.annualFee
                          )
                        : issuerFilterMode === 'single'
                        ? en
                          ? `Select ${selectedIssuerDisplay} card (${groupedTargetOptions.totalCount} cards · family & hidden rules)…`
                          : `选择 ${selectedIssuerDisplay} 目标卡（共 ${groupedTargetOptions.totalCount} 张 · 测互斥与隐藏规则）…`
                        : en
                        ? 'Select U.S. Bank / WF / Barclays / Bilt / Discover card…'
                        : '选择 U.S. Bank / WF / Barclays / Bilt / Discover 目标卡…'}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <select
                      aria-label={en ? 'Simulate new card eligibility' : '模拟申新卡排雷'}
                      value={targetCardId}
                      onChange={(e) => handleTargetCardChange(e.target.value)}
                      className="absolute inset-0 w-full h-full min-w-0 max-w-full opacity-0 cursor-pointer"
                    >
                      <option value="">
                        {issuerFilterMode === 'single'
                          ? en
                            ? `Select ${selectedIssuerDisplay} card (${groupedTargetOptions.totalCount} cards · family & hidden rules)…`
                            : `选择 ${selectedIssuerDisplay} 目标卡（共 ${groupedTargetOptions.totalCount} 张 · 测互斥与隐藏规则）…`
                          : en
                          ? 'Select U.S. Bank / WF / Barclays / Bilt / Discover card…'
                          : '选择 U.S. Bank / WF / Barclays / Bilt / Discover 目标卡…'}
                      </option>
                      {groupedTargetOptions.groups.map((grp) => (
                        <optgroup key={grp.label} label={grp.label}>
                          {grp.cards.map((c) => (
                            <option key={c.id} value={c.id}>
                              {formatCardWithFee(getCatalogCardName(c, lang), c.annualFee)}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  {targetCardId && (
                    <button
                      type="button"
                      onClick={() => setTargetCardId('')}
                      className="text-xs text-zinc-400 hover:text-zinc-700 px-1 transition-colors"
                    >
                      {en ? 'Clear' : '清除'}
                    </button>
                  )}
                </div>

                {targetCheck && (
                  <div
                    className={`mt-2.5 rounded-lg border p-2.5 text-xs space-y-1 tabular-nums ${
                      targetCheck.verdict === 'blocked'
                        ? 'bg-rose-50/55 border-rose-200/85 text-rose-950'
                        : targetCheck.verdict === 'warn'
                        ? 'bg-amber-50/55 border-amber-200/85 text-amber-950'
                        : 'bg-emerald-50/55 border-emerald-200/85 text-emerald-950'
                    }`}
                  >
                    <div className="font-medium flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          statusStyles[targetCheck.verdict].dot
                        }`}
                      />
                      <span>
                        {getCatalogCardName(targetCheck.target, lang)}
                        {en ? ': ' : '：'}
                        {targetCheck.headline}
                      </span>
                    </div>
                    {targetCheck.messages.map((m, idx) => (
                      <div key={idx} className="text-zinc-700 leading-relaxed pl-3">
                        · {renderWithPhoneLinks(m.text)}
                      </div>
                    ))}
                  </div>
                )}
                {/* Mobile 1-line Bureau Pull Preview & Jump Link (<lg only) */}
                <div className="lg:hidden mt-3 pt-2.5 border-t border-zinc-100 flex items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-500 truncate tabular-nums">
                    {profile.state} · {selectedIssuerDisplay}{' '}
                    {en ? 'Pull:' : '主力拉局：'}
                    <span className="ml-1 font-semibold text-zinc-800">
                      {bureauAdvice.primary.join(' / ')}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setMobileTab('fees')}
                    className="shrink-0 font-medium text-zinc-800 active:opacity-70"
                  >
                    {en ? 'Recon & Freeze →' : '锁局与 Recon →'}
                  </button>
                </div>
            </div>
          </section>

          {/* GRID ITEM 3 (FULL-WIDTH WHEN <=5 CARDS, BOTTOM-RIGHT WHEN >=6 CARDS): State Credit Bureau & Freeze Reference */}
          <section
            className={`${mobileTab === 'fees' ? 'block' : 'hidden'} lg:block ${
              isTallTwoRowWallet ? 'lg:col-span-7' : 'lg:col-span-12'
            } ${CARD_SURFACE}`}
          >
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
                <h2 className="text-sm font-semibold text-zinc-950 shrink-0">
                  {en
                    ? `${profile.state} Credit Bureau Pulls & Freeze Guide`
                    : `${profile.state} 州信用局与锁局参考`}
                </h2>
                <div className="-mx-1 px-1 overflow-x-auto no-scrollbar flex items-center gap-1 flex-nowrap sm:flex-wrap sm:mx-0 sm:px-0">
                  {BUREAU_ISSUERS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => handleSelectBureauPill(b.id)}
                      className={`shrink-0 px-2.5 py-1 sm:px-2 sm:py-0.5 rounded-md text-xs transition-colors ${
                        selectedBureauIssuer === b.id
                          ? 'bg-zinc-900 text-white font-medium'
                          : 'text-zinc-500 bg-zinc-50 sm:bg-transparent hover:bg-zinc-100'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap text-xs mb-2 tabular-nums">
                <span className="text-zinc-500">{en ? 'Primary Pull:' : '主力 Pull：'}</span>
                {bureauAdvice.primary.map((b) => (
                  <span
                    key={b}
                    className="px-2 py-0.5 rounded bg-zinc-900 text-white font-medium tracking-tight"
                  >
                    {b}
                    {hpSnapshot.mode === 'per_bureau' ? ` · ${hpSnapshot.hp6m[b]} HP` : ''}
                  </span>
                ))}
                {bureauAdvice.secondary.length > 0 && (
                  <>
                    <span className="text-zinc-400 ml-1">{en ? 'Occasional:' : '偶见：'}</span>
                    {bureauAdvice.secondary.map((b) => (
                      <span
                        key={b}
                        className="px-2 py-0.5 rounded border border-zinc-200/80 text-zinc-600"
                      >
                        {b}
                        {hpSnapshot.mode === 'per_bureau' ? ` · ${hpSnapshot.hp6m[b]} HP` : ''}
                      </span>
                    ))}
                  </>
                )}
              </div>

              <p className="text-xs text-zinc-600 leading-relaxed tabular-nums">
                {renderWithPhoneLinks(bureauAdvice.tip)}
              </p>
              <p className="mt-1.5 pt-1.5 border-t border-zinc-100 text-xs text-zinc-500 leading-relaxed tabular-nums">
                {renderWithPhoneLinks(bureauAdvice.recon)}
              </p>
          </section>
        </div>

        {/* FULL-WIDTH BOTTOM BAR: Annual Fee & Downgrade Anti-Clawback Timeline */}
        <section
          ref={feeSectionRef}
          className={`${
            mobileTab === 'fees' ? 'block' : 'hidden'
          } lg:block mt-4 sm:mt-5 bg-white border rounded-xl p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-all ${
            feeHighlight ? 'border-amber-300 ring-2 ring-amber-200/70' : 'border-zinc-200/80'
          }`}
        >
          <div className="flex items-start sm:items-center justify-between gap-2 mb-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-2 min-w-0">
              <h2 className="text-sm font-semibold text-zinc-950">
                {en ? 'Annual Fee & No-Fee Downgrade Calendar' : '年费与免年费降级日历'}
              </h2>
              {totalActiveAnnualFee > 0 && (
                <span className="text-xs text-zinc-400 tabular-nums">
                  {en
                    ? `Active total $${totalActiveAnnualFee}/yr · ${feeTimeline.length} fee card${
                        feeTimeline.length === 1 ? '' : 's'
                      }`
                    : `在用合计 $${totalActiveAnnualFee}/年 · 共 ${feeTimeline.length} 张年费卡`}
                </span>
              )}
            </div>
            {feeTimeline.length > 0 && (
              <button
                type="button"
                onClick={handleExportIcs}
                className="shrink-0 h-7 px-2.5 rounded-lg border border-zinc-200/80 hover:bg-zinc-50 text-xs font-medium text-zinc-700 inline-flex items-center gap-1 transition-colors"
              >
                <Calendar className="w-3.5 h-3.5 text-zinc-500" />
                {en ? 'Export .ics' : '导出 .ics 日历'}
              </button>
            )}
          </div>

          {feeTimeline.length === 0 ? (
            <p className="text-xs text-zinc-400 py-2">
              {en ? 'No active annual-fee cards' : '暂无在用年费卡'}
            </p>
          ) : (
            <>
              <div className="divide-y divide-zinc-100">
                {visibleFeeItems.map((item) => {
                  const inRefundWindow = item.daysFromToday <= 0;
                  const upcomingSoon = item.daysFromToday > 0 && item.daysFromToday <= 45;
                  const feeCardName = getUserCardDisplayName(item.card, lang);
                  const feeDowngrade = getUserCardDowngrade(item.card, lang);

                  return (
                    <div key={item.card.id} className="py-2.5 first:pt-0 last:pb-0">
                      <div className="grid grid-cols-1 md:grid-cols-12 md:items-center gap-1.5 md:gap-4">
                        {/* Col 1-4: Issuer + Card Name + Fee (+ Mobile Status Pill) */}
                        <div className="md:col-span-4 flex items-center justify-between md:justify-start gap-2 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                                ISSUER_BADGE_COLORS[item.card.issuer]
                              }`}
                            >
                              {getIssuerLabel(item.card.issuer, lang)}
                            </span>
                            <span
                              title={feeCardName}
                              className="text-xs font-medium text-zinc-900 truncate min-w-0"
                            >
                              {feeCardName}
                            </span>
                            <span className="text-xs text-zinc-400 tabular-nums shrink-0">
                              ${item.card.annualFee}
                            </span>
                          </div>

                          <span
                            className={`md:hidden shrink-0 px-2 py-0.5 rounded-full text-[10px] font-medium tabular-nums ${
                              inRefundWindow
                                ? 'bg-amber-50 text-amber-700 border border-amber-200/80'
                                : upcomingSoon
                                ? 'bg-zinc-900 text-white'
                                : 'bg-zinc-100 text-zinc-600'
                            }`}
                          >
                            {inRefundWindow
                              ? item.daysFromToday === 0
                                ? en
                                  ? 'Today · Refund'
                                  : '今日 · 退费期'
                                : en
                                ? `+${Math.abs(item.daysFromToday)}d · Refund`
                                : `满 ${Math.abs(item.daysFromToday)}天 · 退费`
                              : en
                              ? `In ${item.daysFromToday}d`
                              : `${item.daysFromToday} 天后`}
                          </span>
                        </div>

                        {/* Col 5-9: 365-day Safe Date & Free Downgrade Path (Wraps cleanly on mobile so nothing truncates unreadably) */}
                        <div className="md:col-span-6 text-[11px] text-zinc-500 tabular-nums min-w-0">
                          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-2.5 gap-y-0.5">
                            <span className="shrink-0">
                              {en
                                ? `365-Day Mark: ${item.anniversaryDate}`
                                : `满365天：${item.anniversaryDate}`}
                            </span>
                            <span
                              className="whitespace-normal md:truncate leading-relaxed"
                              title={feeDowngrade}
                            >
                              {en ? `Downgrade: ${feeDowngrade}` : `降级：${feeDowngrade}`}
                            </span>
                          </div>
                          {inRefundWindow && (
                            <div className="mt-0.5 text-[11px] text-amber-700 leading-relaxed">
                              {en
                                ? `Refund rule: ${item.refundRuleNote}`
                                : `退费规则：${item.refundRuleNote}`}
                            </div>
                          )}
                        </div>

                        {/* Col 10-12: Desktop Countdown Status Pill */}
                        <div className="hidden md:flex md:col-span-2 md:justify-end">
                          <span
                            className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${
                              inRefundWindow
                                ? 'bg-amber-50 text-amber-700 border border-amber-200/80'
                                : upcomingSoon
                                ? 'bg-zinc-900 text-white'
                                : 'bg-zinc-100 text-zinc-600'
                            }`}
                          >
                            {inRefundWindow
                              ? item.daysFromToday === 0
                                ? en
                                  ? 'Anniversary today · Refund window'
                                  : '今日满周年 · 退费期'
                                : en
                                ? `${Math.abs(item.daysFromToday)}d past anniv · Refund window`
                                : `满周年 ${Math.abs(item.daysFromToday)} 天 · 退费期`
                              : en
                              ? `Anniversary in ${item.daysFromToday}d`
                              : `${item.daysFromToday} 天后满周年`}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {(hiddenFeeCount > 0 || (showAllFees && feeTimeline.length > 4)) && (
                <div className="mt-3 pt-2.5 border-t border-zinc-100 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setShowAllFees((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800 tabular-nums transition-colors"
                  >
                    {showAllFees ? (
                      <>
                        {en
                          ? 'Collapse later cards (show next 90 days)'
                          : '收起远期年费卡（仅看近 90 天）'}
                        <ChevronUp className="w-3.5 h-3.5" />
                      </>
                    ) : (
                      <>
                        {en
                          ? `Show ${hiddenFeeCount} more card${
                              hiddenFeeCount === 1 ? '' : 's'
                            } (90+ days out)`
                          : `展开其余 ${hiddenFeeCount} 张远期年费卡（90 天后）`}
                        <ChevronDown className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </main>

      {shareCard && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/40 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-6"
          onClick={closeShareCard}
        >
          <div
            role="dialog"
            aria-label={en ? 'Share result image' : '分享排雷结果图'}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[640px] bg-white rounded-t-2xl sm:rounded-2xl shadow-xl border border-zinc-200/80 p-4 sm:p-5"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-zinc-950">
                {en ? 'Share result image' : '分享排雷结果'}
              </h3>
              <button
                type="button"
                onClick={closeShareCard}
                aria-label={en ? 'Close' : '关闭'}
                className="w-8 h-8 -mr-1.5 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-800 hover:bg-zinc-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={shareCard.url}
              alt={en ? 'Card Pilot result summary' : 'Card Pilot 排雷结果'}
              className="w-full rounded-lg border border-zinc-200/80"
            />
            <p className="mt-2.5 text-[11px] text-zinc-500 leading-relaxed">
              {en
                ? 'Only the 6 bank summaries are included — no card names, account numbers or open-date list. Paste it straight into a forum reply.'
                : '只包含 6 个银行的状态汇总，不含卡名、卡号和开卡日明细，可直接粘贴到泥潭回帖。'}
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              {canNativeShare && (
                <button
                  type="button"
                  onClick={handleNativeShare}
                  className="sm:hidden h-9 px-3 rounded-lg border border-zinc-200/80 text-xs font-medium text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  {en ? 'Share / Save' : '分享 / 存图'}
                </button>
              )}
              <a
                href={shareCard.url}
                download={shareFileName}
                className="h-9 sm:h-8 px-3 rounded-lg border border-zinc-200/80 text-xs font-medium text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                {en ? 'Download PNG' : '下载 PNG'}
              </a>
              {canCopyImage && (
                <button
                  type="button"
                  onClick={handleCopyShareImage}
                  className="h-9 sm:h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  {shareCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {shareCopied ? (en ? 'Copied' : '已复制') : en ? 'Copy image' : '复制图片'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
