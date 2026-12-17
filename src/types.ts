export type Language = 'zh' | 'en';

export type IssuerId =
  | 'Chase'
  | 'Amex'
  | 'Citi'
  | 'BoA'
  | 'CapitalOne'
  | 'USBank'
  | 'WellsFargo'
  | 'Barclays'
  | 'Discover'
  | 'Bilt'
  | 'Other';

export type CardKind = 'personal' | 'business' | 'au';

export type AmexSlotType = 'credit' | 'charge';

export type Bureau = 'EX' | 'EQ' | 'TU';

export type CardFamily =
  | 'chase_sapphire'
  | 'chase_ink'
  | 'chase_marriott'
  | 'chase_ritz'
  | 'chase_southwest'
  | 'chase_ihg'
  | 'chase_united'
  | 'chase_avios'
  | 'amex_mr_charge'
  | 'amex_blue_cash'
  | 'amex_delta'
  | 'amex_delta_biz'
  | 'amex_hilton'
  | 'amex_marriott'
  | 'citi_strata'
  | 'citi_aa'
  | 'boa_atmos'
  | 'c1_venture';

export interface CatalogCard {
  id: string;
  name: string;
  nameEn?: string;
  issuer: IssuerId;
  aliases: string[];
  kind: 'personal' | 'business';
  annualFee: number;
  amexSlot?: AmexSlotType;
  reportsToPersonal: boolean;
  downgradeTo: string;
  downgradeToEn: string;
  family?: CardFamily;
  /** Ladder rank inside upward-only families */
  tierRank?: number;
  discontinued?: boolean;
}

export interface UserCard {
  id: string;
  catalogId?: string;
  name: string;
  issuer: IssuerId;
  openedDate: string; // YYYY-MM-DD
  kind: CardKind;
  annualFee: number;
  amexSlot?: AmexSlotType;
  reportsToPersonal: boolean;
  downgradeTo: string;
  closed?: boolean;
  closedDate?: string; // YYYY-MM-DD
  /** True when credit report indicates lender-initiated closure (e.g. "Account closed at credit grantor's request") */
  closedByGrantor?: boolean;
  /** True when imported from a credit report furnisher code (e.g. JPMCB CARD / AMEX) without exact product name */
  unidentified?: boolean;
}

export interface IssuerShutdownRecord {
  /** True when issuer is marked in shutdown/blacklist; false when user explicitly dismisses an auto-detected report shutdown */
  active: boolean;
  /** Optional shutdown date YYYY-MM-DD (used to count the 7-year observation window) */
  date?: string;
}

export interface HardPullRecord {
  id: string;
  date: string; // YYYY-MM-DD
  bureau: Bureau;
  /** Matched issuer when recognizable (e.g. 'Citi' feeds 1/8 · 2/65 · Biz 1/95 even for unapproved apps) */
  issuer?: IssuerId;
  kind?: 'personal' | 'business';
  /** Raw creditor / inquiry label (e.g. 'CITI CARDS CBNA', 'JPMCB CARD') */
  label?: string;
  fromReport?: boolean;
}

export interface ProfileData {
  state: string;
  hasBoaRelationship: boolean;
  excludeAuFrom524: boolean;
  cards: UserCard[];
  /** Optional single 6-month total HP count when user doesn't distinguish EX/EQ/TU */
  manualHpTotal6m?: number;
  /** Optional manual 6-month HP count override per bureau (when user splits by EX/EQ/TU) */
  manualHp6m?: Partial<Record<Bureau, number>>;
  /** Optional dated Hard Pull / unapproved Application records (auto-ages with Simulation Date & feeds Citi 1/8 · 2/65) */
  hardPulls?: HardPullRecord[];
  /** Optional per-issuer shutdown ("杀全家" / 小黑屋) manual toggles, dates, or auto-detection dismissals */
  shutdowns?: Partial<Record<IssuerId, IssuerShutdownRecord>>;
}

export interface AppStorage {
  activePlayer: 'P1' | 'P2';
  P1: ProfileData;
  P2: ProfileData;
}

export type RuleStatus = 'ok' | 'warn' | 'blocked';

export interface IssuerRuleMetric {
  label: string;
  value: string;
  status?: RuleStatus;
  /** True for the interactive Hard Pull metric chip in Citi / U.S. Bank panels */
  isHpMetric?: boolean;
}

export interface IssuerRuleGauge {
  /** What is being counted, incl. rule name, e.g. "近 24 月新卡（5/24）" */
  caption: string;
  used: number;
  limit: number;
  /** Word before the limit, e.g. "上限" / "建议" / "cap" / "ideal" */
  limitWord: string;
}

export interface IssuerRuleSummary {
  issuer: IssuerId;
  label: string;
  status: RuleStatus;
  /** Optional custom status pill text (e.g. '小黑屋' / 'Shutdown') */
  badgeText?: string;
  headline: string;
  /** Tile gauge "used / limit" with segmented bar (omitted during shutdown phrases) */
  gauge?: IssuerRuleGauge;
  subline: string;
  metrics: IssuerRuleMetric[];
  alerts: { level: RuleStatus; text: string }[];
  details: string[];
}

export interface TargetCardCheckResult {
  target: CatalogCard;
  verdict: RuleStatus;
  headline: string;
  messages: { level: RuleStatus; text: string }[];
}

export interface AnnualFeeItem {
  card: UserCard;
  anniversaryDate: string; // YYYY-MM-DD
  refundWindowEnd: string; // YYYY-MM-DD
  daysFromToday: number;
  isFirstYear: boolean;
  refundRuleNote: string;
}
