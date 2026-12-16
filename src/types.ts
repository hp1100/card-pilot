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
  /** True when imported from a credit report furnisher code (e.g. JPMCB CARD / AMEX) without exact product name */
  unidentified?: boolean;
}

export interface ProfileData {
  state: string;
  hasBoaRelationship: boolean;
  excludeAuFrom524: boolean;
  cards: UserCard[];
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
}

export interface IssuerRuleSummary {
  issuer: IssuerId;
  label: string;
  status: RuleStatus;
  headline: string;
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
