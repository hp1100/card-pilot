import {
  CARD_CATALOG,
  getCatalogCardDowngrade,
  getCatalogCardName,
  getIssuerLabel,
} from '../data/cardCatalog';
import { getBureauAdvice, isChaseMostlyExOnly } from '../data/stateBureauData';
import type {
  AnnualFeeItem,
  Bureau,
  CatalogCard,
  HardPullRecord,
  IssuerId,
  IssuerRuleMetric,
  IssuerRuleSummary,
  Language,
  ProfileData,
  RuleStatus,
  TargetCardCheckResult,
  UserCard,
} from '../types';

export function parseLocalDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

export function addYearsYmd(ymd: string, years: number): string {
  const d = parseLocalDate(ymd);
  return formatYmd(new Date(d.getFullYear() + years, d.getMonth(), d.getDate()));
}

export function diffDays(from: Date, to: Date): number {
  const msPerDay = 24 * 60 * 60 * 1000;
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / msPerDay);
}

function isWithinPastDays(openedYmd: string, today: Date, maxDays: number): boolean {
  const d = diffDays(parseLocalDate(openedYmd), today);
  return d >= 0 && d <= maxDays;
}

export interface BureauHpSnapshot {
  mode: 'none' | 'total' | 'per_bureau';
  hasAnyHpInput: boolean;
  total6m: number;
  totalDated7d: number;
  hp6m: Record<Bureau, number>;
  dated6m: Record<Bureau, number>;
  dated12m: Record<Bureau, number>;
  dated7d: Record<Bureau, number>;
  isManual: Record<Bureau, boolean>;
  activeHardPulls: HardPullRecord[];
}

export function computeBureauHpSnapshot(profile: ProfileData, today = new Date()): BureauHpSnapshot {
  const allDated = profile.hardPulls ?? [];
  const activeHardPulls = allDated
    .filter((hp) => diffDays(parseLocalDate(hp.date), today) >= 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  const dated6m: Record<Bureau, number> = { EX: 0, EQ: 0, TU: 0 };
  const dated12m: Record<Bureau, number> = { EX: 0, EQ: 0, TU: 0 };
  const dated7d: Record<Bureau, number> = { EX: 0, EQ: 0, TU: 0 };

  for (const hp of activeHardPulls) {
    const b = hp.bureau;
    if (b !== 'EX' && b !== 'EQ' && b !== 'TU') continue;
    if (isWithinPastDays(hp.date, today, 365)) dated12m[b]++;
    if (isWithinPastDays(hp.date, today, 183)) dated6m[b]++;
    if (isWithinPastDays(hp.date, today, 7)) dated7d[b]++;
  }

  const isManual: Record<Bureau, boolean> = { EX: false, EQ: false, TU: false };
  const hp6m: Record<Bureau, number> = { EX: dated6m.EX, EQ: dated6m.EQ, TU: dated6m.TU };

  for (const b of ['EX', 'EQ', 'TU'] as const) {
    const rawManual = profile.manualHp6m?.[b];
    if (typeof rawManual === 'number' && Number.isFinite(rawManual)) {
      isManual[b] = true;
      hp6m[b] = Math.max(0, Math.round(rawManual));
    }
  }

  const hasPerBureauManual = isManual.EX || isManual.EQ || isManual.TU;
  const hasManualTotal =
    typeof profile.manualHpTotal6m === 'number' && Number.isFinite(profile.manualHpTotal6m);
  const totalDated6m = dated6m.EX + dated6m.EQ + dated6m.TU;
  const totalDated7d = dated7d.EX + dated7d.EQ + dated7d.TU;

  let mode: 'none' | 'total' | 'per_bureau' = 'none';
  let total6m = 0;

  if (hasManualTotal && !hasPerBureauManual) {
    mode = 'total';
    total6m = Math.max(0, Math.round(profile.manualHpTotal6m!), totalDated6m);
  } else if (hasPerBureauManual || allDated.length > 0) {
    mode = 'per_bureau';
    total6m = hp6m.EX + hp6m.EQ + hp6m.TU;
  }

  const hasAnyHpInput = mode !== 'none';

  return {
    mode,
    hasAnyHpInput,
    total6m,
    totalDated7d,
    hp6m,
    dated6m,
    dated12m,
    dated7d,
    isManual,
    activeHardPulls,
  };
}

/**
 * Deduplicates Citi Hard Pull / unapproved application records against already-approved Citi cards
 * (1-to-1 greedy matching within ±5 days) so importing a credit report with both an approved Citi card
 * AND its corresponding Hard Pull never double-counts toward 1/8 · 2/65 · 1/95.
 */
function collectCitiApplicationDates(
  citiPersonalCards: UserCard[],
  citiBizCards: UserCard[],
  activeHardPulls: HardPullRecord[]
): { personalDates: string[]; bizDates: string[]; unapprovedCount65d: number; today?: Date } {
  const allCitiCards = [...citiPersonalCards, ...citiBizCards];
  const claimedCardIds = new Set<string>();
  const extraPersonalDates: string[] = [];
  const extraBizDates: string[] = [];

  for (const hp of activeHardPulls) {
    if (hp.issuer !== 'Citi') continue;
    const matchedCard = allCitiCards.find(
      (c) =>
        !claimedCardIds.has(c.id) &&
        (hp.fromReport || !hp.kind || c.kind === hp.kind) &&
        Math.abs(diffDays(parseLocalDate(c.openedDate), parseLocalDate(hp.date))) <= 5
    );
    if (matchedCard) {
      claimedCardIds.add(matchedCard.id);
      continue;
    }
    if (hp.kind === 'business') {
      extraBizDates.push(hp.date);
    } else {
      extraPersonalDates.push(hp.date);
    }
  }

  return {
    personalDates: [...citiPersonalCards.map((c) => c.openedDate), ...extraPersonalDates].sort(
      (a, b) => b.localeCompare(a)
    ),
    bizDates: [...citiBizCards.map((c) => c.openedDate), ...extraBizDates].sort((a, b) =>
      b.localeCompare(a)
    ),
    unapprovedCount65d: extraPersonalDates.length,
  };
}

export function mergeImportedHardPulls(
  existing: HardPullRecord[] | undefined,
  incoming: HardPullRecord[]
): HardPullRecord[] {
  const base = [...(existing ?? [])];
  const makeKey = (hp: HardPullRecord) => {
    const party = (hp.issuer ?? hp.label ?? 'unknown').toLowerCase().replace(/[^a-z0-9]+/g, '');
    return `${hp.bureau}|${hp.date}|${party}`;
  };
  const seen = new Set(base.map(makeKey));
  for (const inc of incoming) {
    const k = makeKey(inc);
    if (!seen.has(k)) {
      seen.add(k);
      base.push(inc);
    }
  }
  return base.sort((a, b) => b.date.localeCompare(a.date));
}

export type ShutdownPolicyKind = 'chase_7y' | 'boa_99y' | 'indefinite';

export function getIssuerShutdownPolicy(issuer: IssuerId): ShutdownPolicyKind {
  if (issuer === 'Chase') return 'chase_7y';
  if (issuer === 'BoA') return 'boa_99y';
  return 'indefinite';
}

export interface EffectiveIssuerShutdown {
  issuer: IssuerId;
  policy: ShutdownPolicyKind;
  source: 'manual' | 'auto';
  shutdownDate?: string;
  /** Populated ONLY for Chase (~7-year observation rule); BoA (99y) & Amex/Citi/C1/USB have no fixed release timer */
  sevenYearDate?: string;
  phase: 'active_ban' | 'chase_past_7y';
  grantorClosedCount: number;
}

export interface SingleGrantorClosedHint {
  issuer: IssuerId;
  closedDate?: string;
  /** 'grantor' = exactly 1 explicit bank-closed remark; 'mass' = ≥2 cards closed within the same ~31-day window with 0 open left */
  reason?: 'grantor' | 'mass';
  count?: number;
}

export const SHUTDOWN_TRACKED_ISSUERS: IssuerId[] = [
  'Chase',
  'Amex',
  'Citi',
  'BoA',
  'CapitalOne',
  'USBank',
  'Barclays',
  'WellsFargo',
  'Bilt',
  'Discover',
];

export function resolveIssuerShutdowns(
  profile: ProfileData,
  today = new Date()
): {
  active: Partial<Record<IssuerId, EffectiveIssuerShutdown>>;
  singleHints: Partial<Record<IssuerId, SingleGrantorClosedHint>>;
} {
  const active: Partial<Record<IssuerId, EffectiveIssuerShutdown>> = {};
  const singleHints: Partial<Record<IssuerId, SingleGrantorClosedHint>> = {};

  for (const iss of SHUTDOWN_TRACKED_ISSUERS) {
    const policy = getIssuerShutdownPolicy(iss);
    const issPrimary = profile.cards.filter(
      (c) => c.issuer === iss && c.kind !== 'au' && isCardOpenedBy(c, today)
    );
    const grantorClosed = issPrimary.filter(
      (c) => !isCardOpenAt(c, today) && Boolean(c.closedByGrantor)
    );
    // Ignore "open" cards that are almost certainly manual-entry duplicates of a bank-closed report tradeline
    // (same issuer, opened within ±45 days) — after a real shutdown no card at that issuer can remain open.
    const openCount = issPrimary.filter(
      (c) =>
        isCardOpenAt(c, today) &&
        !grantorClosed.some(
          (g) =>
            g.kind === c.kind &&
            Math.abs(diffDays(parseLocalDate(g.openedDate), parseLocalDate(c.openedDate))) <= 45
        )
    ).length;
    const validClosedDates = grantorClosed
      .map((c) => c.closedDate)
      .filter((dt): dt is string => Boolean(dt) && diffDays(parseLocalDate(dt!), today) >= 0)
      .sort();
    const latestGrantorDate =
      validClosedDates.length > 0 ? validClosedDates[validClosedDates.length - 1] : undefined;

    const override = profile.shutdowns?.[iss];
    if (override && override.active === false) {
      // User explicitly dismissed auto-detected shutdown (e.g. inactivity closures)
      continue;
    }

    if (override && override.active === true) {
      const rawDate = override.date || latestGrantorDate;
      if (rawDate && diffDays(parseLocalDate(rawDate), today) < 0) {
        // Time-traveled before shutdown occurred
        continue;
      }
      const sevenYearDate =
        policy === 'chase_7y' && rawDate ? addYearsYmd(rawDate, 7) : undefined;
      const phase: 'active_ban' | 'chase_past_7y' =
        sevenYearDate && diffDays(parseLocalDate(sevenYearDate), today) >= 0
          ? 'chase_past_7y'
          : 'active_ban';
      active[iss] = {
        issuer: iss,
        policy,
        source: 'manual',
        ...(rawDate ? { shutdownDate: rawDate } : {}),
        ...(sevenYearDate ? { sevenYearDate } : {}),
        phase,
        grantorClosedCount: grantorClosed.length,
      };
      continue;
    }

    // Automatic credit-report shutdown detection:
    // Requires 0 active open primary cards at this issuer AND >= 2 grantor-closed cards
    // (avoids false positives when a single sock-drawered card was closed for inactivity).
    if (openCount === 0 && grantorClosed.length >= 2) {
      const sevenYearDate =
        policy === 'chase_7y' && latestGrantorDate
          ? addYearsYmd(latestGrantorDate, 7)
          : undefined;
      const phase: 'active_ban' | 'chase_past_7y' =
        sevenYearDate && diffDays(parseLocalDate(sevenYearDate), today) >= 0
          ? 'chase_past_7y'
          : 'active_ban';
      active[iss] = {
        issuer: iss,
        policy,
        source: 'auto',
        ...(latestGrantorDate ? { shutdownDate: latestGrantorDate } : {}),
        ...(sevenYearDate ? { sevenYearDate } : {}),
        phase,
        grantorClosedCount: grantorClosed.length,
      };
    } else if (openCount === 0) {
      // Mass-closure heuristic: report shows only "Closed" without a grantor remark, but ≥2 cards at this
      // issuer were all closed within the same ~31-day window → soft hint with one-click "Mark Shutdown".
      const closedWithDate = issPrimary
        .filter((c) => !isCardOpenAt(c, today) && c.closedDate && diffDays(parseLocalDate(c.closedDate), today) >= 0)
        .map((c) => c.closedDate!)
        .sort();
      let bestCount = 0;
      let bestDate: string | undefined;
      for (let a = 0; a < closedWithDate.length; a++) {
        let b = a;
        while (
          b + 1 < closedWithDate.length &&
          diffDays(parseLocalDate(closedWithDate[a]), parseLocalDate(closedWithDate[b + 1])) <= 31
        ) {
          b++;
        }
        const cnt = b - a + 1;
        if (cnt >= bestCount) {
          bestCount = cnt;
          bestDate = closedWithDate[b];
        }
      }
      if (bestCount < 2) {
        // Wallets entered before auto-detection existed (or closed without a date): ≥2 closed, 0 open, no closed dates
        const undatedClosed = issPrimary.filter((c) => !isCardOpenAt(c, today) && !c.closedDate).length;
        if (undatedClosed >= 2 && closedWithDate.length === 0) {
          bestCount = undatedClosed;
          bestDate = undefined;
        }
      }
      if (bestCount >= 2) {
        singleHints[iss] = {
          issuer: iss,
          reason: 'mass',
          count: bestCount,
          ...(bestDate ? { closedDate: bestDate } : {}),
        };
      } else if (grantorClosed.length === 1) {
        singleHints[iss] = {
          issuer: iss,
          reason: 'grantor',
          count: 1,
          ...(latestGrantorDate ? { closedDate: latestGrantorDate } : {}),
        };
      }
    }
  }

  return { active, singleHints };
}

export function getIssuerShutdownMetaCopy(
  sd: EffectiveIssuerShutdown,
  lang: Language = 'zh',
  count524 = 0
): {
  tileHeadline: string;
  tileSubline: string;
  drawerHint: string;
  stripSuffix: string;
} {
  const en = lang === 'en';
  switch (sd.issuer) {
    case 'Chase':
      return {
        tileHeadline: en ? '~7y Cooldown' : '7年观察期',
        tileSubline: sd.sevenYearDate
          ? en
            ? `Mark ${sd.sevenYearDate} · ${count524}/24`
            : `观察线 ${sd.sevenYearDate} · ${count524}/24`
          : en
          ? `Set date · ${count524}/24`
          : `填被杀日算日期 · ${count524}/24`,
        drawerHint: sd.sevenYearDate
          ? en
            ? `→ ~7y mark ${sd.sevenYearDate}`
            : `→ 约7年观察线 ${sd.sevenYearDate}`
          : en
          ? '(optional date to estimate ~7y mark)'
          : '（填被杀日可推算 ~7 年观察线）',
        stripSuffix: sd.sevenYearDate
          ? en
            ? ` · ~7y mark ${sd.sevenYearDate}`
            : ` · 7年观察线 ${sd.sevenYearDate}`
          : en
          ? ' · ~7y cooldown'
          : ' · 约7年观察期',
      };
    case 'BoA':
      return {
        tileHeadline: en ? '99-Yr Blacklist' : '99年黑名单',
        tileSubline: en ? 'De facto permanent ban' : '实质终身限制 · 极难重开',
        drawerHint: en
          ? '→ 99-yr blacklist (de facto permanent)'
          : '→ 99年黑名单（实质终身封禁）',
        stripSuffix: sd.shutdownDate
          ? en
            ? ` · ${sd.shutdownDate} · 99y ban`
            : ` · 关户 ${sd.shutdownDate} · 99年黑名单`
          : en
          ? ' · 99-yr permanent ban'
          : ' · 99年终身黑名单',
      };
    case 'Amex':
      return {
        tileHeadline: en ? 'No Fixed Term' : '期限不定',
        tileSubline: en ? 'Public blocked · Rare NLL DPs' : '公网常秒拒 · 仅 NLL 偶有 DP',
        drawerHint: en
          ? '→ No fixed term (public blocked · rare NLL DPs)'
          : '→ 无固定年限（公网常拒 · 仅 NLL 偶有 DP）',
        stripSuffix: sd.shutdownDate
          ? en
            ? ` · ${sd.shutdownDate} · No fixed term`
            : ` · 关户 ${sd.shutdownDate} · 期限不定`
          : en
          ? ' · No fixed expiration'
          : ' · 期限不定',
      };
    case 'Citi':
      return {
        tileHeadline: en ? 'Permanent Ban' : '永久黑名单',
        tileSubline: en ? 'No set timer · Save your HP' : '无固定解封期 · 盲申白送 HP',
        drawerHint: en
          ? '→ De facto permanent internal ban'
          : '→ 默认永久黑名单（无固定解封年限）',
        stripSuffix: sd.shutdownDate
          ? en
            ? ` · ${sd.shutdownDate} · Permanent ban`
            : ` · 关户 ${sd.shutdownDate} · 默认永久黑名单`
          : en
          ? ' · De facto permanent'
          : ' · 默认永久黑名单',
      };
    case 'CapitalOne':
    case 'Discover':
      return {
        tileHeadline: en ? 'No Fixed Term' : '期限不定',
        tileSubline: en ? 'Test via Pre-approval only' : '仅用官网 Pre-approval 试探',
        drawerHint: en
          ? '→ No fixed term (test via soft-pull Pre-approval)'
          : '→ 无固定年限（仅用官网 Pre-approval 零成本试探）',
        stripSuffix: sd.shutdownDate
          ? en
            ? ` · ${sd.shutdownDate} · Test Pre-approval`
            : ` · 关户 ${sd.shutdownDate} · 期限不定`
          : en
          ? ' · No fixed expiration'
          : ' · 期限不定',
      };
    case 'USBank':
      return {
        tileHeadline: en ? 'Long-Term Ban' : '长期黑名单',
        tileSubline: en ? 'Strict compliance blacklist' : '反洗钱与合规风控极严',
        drawerHint: en
          ? '→ Long-term / permanent compliance ban'
          : '→ 长期/永久内部黑名单（无固定年限）',
        stripSuffix: sd.shutdownDate
          ? en
            ? ` · ${sd.shutdownDate} · Long-term ban`
            : ` · 关户 ${sd.shutdownDate} · 长期/永久黑名单`
          : en
          ? ' · Long-term / permanent ban'
          : ' · 长期/永久黑名单',
      };
    default:
      return {
        tileHeadline: en ? 'Long-Term Ban' : '长期黑名单',
        tileSubline: en ? 'No fixed release timeline' : '内部无固定解封年限',
        drawerHint: en
          ? '→ Long-term / indefinite internal ban'
          : '→ 长期内部黑名单（无固定解封年限）',
        stripSuffix: sd.shutdownDate
          ? en
            ? ` · ${sd.shutdownDate} · Indefinite`
            : ` · 关户 ${sd.shutdownDate} · 期限不定`
          : en
          ? ' · Indefinite ban'
          : ' · 期限不定',
      };
  }
}

export function buildIssuerShutdownMessage(
  sd: EffectiveIssuerShutdown,
  lang: Language = 'zh',
  conciseBodyOnly = false
): string {
  const en = lang === 'en';
  const issuerName = getIssuerLabel(sd.issuer, lang);

  if (sd.phase === 'chase_past_7y' && sd.shutdownDate && sd.sevenYearDate) {
    return conciseBodyOnly
      ? en
        ? 'Past ~7-year mark: Credit-card reincarnation DPs exist (transfer UR out promptly), though AML/SAR internal bans can persist — still avoid Chase Checking'
        : '已满 7 年观察期：泥潭有信用卡“重生”下卡 DP（建议拿完奖励尽早转走 UR），但涉 AML/SAR 内部档案仍可能留存，仍切忌碰 Chase Checking'
      : en
      ? `Past ~7-year mark (${sd.sevenYearDate}) since ${sd.shutdownDate} Chase shutdown: Credit-card reincarnation DPs exist, though AML/SAR internal bans can persist (still avoid opening Chase Checking)`
      : `距 ${sd.shutdownDate} Chase 关户已满 7 年观察线（${sd.sevenYearDate}）：泥潭有信用卡“重生”下卡 DP（建议拿完奖励尽早转走 UR），但涉 AML/SAR 内部档案仍可能留存，仍切忌开 Chase Checking`;
  }

  const bodyByIssuer = (): string => {
    switch (sd.issuer) {
      case 'Chase':
        return en
          ? 'Chase typically enforces a ~7-year cooldown — earlier apps face near-certain denial or retroactive re-closure; avoid opening Chase Checking'
          : 'Chase 常见约 7 年观察期：期满前网申极易因 Prior relationship 秒拒或下卡数月内二次被杀；切忌再开 Chase Checking 试水';
      case 'BoA':
        return en
          ? 'BoA shutdowns carry a notorious "99-year" (de facto permanent) blacklist — apps 10+ yrs later are still routinely denied by Account Closure Team (note: simple fraud locks can be cleared in-branch)'
          : 'BoA 杀全家俗称“99 年黑名单”（实质终身封禁，泥潭十余年后重申仍普遍被 Account Closure Team 秒拒；注：若仅属网银风控锁号可带 ID 去 Branch 解锁）';
      case 'Amex':
        return en
          ? 'Amex blacklists have no fixed expiration: unpaid balances are lifetime; risk shutdowns auto-deny on public links, with only mild cases occasionally bypassing later via co-brand/Biz NLL links'
          : 'Amex 黑名单无固定年限：欠款未清属终身；风控被杀公网链接长期秒拒或弹窗，泥潭仅部分轻度案例在半年至数年后靠联名/商卡 NLL 链接破局（重度风控连 NLL 亦锁）';
      case 'Citi':
        return en
          ? 'Citi shutdowns (4506-C, GC abuse, AML) default to a permanent internal ban with no set release timer (only rare 5–7y+ outlier DPs) — blind apps almost always waste a Hard Pull'
          : 'Citi 杀全家（如 4506-C / 高危刷 GC / AML）默认记入永久内部黑名单，无固定解封年限（仅极个别 5–7 年+ 漏网 DP），盲目重申极易白送 HP';
      case 'CapitalOne':
        return en
          ? 'C1 blacklists have no fixed term and 0 Recon override (charge-offs are lifetime; some non-loss closures clear after 5y+): never blind-apply and burn 3 HPs — test solely via soft-pull Pre-approval'
          : 'C1 黑名单无固定年限且 0 人工权限（坏账近乎终身，无损关户部分 5 年+ 松动）：切勿盲冲白送三局 HP，唯一试探方式是跑官网 Soft Pull Pre-approval';
      case 'Discover':
        return en
          ? 'Discover shutdowns have no fixed release timeline (note potential cross-referencing post-Capital One merger); test only via soft-pull Pre-approval'
          : 'Discover 关户无固定解封年限（留意并入 Capital One 后黑名单互通风险），日后仅建议用官网 Soft Pull Pre-approval 零成本试探';
      case 'USBank':
        return en
          ? 'U.S. Bank maintains a strict, indefinite internal compliance blacklist (MS/AML/Biz closures rarely clear) — reapplying usually wastes a Hard Pull'
          : 'U.S. Bank 反洗钱与合规黑名单极顽固（无固定解封年限，因 MS / CC Funding / Biz 关户后极难重开），盲申大概率白送 HP';
      case 'Barclays':
        return en
          ? 'Barclays "history of account usage" shutdowns carry an indefinite internal blacklist with minimal Recon recourse'
          : 'Barclays 因账户使用记录（History of account usage）杀全家后属长期内部黑名单，无固定解封年限且客服极少翻盘';
      case 'WellsFargo':
        return en
          ? 'Wells Fargo pairs internal risk scoring with EWS history — shutdowns have no fixed release timer (often 5–10y+ or permanent) and zero Recon override'
          : 'Wells Fargo 内部风控与 EWS 联动紧密，杀全家后无固定解封年限（常达 5–10 年+ 或永久），且无人工 Recon 翻盘权限';
      case 'Bilt':
        return en
          ? 'Bilt / Cardless enforces strict one-strike FinTech blacklisting — closures are effectively permanent with no manual Recon override'
          : 'Bilt / Cardless 属 FinTech 一刀切风控，关户后基本为永久黑名单，客服无人工重开权限';
      default:
        return en
          ? 'Internal issuer blacklist with no fixed release timeline — high auto-denial risk on new applications'
          : '处于银行长期内部黑名单（无固定解封年限），重申极易秒拒';
    }
  };

  if (conciseBodyOnly) {
    return bodyByIssuer();
  }

  const dateTagEn =
    sd.policy === 'chase_7y'
      ? sd.shutdownDate && sd.sevenYearDate
        ? ` (closed ${sd.shutdownDate} · ~7-year mark ${sd.sevenYearDate})`
        : ' (set shutdown date in "Shutdown" above to estimate ~7-year mark)'
      : sd.shutdownDate
      ? ` (closed ${sd.shutdownDate})`
      : '';
  const dateTagZh =
    sd.policy === 'chase_7y'
      ? sd.shutdownDate && sd.sevenYearDate
        ? `（关户 ${sd.shutdownDate} · 7 年观察线 ${sd.sevenYearDate}）`
        : '（可在右上角「杀全家」补充被杀日期推算 ~7 年观察线）'
      : sd.shutdownDate
      ? `（关户 ${sd.shutdownDate}）`
      : '';
  const originEn =
    sd.source === 'auto'
      ? `Credit report shows ${sd.grantorClosedCount} grantor-closed ${issuerName} cards`
      : `Marked ${issuerName} shutdown / blacklist`;
  const originZh =
    sd.source === 'auto'
      ? `信报识别到 ${sd.grantorClosedCount} 张 ${issuerName} 银行主动关户`
      : `已标记 ${issuerName} 杀全家`;

  return `${en ? originEn : originZh}${en ? dateTagEn : dateTagZh}${en ? ': ' : '：'}${bodyByIssuer()}`;
}

interface PhraseEntry {
  phrase: string;
  card: CatalogCard;
}

const CATALOG_PHRASES: PhraseEntry[] = (() => {
  const entries: PhraseEntry[] = [];
  for (const card of CARD_CATALOG) {
    const baseName = card.name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
    const enFull = card.nameEn?.trim().toLowerCase();
    const enBase = card.nameEn?.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
    const candidates = new Set<string>([
      card.name.toLowerCase(),
      baseName,
      ...(enFull ? [enFull] : []),
      ...(enBase ? [enBase] : []),
      ...card.aliases.map((a) => a.toLowerCase().trim()),
    ]);
    for (const p of candidates) {
      if (p.length >= 2) {
        entries.push({ phrase: p, card });
      }
    }
  }
  return entries.sort((a, b) => b.phrase.length - a.phrase.length);
})();

export function findCatalogCardByText(rawText: string): CatalogCard | undefined {
  const lower = rawText.trim().toLowerCase().replace(/[™®©]/g, '');
  if (!lower) return undefined;

  const hasBizKeyword = /\bbiz\b|business|商业|商卡|商白|商金|商绿|达美商/.test(lower);
  const explicitBrandIssuer = detectExplicitBrandIssuer(lower);

  const issuerCompatible = (card: CatalogCard) =>
    !explicitBrandIssuer || card.issuer === explicitBrandIssuer;

  const exactMatches = CATALOG_PHRASES.filter(
    (e) => e.phrase === lower && issuerCompatible(e.card)
  );
  if (exactMatches.length > 0) {
    if (hasBizKeyword) {
      const biz = exactMatches.find((e) => e.card.kind === 'business');
      if (biz) return biz.card;
    }
    return exactMatches[0].card;
  }

  const matchesPhrase = (phrase: string) => {
    if (/^[a-z0-9+ ]+$/.test(phrase) && phrase.length <= 4) {
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
    }
    return lower.includes(phrase);
  };

  if (hasBizKeyword) {
    const bizHit = CATALOG_PHRASES.find(
      (e) => issuerCompatible(e.card) && e.card.kind === 'business' && matchesPhrase(e.phrase)
    );
    if (bizHit) return bizHit.card;
  } else {
    const personalHit = CATALOG_PHRASES.find(
      (e) => issuerCompatible(e.card) && e.card.kind === 'personal' && matchesPhrase(e.phrase)
    );
    if (personalHit) return personalHit.card;
  }

  const anyCompatibleHit = CATALOG_PHRASES.find(
    (e) => issuerCompatible(e.card) && matchesPhrase(e.phrase)
  );
  return anyCompatibleHit?.card;
}

export function matchCatalogForUserCard(card: UserCard): CatalogCard | undefined {
  if (card.catalogId) {
    const byId = CARD_CATALOG.find((c) => c.id === card.catalogId);
    if (byId) return byId;
  }
  if (card.unidentified) return undefined;
  return findCatalogCardByText(card.name);
}

const NICKNAME_EN_REPLACEMENTS: [RegExp, string][] = [
  [/红飞/g, 'Aviator Red'],
  [/栗子卡?/g, 'Ritz-Carlton'],
  [/大聪明/g, 'Brilliant'],
  [/水钻/g, 'Aspire'],
  [/商白/g, 'Biz Platinum'],
  [/商金/g, 'Biz Gold'],
  [/商绿/g, 'Biz Green'],
  [/大摩白/g, 'MS Platinum'],
  [/嘉信白/g, 'Schwab Platinum'],
  [/普白/g, 'Platinum'],
  [/蓝宝石/g, 'Sapphire'],
];

function sanitizeCustomCardFragmentEn(fragment: string): string {
  let out = fragment;
  for (const [re, rep] of NICKNAME_EN_REPLACEMENTS) {
    out = out.replace(re, rep);
  }
  // Remove parentheticals that still contain Chinese characters
  out = out.replace(/\s*\([^)]*[\u4e00-\u9fff][^)]*\)/g, '');
  out = out.replace(/[\u4e00-\u9fff]+/g, '').replace(/\s{2,}/g, ' ').trim();
  return out || fragment;
}

export function getUserCardDisplayName(card: UserCard, lang: Language = 'zh'): string {
  if (card.unidentified && !card.catalogId) {
    if (card.issuer === 'Other' && card.name && !/[\u4e00-\u9fff]/.test(card.name)) {
      return lang === 'en' ? `${card.name} (Credit Report)` : `${card.name} (信报导入)`;
    }
    if (card.issuer === 'Amex' && card.amexSlot === 'charge') {
      return lang === 'en' ? 'Amex Charge Card (Credit Report)' : 'Amex 签账卡 (信报导入)';
    }
    const issuerLabel = getIssuerLabel(card.issuer, lang);
    return lang === 'en'
      ? `${issuerLabel} Credit Card (Credit Report)`
      : `${issuerLabel} 信用卡 (信报导入)`;
  }

  if (lang === 'zh') return card.name;

  const cat = matchCatalogForUserCard(card);
  const arrowParts = card.name.split(/\s*(?:->|→)\s*/).filter(Boolean);
  if (arrowParts.length >= 2) {
    const leftCat = findCatalogCardByText(arrowParts[0]);
    const leftEn = leftCat
      ? getCatalogCardName(leftCat, 'en')
      : sanitizeCustomCardFragmentEn(arrowParts[0]);
    const rightEn = cat
      ? getCatalogCardName(cat, 'en')
      : sanitizeCustomCardFragmentEn(arrowParts[arrowParts.length - 1]);
    return `${leftEn} → ${rightEn}`;
  }

  if (/\bnyu\b/i.test(card.name) && /校友|马甲/.test(card.name)) {
    const base = card.name.replace(/\s*\([^)]*\)/g, '').trim();
    return `${base} (Alumni Affiliate 123)`;
  }

  if (cat) {
    if (
      card.name === cat.name ||
      card.name === cat.nameEn ||
      /[\u4e00-\u9fff]/.test(card.name)
    ) {
      return getCatalogCardName(cat, 'en');
    }
    return card.name;
  }

  return /[\u4e00-\u9fff]/.test(card.name) ? sanitizeCustomCardFragmentEn(card.name) : card.name;
}

export function getUserCardDowngrade(card: UserCard, lang: Language = 'zh'): string {
  const cat = matchCatalogForUserCard(card);
  if (cat) return getCatalogCardDowngrade(cat, lang);

  if (lang === 'en') {
    if (!card.downgradeTo || /查看同系列无年费|[\u4e00-\u9fff]/.test(card.downgradeTo)) {
      return 'Check $0 AF product-change options in the same card family';
    }
    return card.downgradeTo;
  }
  return card.downgradeTo;
}

/**
 * Returns [exDrop, safeDrop] for a 5/24 card:
 * - exDrop: 1st day of the 24th calendar month (YYYY+2, MM, 01) — valid in EX-only states
 * - safeDrop: 1st day of the 25th calendar month (YYYY+2, MM+1, 01) — safe across EQ/TU
 */
export function get524DropDates(openedDate: string): { exDrop: Date; safeDrop: Date } {
  const d = parseLocalDate(openedDate);
  const exDrop = new Date(d.getFullYear() + 2, d.getMonth(), 1);
  const safeDrop = new Date(d.getFullYear() + 2, d.getMonth() + 1, 1);
  return { exDrop, safeDrop };
}

/** True if the card was opened on or before `evalDate`. */
export function isCardOpenedBy(card: UserCard, evalDate: Date): boolean {
  return diffDays(parseLocalDate(card.openedDate), evalDate) >= 0;
}

/**
 * True if the card is open (active) as of `evalDate`:
 * - Opened on or before `evalDate`
 * - Not closed on or before `evalDate`
 */
export function isCardOpenAt(card: UserCard, evalDate: Date): boolean {
  if (!isCardOpenedBy(card, evalDate)) return false;
  if (!card.closed) return true;
  if (card.closedDate) {
    return diffDays(parseLocalDate(card.closedDate), evalDate) < 0;
  }
  return false;
}

export function isCardIn524(
  card: UserCard,
  today: Date,
  excludeAu: boolean,
  useExRule: boolean
): boolean {
  if (!card.reportsToPersonal) return false;
  if (card.kind === 'au' && excludeAu) return false;
  if (!isCardOpenedBy(card, today)) return false;
  const { exDrop, safeDrop } = get524DropDates(card.openedDate);
  const dropDate = useExRule ? exDrop : safeDrop;
  return today < dropDate;
}

export function isAmexChargeCard(card: UserCard): boolean {
  if (card.amexSlot) return card.amexSlot === 'charge';
  const cat = matchCatalogForUserCard(card);
  if (cat?.amexSlot) return cat.amexSlot === 'charge';
  return /platinum|gold|green|plum|白金|嘉信白|大摩白|金卡|绿卡|商白|商金|商绿/i.test(card.name);
}

export function evaluateAllRules(
  profile: ProfileData,
  today = new Date(),
  lang: Language = 'zh'
): {
  count524: number;
  auIn524: number;
  exUnlockDate: string | null;
  safeUnlockDate: string | null;
  futureCardsCount: number;
  latestFutureOpenDate: string | null;
  rules: IssuerRuleSummary[];
  shutdowns: Partial<Record<IssuerId, EffectiveIssuerShutdown>>;
  singleGrantorHints: Partial<Record<IssuerId, SingleGrantorClosedHint>>;
} {
  const en = lang === 'en';
  const useEx = isChaseMostlyExOnly(profile.state);
  const allSortedNewest = [...profile.cards].sort((a, b) =>
    b.openedDate.localeCompare(a.openedDate)
  );
  const futureCards = allSortedNewest.filter((c) => !isCardOpenedBy(c, today));
  const sortedNewest = allSortedNewest
    .filter((c) => isCardOpenedBy(c, today))
    .map((c) => ({ ...c, closed: !isCardOpenAt(c, today) }));

  // 1. Chase: 5/24 (EX vs Safe 25th month + 24th month gray-zone detector), 2/30, Multi-Ink, 4/12 MDD risk
  const eligible524Ex = sortedNewest.filter((c) =>
    isCardIn524(c, today, profile.excludeAuFrom524, true)
  );
  const eligible524Safe = sortedNewest.filter((c) =>
    isCardIn524(c, today, profile.excludeAuFrom524, false)
  );
  const eligible524Cards = useEx ? eligible524Ex : eligible524Safe;

  const auIn524 = sortedNewest.filter(
    (c) => c.kind === 'au' && isCardIn524(c, today, false, useEx)
  ).length;
  const count524 = eligible524Cards.length;

  const in24thMonthGrayZone =
    useEx && eligible524Ex.length < 5 && eligible524Safe.length >= 5;

  let exUnlockDate: string | null = null;
  let safeUnlockDate: string | null = null;
  if (count524 >= 5) {
    const criticalCard = eligible524Cards[4];
    const drops = get524DropDates(criticalCard.openedDate);
    exUnlockDate = formatYmd(drops.exDrop);
    safeUnlockDate = formatYmd(drops.safeDrop);
  }

  const chaseLast30 = sortedNewest.filter(
    (c) => c.issuer === 'Chase' && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 30)
  );
  const chaseBizLast90 = sortedNewest.filter(
    (c) => c.issuer === 'Chase' && c.kind === 'business' && isWithinPastDays(c.openedDate, today, 90)
  );
  const openChaseBiz = sortedNewest.filter(
    (c) => !c.closed && c.issuer === 'Chase' && c.kind === 'business'
  );
  const openChaseAll = sortedNewest.filter((c) => !c.closed && c.issuer === 'Chase' && c.kind !== 'au');
  const allPersonal90d = sortedNewest.filter(
    (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 90)
  ).length;
  const allPersonal12m = sortedNewest.filter(
    (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 365)
  ).length;
  const totalOpenPersonal = sortedNewest.filter(
    (c) => !c.closed && c.reportsToPersonal && c.kind === 'personal'
  ).length;

  const chaseBlocked = count524 >= 5 || chaseLast30.length >= 2;
  const chaseWarn =
    !chaseBlocked &&
    (count524 === 4 ||
      in24thMonthGrayZone ||
      openChaseBiz.length >= 3 ||
      chaseBizLast90.length >= 1 ||
      allPersonal90d >= 2);

  const chaseDetails: string[] = [];
  if (count524 >= 5 && exUnlockDate && safeUnlockDate) {
    chaseDetails.push(
      useEx
        ? en
          ? `Under 5/24 on: ${exUnlockDate} (${profile.state} EX-only rule) · Safe date ${safeUnlockDate}`
          : `出 5/24：${exUnlockDate}（${profile.state} 单拉 EX 地区）· 稳妥 ${safeUnlockDate}`
        : en
        ? `Under 5/24 on: Wait until ${safeUnlockDate} (${profile.state} often pulls EQ/TU; early EX drop ${exUnlockDate} is risky)`
        : `出 5/24：建议稳等 ${safeUnlockDate}（${profile.state} 常拉 EQ/TU，EX 尝鲜 ${exUnlockDate} 易翻车）`
    );
  } else if (in24thMonthGrayZone) {
    const grayCard = eligible524Safe[4];
    const safeDt = formatYmd(get524DropDates(grayCard.openedDate).safeDrop);
    chaseDetails.push(
      en
        ? `24th-month gray zone: Down to ${count524}/24 on EX in ${profile.state} (good for personal cards); wait until ${safeDt} for business cards or 100% dual-pull safety`
        : `第 24 个月临界期：按 ${profile.state} 单拉 EX 已降为 ${count524}/24 可冲个人卡；若申商业卡或求 100% 避开双拉翻车，稳妥日为 ${safeDt}`
    );
  } else if (count524 === 4) {
    chaseDetails.push(
      allPersonal12m >= 4
        ? en
          ? `4/24 slot (${allPersonal12m} new cards in 12m — high velocity makes MDD Recon tough; prioritize non-reporting business cards first)`
          : `4/24 临界位（近一年已开 ${allPersonal12m} 卡，高频新户 MDD Recon 难度极高，建议先申不占卡槽的商卡）`
        : en
        ? '4/24 sweet spot: Apply for Chase business cards first (stays 4/24) before taking a 5th personal card'
        : '4/24 黄金位：先申 Chase 商业卡不加 5/24，或最后冲个人卡'
    );
  }
  if (openChaseBiz.length >= 3) {
    chaseDetails.push(
      en
        ? `${openChaseBiz.length} open Chase business cards: Multi-Ink underwriting is strict — close older Inks and lower total CL before applying`
        : `在用 Chase 商卡达 ${openChaseBiz.length} 张：近期 Multi-Ink 风控极严，再申前建议先关旧卡并主动降总额度`
    );
  } else if (chaseBizLast90.length >= 1) {
    chaseDetails.push(
      en
        ? 'Chase business card approved within 90 days — space Ink applications 90+ days apart to avoid high denial rates'
        : '近 90 天内已批过 Chase 商卡，连申多张 Ink 拒率显著升高（建议隔 90 天+）'
    );
  }
  if (auIn524 > 0 && !profile.excludeAuFrom524) {
    chaseDetails.push(
      en
        ? `Includes ${auIn524} AU card(s) in 5/24 (toggle "Exclude AU via Recon" to simulate manual removal)`
        : `含 ${auIn524} 张副卡计入 5/24（勾选右上角可模拟电话 Recon 人工剔除）`
    );
  }
  if (chaseLast30.length > 0) {
    chaseDetails.push(
      en
        ? `Chase approvals in past 30d: ${chaseLast30.length}/2 (Business cards strictly 1/30)`
        : `30 天内已批 Chase ${chaseLast30.length}/2 张（商业卡严守 1/30）`
    );
  }
  if (!chaseBlocked && allPersonal90d >= 2) {
    chaseDetails.push(
      en
        ? `Shutdown velocity warning: ${allPersonal90d} new personal cards across all issuers in 90d — near Chase's informal 2/90 shutdown threshold`
        : `风控红线预警：近 90 天跨行已开 ${allPersonal90d} 张新卡，逼近 Chase 民间 2/90 防杀全家高压线，切忌短期密集冲卡`
    );
  }
  if (!chaseBlocked && openChaseAll.length >= 3) {
    chaseDetails.push(
      en
        ? `Credit exposure note: ${openChaseAll.length} open Chase cards — if total Chase CL nears ~50% of income, lower limits via Secure Message before applying`
        : `额度提示：名下已有 ${openChaseAll.length} 张在用 Chase 卡，若总授信接近年收入 50% 申新卡前建议发 SM 主动降旧卡额度`
    );
  }

  const openChasePersonalCount = Math.max(0, openChaseAll.length - openChaseBiz.length);
  const chaseMetrics: IssuerRuleMetric[] = [
    {
      label: en ? '5/24 Status' : '5/24 卡槽',
      value: `${count524}/24`,
      status: count524 >= 5 ? 'blocked' : count524 === 4 || in24thMonthGrayZone ? 'warn' : 'ok',
    },
    {
      label: en ? 'Chase 30d' : '本行 30 天',
      value: `${chaseLast30.length}/2`,
      status: chaseLast30.length >= 2 ? 'blocked' : 'ok',
    },
    {
      label: en ? 'All-Bank 90d' : '跨行 90 天',
      value: `${allPersonal90d}/2`,
      status: allPersonal90d >= 2 ? 'warn' : 'ok',
    },
    {
      label: en ? 'Open Chase' : '本行在用',
      value: en
        ? `${openChasePersonalCount}P · ${openChaseBiz.length}B`
        : `${openChasePersonalCount}个人·${openChaseBiz.length}商`,
      status: openChaseBiz.length >= 3 ? 'warn' : 'ok',
    },
  ];

  const chaseAlerts: { level: RuleStatus; text: string }[] = [];
  if (count524 >= 5 && exUnlockDate && safeUnlockDate) {
    chaseAlerts.push({
      level: 'blocked',
      text: useEx
        ? en
          ? `Under 5/24: ${exUnlockDate} (${profile.state} EX-only) · Safe date ${safeUnlockDate}`
          : `出 5/24：${exUnlockDate}（${profile.state} 单拉 EX）· 稳妥日 ${safeUnlockDate}`
        : en
        ? `Under 5/24: Safe date ${safeUnlockDate} (${profile.state} pulls EQ/TU; early EX ${exUnlockDate} is risky)`
        : `出 5/24：稳妥日 ${safeUnlockDate}（${profile.state} 常混拉 EQ/TU，EX 尝鲜 ${exUnlockDate} 易翻车）`,
    });
  } else if (in24thMonthGrayZone) {
    const grayCard = eligible524Safe[4];
    const safeDt = formatYmd(get524DropDates(grayCard.openedDate).safeDrop);
    chaseAlerts.push({
      level: 'warn',
      text: en
        ? `24th-month gray zone: Clear on EX now; wait until ${safeDt} for 100% safety on Biz apps`
        : `第 24 月临界期：EX 已出 5/24；若申商卡求 100% 稳妥建议等 ${safeDt}`,
    });
  } else if (count524 === 4) {
    chaseAlerts.push({
      level: 'warn',
      text: en
        ? '4/24 sweet spot: Prioritize non-reporting business cards before locking 5/24'
        : '4/24 黄金位：优先申不占卡槽的商业卡，或最后冲个人卡',
    });
  }
  if (openChaseBiz.length >= 3) {
    chaseAlerts.push({
      level: 'warn',
      text: en
        ? `${openChaseBiz.length} open Ink cards — close older Inks & trim total CL before applying`
        : `在用 Ink 商卡达 ${openChaseBiz.length} 张，再申前建议先关旧卡并降总额度`,
    });
  } else if (chaseBizLast90.length >= 1) {
    chaseAlerts.push({
      level: 'warn',
      text: en
        ? 'Chase Biz card opened in past 90d — recommended to space Ink apps 90+ days apart'
        : '近 90 天内已批过 Chase 商卡，短期连申拒率偏高（建议隔 90 天+）',
    });
  }
  if (!chaseBlocked && allPersonal90d >= 2) {
    chaseAlerts.push({
      level: 'warn',
      text: en
        ? `${allPersonal90d} new personal cards in 90d — near informal 2/90 shutdown threshold`
        : `近 90 天跨行新开 ${allPersonal90d} 卡，逼近民间 2/90 防杀全家高压线`,
    });
  }
  if (!chaseBlocked && openChaseAll.length >= 3) {
    chaseAlerts.push({
      level: 'ok',
      text: en
        ? `${openChaseAll.length} open Chase cards — lower limits before applying if total CL nears 50% of income`
        : `名下 ${openChaseAll.length} 张 Chase 在用，总授信若近年收入 50% 建议申前主动降额`,
    });
  }

  const chaseSummary: IssuerRuleSummary = {
    issuer: 'Chase',
    label: 'Chase',
    status: chaseBlocked ? 'blocked' : chaseWarn ? 'warn' : 'ok',
    headline: en ? `${count524}/24 mo` : `${count524}/24 月`,
    gauge: {
      caption: en ? 'New cards 24mo (5/24)' : '近 24 月新卡（5/24）',
      used: count524,
      limit: 5,
      limitWord: en ? 'cap' : '上限',
    },
    subline:
      count524 >= 5
        ? en
          ? `Unlocks ${useEx ? exUnlockDate : safeUnlockDate}`
          : `预计 ${useEx ? exUnlockDate : safeUnlockDate} 解锁`
        : chaseLast30.length >= 2
        ? en
          ? 'Blocked by 2/30 cooldown'
          : '受限于 2/30 冷却'
        : in24thMonthGrayZone
        ? en
          ? 'Clear on EX · 24th-mo window'
          : 'EX 已出 5/24 · 第24月临界期'
        : openChaseBiz.length >= 3
        ? en
          ? `Personal OK · ${openChaseBiz.length} Inks open`
          : `个人可申 · 留意 ${openChaseBiz.length} 张商卡风控`
        : en
        ? 'Under 5/24 & 2/30 clear'
        : '符合 5/24 与 2/30',
    metrics: chaseMetrics,
    alerts: chaseAlerts,
    details:
      chaseDetails.length > 0
        ? chaseDetails
        : [
            en
              ? 'Plenty of 5/24 room (Note: Chase replaced the 48-month Sapphire rule with independent CSP/CSR pop-up eligibility)'
              : '5/24 额度充裕（注：蓝宝石已取消 48 个月旧规，CSP 与 CSR 现按各自弹窗独立判定资格）',
          ],
  };

  // 2. Amex: 4~5 Credit Slot (2026 4-slot gray rollout!), Shared 10-Charge-Card pool (~5 Personal Charge gray sub-cap), 1/5 & 2/90
  const amexCards = sortedNewest.filter((c) => c.issuer === 'Amex' && c.kind !== 'au');
  const openAmexCredit = amexCards.filter((c) => !c.closed && !isAmexChargeCard(c));
  const openAmexPersonalCharge = amexCards.filter(
    (c) => !c.closed && c.kind === 'personal' && isAmexChargeCard(c)
  );
  const openAmexBizCharge = amexCards.filter(
    (c) => !c.closed && c.kind === 'business' && isAmexChargeCard(c)
  );
  const openAmexTotalCharge = openAmexPersonalCharge.length + openAmexBizCharge.length;
  const amexCreditLast5 = amexCards.filter(
    (c) => !isAmexChargeCard(c) && isWithinPastDays(c.openedDate, today, 5)
  );
  const amexCreditLast90 = amexCards.filter(
    (c) => !isAmexChargeCard(c) && isWithinPastDays(c.openedDate, today, 90)
  );

  const amexBlocked =
    openAmexCredit.length >= 5 || amexCreditLast5.length >= 1 || amexCreditLast90.length >= 2;
  const amexWarn =
    !amexBlocked &&
    (openAmexCredit.length === 4 ||
      openAmexTotalCharge >= 10 ||
      openAmexPersonalCharge.length >= 5);

  const amexDetails: string[] = [
    en
      ? `Active slots: Credit ${openAmexCredit.length}/5 (shared P+B) · Charge Pool ${openAmexTotalCharge}/10 (shared P+B: Personal ${openAmexPersonalCharge.length}/~5 · Biz ${openAmexBizCharge.length})`
      : `在用卡槽：信用卡 ${openAmexCredit.length}/5（个人+商卡共用） · Charge 总槽 ${openAmexTotalCharge}/10（个人+商卡共用，其中个人 ${openAmexPersonalCharge.length}/~5 · 商卡 ${openAmexBizCharge.length}）`,
  ];
  if (openAmexCredit.length === 4) {
    amexDetails.push(
      en
        ? '4-slot gray cap alert: Many accounts face a 4-credit-card hard cap — if denied for a 5th, call 877-399-3083 to close one & swap on the spot'
        : '4 卡槽灰度预警：2026 大量 DP 显示 Amex 将部分账户信用卡硬上限下调至 4 张（申第 5 张若拒需打 877-399-3083 关一开一）'
    );
  }
  if (openAmexTotalCharge >= 10) {
    amexDetails.push(
      en
        ? `Shared 10-Charge cap reached: Personal + Business Charge cards share a 10-card pool (currently ${openAmexTotalCharge}/10: ${openAmexPersonalCharge.length}P + ${openAmexBizCharge.length}B; close an existing Charge card first)`
        : `Charge 总槽预警：个人与商业 Charge 卡共享 10 张总上限（当前合计 ${openAmexTotalCharge}/10：个人 ${openAmexPersonalCharge.length} + 商卡 ${openAmexBizCharge.length}；除极少数 NLL 破限外需先关旧卡）`
    );
  } else if (openAmexPersonalCharge.length >= 5) {
    amexDetails.push(
      en
        ? `Personal Charge gray cap: Since Oct 2025, many accounts are capped around ~5 personal Charge cards (currently ${openAmexPersonalCharge.length}/~5, YMMV); remaining ${10 - openAmexTotalCharge} shared slots still work for Business Charge`
        : `个人签账卡灰度预警：2025.10 起大量 DP 个人绿/金/白金子上限收紧至 ~5 张（当前 ${openAmexPersonalCharge.length}/~5，YMMV），个人+商业共用总槽 ${openAmexTotalCharge}/10（剩余槽位仍可申商业 Charge）`
    );
  }
  if (amexCreditLast5.length >= 1) {
    const unlock5 = formatYmd(addDays(parseLocalDate(amexCreditLast5[0].openedDate), 6));
    amexDetails.push(
      en
        ? `1/5 credit cooldown active (max 1 credit card per 5 days) — unlocks ${unlock5}`
        : `触发 1/5 冷却（5 天内限批 1 张信用卡），${unlock5} 解锁`
    );
  }
  if (amexCreditLast90.length >= 2) {
    const unlock90 = formatYmd(addDays(parseLocalDate(amexCreditLast90[1].openedDate), 91));
    amexDetails.push(
      en
        ? `2/90 credit limit reached (Charge cards exempt) — credit cards unlock ${unlock90}`
        : `触发 2/90（绿/金/白金 Charge 卡不受此限），信用卡 ${unlock90} 解锁`
    );
  } else {
    amexDetails.push(
      en
        ? `New credit cards in 90d: ${amexCreditLast90.length}/2 (Charge cards exempt from 2/90, though same-product NLL obeys 1/90)`
        : `90 天内新信用卡 ${amexCreditLast90.length}/2（Charge 卡不占 2/90，但同款卡连刷 NLL 受 1/90 限制）`
    );
  }

  const amexMetrics: IssuerRuleMetric[] = [
    {
      label: en ? 'Credit Slots' : '信用卡槽',
      value: `${openAmexCredit.length}/5`,
      status:
        openAmexCredit.length >= 5 ? 'blocked' : openAmexCredit.length === 4 ? 'warn' : 'ok',
    },
    {
      label: en ? 'Charge Pool' : 'Charge 总槽',
      value: `${openAmexTotalCharge}/10`,
      status: openAmexTotalCharge >= 10 ? 'warn' : 'ok',
    },
    {
      label: en ? 'Personal Charge' : '个人 Charge',
      value: `${openAmexPersonalCharge.length}/~5`,
      status: openAmexPersonalCharge.length >= 5 ? 'warn' : 'ok',
    },
    {
      label: en ? 'Credit 2/90' : '信用卡 2/90',
      value: `${amexCreditLast90.length}/2`,
      status: amexCreditLast90.length >= 2 || amexCreditLast5.length >= 1 ? 'blocked' : 'ok',
    },
  ];

  const amexAlerts: { level: RuleStatus; text: string }[] = [];
  if (openAmexCredit.length >= 5) {
    amexAlerts.push({
      level: 'blocked',
      text: en
        ? '5/5 credit slots full (shared P+B; Charge cards exempt; online closures take 5–7d to sync)'
        : '信用卡满 5 槽（个人+商卡共用，Charge 不占此槽；网银关卡需 5–7 天后台释放）',
    });
  } else if (openAmexCredit.length === 4) {
    amexAlerts.push({
      level: 'warn',
      text: en
        ? '4-slot gray cap alert: If denied for a 5th credit card, call 877-399-3083 to swap an existing slot'
        : '2026 灰度 4 槽预警：申第 5 张信用卡若拒，致电 877-399-3083 人工关一开一',
    });
  }
  if (openAmexTotalCharge >= 10) {
    amexAlerts.push({
      level: 'warn',
      text: en
        ? `Shared Charge pool at ${openAmexTotalCharge}/10 (${openAmexPersonalCharge.length}P + ${openAmexBizCharge.length}B combined; rare NLL exceptions only)`
        : `Charge 共用总槽已满 ${openAmexTotalCharge}/10（个人 ${openAmexPersonalCharge.length} + 商卡 ${openAmexBizCharge.length} 共享 10 槽；仅极少数 NLL 可能破限）`,
    });
  } else if (openAmexPersonalCharge.length >= 5) {
    amexAlerts.push({
      level: 'warn',
      text: en
        ? `Personal Charge at ${openAmexPersonalCharge.length}/~5 gray cap (YMMV since Oct 2025; shared pool ${openAmexTotalCharge}/10 still open for Biz Charge)`
        : `个人绿/金/白金已达 ~5 张灰度上限（YMMV；个人+商卡共用总槽 ${openAmexTotalCharge}/10，剩余额度仍可申商业 Charge）`,
    });
  }
  if (amexCreditLast5.length >= 1) {
    const unlock5 = formatYmd(addDays(parseLocalDate(amexCreditLast5[0].openedDate), 6));
    amexAlerts.push({
      level: 'blocked',
      text: en ? `Credit 1/5 cooldown until ${unlock5}` : `信用卡 1/5 冷却至 ${unlock5}`,
    });
  }
  if (amexCreditLast90.length >= 2) {
    const unlock90 = formatYmd(addDays(parseLocalDate(amexCreditLast90[1].openedDate), 91));
    amexAlerts.push({
      level: 'blocked',
      text: en
        ? `Credit 2/90 cooldown until ${unlock90} (Charge exempt from 2/90; same-card NLL obeys 1/90)`
        : `信用卡 2/90 冷却至 ${unlock90}（Charge 卡豁免 2/90，同款 NLL 受 1/90 限制）`,
    });
  }

  const amexSummary: IssuerRuleSummary = {
    issuer: 'Amex',
    label: 'Amex',
    status: amexBlocked ? 'blocked' : amexWarn ? 'warn' : 'ok',
    headline: en ? `Slots ${openAmexCredit.length}/5` : `卡槽 ${openAmexCredit.length}/5`,
    gauge: {
      caption: en ? 'Credit card slots' : '信用卡卡槽',
      used: openAmexCredit.length,
      limit: 5,
      limitWord: en ? 'cap' : '上限',
    },
    subline:
      openAmexCredit.length >= 5
        ? openAmexTotalCharge >= 10
          ? en
            ? '5/5 Credit · 10/10 Charge full'
            : '信用卡满 5 槽 · Charge 满 10 槽'
          : en
          ? '5/5 Credit full (Charge OK)'
          : '信用卡满 5 槽（仍可申 Charge 卡）'
        : amexCreditLast5.length >= 1
        ? en
          ? 'Credit 1/5 cooldown'
          : '信用卡 1/5 冷却中'
        : amexCreditLast90.length >= 2
        ? en
          ? 'Credit 2/90 cooldown'
          : '信用卡 2/90 冷却中'
        : openAmexCredit.length === 4
        ? en
          ? 'Watch 4-slot gray cap'
          : '留意 4 卡槽灰度上限'
        : openAmexTotalCharge >= 10
        ? en
          ? `Charge pool full (${openAmexTotalCharge}/10)`
          : `Charge 总槽满 ${openAmexTotalCharge}/10`
        : openAmexPersonalCharge.length >= 5
        ? en
          ? `Personal Charge ${openAmexPersonalCharge.length}/~5 (YMMV)`
          : `个人 Charge 满 ${openAmexPersonalCharge.length}/~5`
        : en
        ? `2/90 clear (${amexCreditLast90.length}/2)`
        : `2/90 正常 (${amexCreditLast90.length}/2)`,
    metrics: amexMetrics,
    alerts: amexAlerts,
    details: amexDetails,
  };

  // 3. Citi: 1/8 & 2/65 (Personal apps + unapproved HPs), 1/95 (Business), 3/6 new-account & optional per-bureau HP sensitivity
  const hpSnap = computeBureauHpSnapshot(profile, today);
  const citiPersonal = sortedNewest.filter((c) => c.issuer === 'Citi' && c.kind === 'personal');
  const citiBiz = sortedNewest.filter((c) => c.issuer === 'Citi' && c.kind === 'business');
  const citiAppDates = collectCitiApplicationDates(citiPersonal, citiBiz, hpSnap.activeHardPulls);
  const citiLast8Dates = citiAppDates.personalDates.filter((d) => isWithinPastDays(d, today, 8));
  const citiLast65Dates = citiAppDates.personalDates.filter((d) => isWithinPastDays(d, today, 65));
  const citiBizLast95Dates = citiAppDates.bizDates.filter((d) => isWithinPastDays(d, today, 95));
  const allPersonal6m = sortedNewest.filter(
    (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 183)
  ).length;

  const isTotalHpMode = hpSnap.mode === 'total';
  const citiBureauPrimary = getBureauAdvice(profile.state, 'Citi', lang).primary;
  const maxCitiPrimaryHp6m = !hpSnap.hasAnyHpInput
    ? 0
    : isTotalHpMode
    ? hpSnap.total6m
    : Math.max(...citiBureauPrimary.map((b) => hpSnap.hp6m[b]));
  const minCitiPrimaryHp6m = !hpSnap.hasAnyHpInput
    ? 0
    : isTotalHpMode
    ? hpSnap.total6m
    : Math.min(...citiBureauPrimary.map((b) => hpSnap.hp6m[b]));
  const recent7dOnCitiPrimary =
    hpSnap.hasAnyHpInput &&
    (isTotalHpMode
      ? hpSnap.totalDated7d >= 1
      : citiBureauPrimary.some((b) => hpSnap.dated7d[b] >= 1));

  const citiBlocked = citiLast8Dates.length >= 1 || citiLast65Dates.length >= 2;
  const citiWarn =
    !citiBlocked &&
    (allPersonal6m >= 2 ||
      citiBizLast95Dates.length >= 1 ||
      (hpSnap.hasAnyHpInput && (maxCitiPrimaryHp6m >= 2 || recent7dOnCitiPrimary)));
  const citiDetails: string[] = [];
  if (citiLast8Dates.length >= 1) {
    const dt = formatYmd(addDays(parseLocalDate(citiLast8Dates[0]), 9));
    citiDetails.push(
      en
        ? `Personal 1/8 cooldown until ${dt} (includes unapproved applications / HPs)`
        : `个人卡 1/8 冷却至 ${dt}（含未批卡申请/HP）`
    );
  }
  if (citiLast65Dates.length >= 2) {
    const dt = formatYmd(addDays(parseLocalDate(citiLast65Dates[1]), 66));
    citiDetails.push(
      en ? `Personal 2/65 cooldown until ${dt}` : `个人卡 2/65 冷却至 ${dt}`
    );
  }
  if (citiBizLast95Dates.length >= 1) {
    const dt = formatYmd(addDays(parseLocalDate(citiBizLast95Dates[0]), 96));
    citiDetails.push(
      en ? `Business 1/95 cooldown until ${dt}` : `商业卡 1/95 冷却至 ${dt}`
    );
  }
  if (hpSnap.hasAnyHpInput) {
    if (recent7dOnCitiPrimary) {
      citiDetails.push(
        isTotalHpMode
          ? en
            ? 'Recent HP alert: New inquiry within past 7d — Citi (especially Strata) frequently auto-denies; wait at least 7–14 days'
            : '近期新 HP 高危：近 7 天内有新 HP，Citi（尤其 Strata 系列）极易秒拒，建议至少隔 7–14 天'
          : en
          ? `Recent HP alert: New inquiry within past 7d on ${profile.state} primary bureau (${citiBureauPrimary.join('/')}) — Citi (especially Strata) frequently auto-denies; wait at least 7–14 days`
          : `近期新 HP 高危：${profile.state} 主拉局 (${citiBureauPrimary.join('/')}) 近 7 天内有新 HP，Citi（尤其 Strata 系列）极易秒拒，建议至少隔 7–14 天`
      );
    }
    if (maxCitiPrimaryHp6m >= 3) {
      if (isTotalHpMode) {
        citiDetails.push(
          en
            ? `High inquiry risk: ${maxCitiPrimaryHp6m} total HPs in 6m — if concentrated on Citi's ${profile.state} primary bureau (${citiBureauPrimary.join('/')}), auto-denial risk is high (tap HP chip to split by bureau if known)`
            : `近期多 HP 预警：近半年共 ${maxCitiPrimaryHp6m} 个 HP，若集中在 ${profile.state} 州 Citi 主拉局 (${citiBureauPrimary.join('/')}) 秒拒率极高（若清楚具体哪家被拉可点上方铅笔按局细分）`
        );
      } else if (citiBureauPrimary.length > 1 && minCitiPrimaryHp6m <= 1) {
        const highB = citiBureauPrimary.find((b) => hpSnap.hp6m[b] === maxCitiPrimaryHp6m)!;
        const lowB = citiBureauPrimary.find((b) => hpSnap.hp6m[b] === minCitiPrimaryHp6m)!;
        citiDetails.push(
          en
            ? `Bureau HP split in ${profile.state}: ${highB} has ${maxCitiPrimaryHp6m} HPs/6m (high denial risk) vs ${lowB} ${minCitiPrimaryHp6m} HP (note: freezing ${highB} rarely forces Citi to switch bureaus)`
            : `${profile.state} 主拉局 HP 分化：${highB} 近半年 ${maxCitiPrimaryHp6m} HP 高危，${lowB} 仅 ${minCitiPrimaryHp6m} HP（注：Citi 强锁主局通常不自动换局，若抽中 ${highB} 秒拒率极高）`
        );
      } else {
        citiDetails.push(
          en
            ? `High inquiry risk: ${maxCitiPrimaryHp6m} HPs in 6m on Citi's ${profile.state} primary bureau (${citiBureauPrimary.join('/')}) — freezing won't force another bureau; let 6m HPs cool down`
            : `主拉局多 HP 高危：${profile.state} 州 Citi 主拉 ${citiBureauPrimary.join('/')} 近半年达 ${maxCitiPrimaryHp6m} HP（锁局不会自动换局，建议养信报等半年 HP 回落再冲）`
        );
      }
    } else if (maxCitiPrimaryHp6m === 2) {
      citiDetails.push(
        isTotalHpMode
          ? en
            ? `2 HPs in 6m — if both are on Citi's ${profile.state} primary bureau (${citiBureauPrimary.join('/')}), Strata cards are in a borderline inquiry zone`
            : `近半年已有 2 个 HP，若均落在 ${profile.state} 州 Citi 主拉局 (${citiBureauPrimary.join('/')})，申 Strata 系列处于敏感临界区`
          : en
          ? `2 HPs in 6m on Citi's ${profile.state} primary bureau (${citiBureauPrimary.join('/')}) — borderline inquiry sensitivity for Strata cards`
          : `${profile.state} 州 Citi 主拉局 (${citiBureauPrimary.join('/')}) 近半年已有 2 个 HP，申 Strata 系列处于敏感临界区`
      );
    }
  }
  if (allPersonal6m >= 3) {
    citiDetails.push(
      en
        ? `${allPersonal6m} new personal accounts in 6m (≥3/6 triggers high auto-denial risk at Citi)`
        : `近半年新个人户达 ${allPersonal6m}/6（泥潭常见 3/6 秒拒高危线，建议缓申 Citi）`
    );
  } else if (allPersonal6m === 2) {
    citiDetails.push(
      en
        ? '2 new accounts in past 6m — Citi is sensitive to recent HPs and new tradelines'
        : '近半年已有 2 个新账户，Citi 对近期新 HP 与新户较敏感'
    );
  }
  if (citiDetails.length === 0) {
    citiDetails.push(
      en
        ? 'Passes 1/8, 2/65 & Biz 1/95 (Note: Strata cards now use per-product Lifetime language with pop-up warning)'
        : '符合 1/8、2/65 与商卡 1/95（注：Strata 系列已改为同卡 Lifetime + 弹窗预警）'
    );
  }

  const citiMetrics: IssuerRuleMetric[] = [
    {
      label: en ? 'Personal 1/8 · 2/65' : '个人 1/8 · 2/65',
      value: `${citiLast8Dates.length}/1 · ${citiLast65Dates.length}/2`,
      status: citiBlocked ? 'blocked' : 'ok',
    },
    {
      label: en ? 'Biz 1/95' : '商卡 1/95',
      value: `${citiBizLast95Dates.length}/1`,
      status: citiBizLast95Dates.length >= 1 ? 'warn' : 'ok',
    },
    {
      label: en ? 'All-Bank 6m' : '全行近半年',
      value: en ? `${allPersonal6m} new` : `${allPersonal6m} 卡`,
      status: allPersonal6m >= 2 ? 'warn' : 'ok',
    },
  ];
  if (hpSnap.hasAnyHpInput) {
    citiMetrics.push(
      isTotalHpMode
        ? {
            label: en ? '6m HPs' : '半年 HP',
            value: `${hpSnap.total6m}`,
            status: maxCitiPrimaryHp6m >= 2 || recent7dOnCitiPrimary ? 'warn' : 'ok',
            isHpMetric: true,
          }
        : {
            label: en
              ? `${citiBureauPrimary.join('/')} 6m HP`
              : `${citiBureauPrimary.join('/')} 半年HP`,
            value: citiBureauPrimary
              .map((b) =>
                citiBureauPrimary.length > 1 ? `${b} ${hpSnap.hp6m[b]}` : `${hpSnap.hp6m[b]}`
              )
              .join('·'),
            status: maxCitiPrimaryHp6m >= 2 || recent7dOnCitiPrimary ? 'warn' : 'ok',
            isHpMetric: true,
          }
    );
  }

  const citiAlerts: { level: RuleStatus; text: string }[] = [];
  if (citiLast8Dates.length >= 1) {
    const dt = formatYmd(addDays(parseLocalDate(citiLast8Dates[0]), 9));
    citiAlerts.push({
      level: 'blocked',
      text: en
        ? `Personal 1/8 cooldown until ${dt} (unapproved apps count too)`
        : `个人卡 1/8 冷却至 ${dt}（未批卡申请也算）`,
    });
  }
  if (citiLast65Dates.length >= 2) {
    const dt = formatYmd(addDays(parseLocalDate(citiLast65Dates[1]), 66));
    citiAlerts.push({
      level: 'blocked',
      text: en ? `Personal 2/65 cooldown until ${dt}` : `个人卡 2/65 冷却至 ${dt}`,
    });
  }
  if (citiBizLast95Dates.length >= 1) {
    const dt = formatYmd(addDays(parseLocalDate(citiBizLast95Dates[0]), 96));
    citiAlerts.push({
      level: 'warn',
      text: en ? `Business 1/95 cooldown until ${dt}` : `商业卡 1/95 冷却至 ${dt}`,
    });
  }
  if (hpSnap.hasAnyHpInput) {
    if (recent7dOnCitiPrimary) {
      citiAlerts.push({
        level: 'warn',
        text: isTotalHpMode
          ? en
            ? 'New HP within past 7d — Citi frequently auto-denies; wait 7–14+ days before applying'
            : '近 7 天内有新 HP，Citi 极易秒拒，建议隔 7–14 天再申'
          : en
          ? `New HP within 7d on ${profile.state} primary bureau (${citiBureauPrimary.join('/')}) — wait 7–14+ days before applying`
          : `近 7 天内主拉局 (${citiBureauPrimary.join('/')}) 有新 HP，Citi 极易秒拒，建议隔 7–14 天再申`,
      });
    }
    if (maxCitiPrimaryHp6m >= 3) {
      if (isTotalHpMode) {
        citiAlerts.push({
          level: 'warn',
          text: en
            ? `${maxCitiPrimaryHp6m} HPs in 6m — high risk if on ${profile.state} primary pull (${citiBureauPrimary.join('/')}); tap HP chip to split by bureau if known`
            : `近半年共 ${maxCitiPrimaryHp6m} 个 HP，若落在 ${profile.state} 主拉局 (${citiBureauPrimary.join('/')}) 拒率极高（知晓具体哪家可点铅笔按局细分）`,
        });
      } else if (citiBureauPrimary.length > 1 && minCitiPrimaryHp6m <= 1) {
        const highB = citiBureauPrimary.find((b) => hpSnap.hp6m[b] === maxCitiPrimaryHp6m)!;
        const lowB = citiBureauPrimary.find((b) => hpSnap.hp6m[b] === minCitiPrimaryHp6m)!;
        citiAlerts.push({
          level: 'warn',
          text: en
            ? `${profile.state} pulls ${citiBureauPrimary.join(' or ')}: ${highB} has ${maxCitiPrimaryHp6m} HPs/6m vs ${lowB} ${minCitiPrimaryHp6m} (freezing ${highB} won't force a switch)`
            : `${profile.state} 拉 ${citiBureauPrimary.join('/')}: ${highB} 近半年 ${maxCitiPrimaryHp6m} HP 高危、${lowB} ${minCitiPrimaryHp6m} HP（锁局不自动换局）`,
        });
      } else {
        citiAlerts.push({
          level: 'warn',
          text: en
            ? `${citiBureauPrimary.join('/')} has ${maxCitiPrimaryHp6m} HPs in 6m (${profile.state} primary pull; freezing won't force another bureau)`
            : `${profile.state} 主拉局 (${citiBureauPrimary.join('/')}) 近半年达 ${maxCitiPrimaryHp6m} HP 高危（锁局不自动换局，建议缓申）`,
        });
      }
    } else if (maxCitiPrimaryHp6m === 2 && allPersonal6m < 2) {
      citiAlerts.push({
        level: 'warn',
        text: isTotalHpMode
          ? en
            ? `2 HPs in 6m — borderline for Citi Strata if both are on ${citiBureauPrimary.join('/')}`
            : `近半年 2 个 HP（若均在主拉局 ${citiBureauPrimary.join('/')}，申 Strata 系列需留意查询敏感度）`
          : en
          ? `2 HPs in 6m on ${citiBureauPrimary.join('/')} — Citi Strata is sensitive to recent inquiries`
          : `主拉局 (${citiBureauPrimary.join('/')}) 近半年已有 2 个 HP，申 Strata 系列留意近期查询敏感度`,
      });
    } else if (maxCitiPrimaryHp6m <= 1 && !recent7dOnCitiPrimary && allPersonal6m >= 2) {
      citiAlerts.push({
        level: 'ok',
        text: isTotalHpMode
          ? en
            ? `Low-HP advantage: Only ${maxCitiPrimaryHp6m} HP in 6m despite ${allPersonal6m} new cards (e.g. Amex Soft Pulls)`
            : `低 HP 优势：虽近半年新开 ${allPersonal6m} 卡，但近半年仅 ${maxCitiPrimaryHp6m} 个 HP（如 Amex 老户 Soft Pull）`
          : en
          ? `Low-HP advantage: Only ${maxCitiPrimaryHp6m} HP in 6m on ${citiBureauPrimary.join('/')} despite ${allPersonal6m} new cards (e.g. Amex Soft Pulls)`
          : `低 HP 优势：虽近半年新开 ${allPersonal6m} 卡，但主拉局 (${citiBureauPrimary.join('/')}) 仅 ${maxCitiPrimaryHp6m} 个 HP`,
      });
    }
  }
  if (allPersonal6m >= 2) {
    citiAlerts.push({
      level: 'warn',
      text: en
        ? `${allPersonal6m} new cards in 6m — Citi (especially Strata) is very sensitive to recent velocity/HPs`
        : `近半年新开 ${allPersonal6m} 卡，Citi（尤其 Strata 系列）对近期新户/HP 极敏感`,
    });
  }

  const citiSummary: IssuerRuleSummary = {
    issuer: 'Citi',
    label: 'Citi',
    status: citiBlocked ? 'blocked' : citiWarn ? 'warn' : 'ok',
    headline: en ? `${citiLast65Dates.length}/65 days` : `${citiLast65Dates.length}/65天`,
    gauge: {
      caption: en ? 'Citi new 65d (2/65)' : '近 65 天 Citi 新卡（2/65）',
      used: citiLast65Dates.length,
      limit: 2,
      limitWord: en ? 'cap' : '上限',
    },
    subline: citiBlocked
      ? en
        ? '1/8 or 2/65 cooldown'
        : '触发 1/8 或 2/65 冷却'
      : allPersonal6m >= 3
      ? en
        ? `${allPersonal6m} in 6m · ≥3/6 risk`
        : `近半年 ${allPersonal6m} 卡 · 3/6 高危`
      : hpSnap.hasAnyHpInput && (maxCitiPrimaryHp6m >= 3 || recent7dOnCitiPrimary)
      ? en
        ? recent7dOnCitiPrimary
          ? 'New HP <7d · High risk'
          : `${maxCitiPrimaryHp6m} HPs/6m · High risk`
        : recent7dOnCitiPrimary
        ? '近 7 天有新 HP · 高危'
        : isTotalHpMode
        ? `近半年 ${maxCitiPrimaryHp6m} HP · 高危`
        : `主拉局半年 ${maxCitiPrimaryHp6m} HP · 高危`
      : citiBizLast95Dates.length >= 1
      ? en
        ? 'Personal OK · Biz 1/95'
        : '个人可申 · 商卡 1/95 冷却'
      : hpSnap.hasAnyHpInput && maxCitiPrimaryHp6m === 2
      ? en
        ? '2 HPs/6m · Watch Strata'
        : isTotalHpMode
        ? '近半年 2 HP · 留意'
        : '主拉局半年 2 HP · 留意'
      : en
      ? '1/8 & 2/65 clear'
      : '1/8 与 2/65 均通过',
    metrics: citiMetrics,
    alerts: citiAlerts,
    details: citiDetails,
  };

  // 4. BoA: 2/3/4 (Personal only!) & 3/12 vs 7/12 + Active BoA Card Count / Brick Depth Warning
  const boaPersonal = sortedNewest.filter((c) => c.issuer === 'BoA' && c.kind === 'personal');
  const openBoaPersonal = boaPersonal.filter((c) => !c.closed);
  const openBoaBiz = sortedNewest.filter(
    (c) => !c.closed && c.issuer === 'BoA' && c.kind === 'business'
  );
  const boaBiz24m = sortedNewest.filter(
    (c) => c.issuer === 'BoA' && c.kind === 'business' && isWithinPastDays(c.openedDate, today, 730)
  );
  const boaBiz2m = boaBiz24m.filter((c) => isWithinPastDays(c.openedDate, today, 61));
  const boa2mCards = boaPersonal.filter((c) => isWithinPastDays(c.openedDate, today, 61));
  const boa12mCards = boaPersonal.filter((c) => isWithinPastDays(c.openedDate, today, 365));
  const boa24mCards = boaPersonal.filter((c) => isWithinPastDays(c.openedDate, today, 730));
  const boa2m = boa2mCards.length;
  const boa12m = boa12mCards.length;
  const boa24m = boa24mCards.length;

  const allPersonal12mCards = sortedNewest.filter(
    (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 365)
  );
  const boa12Limit = profile.hasBoaRelationship ? 7 : 3;
  const boaBlocked = boa2m >= 2 || boa12m >= 3 || boa24m >= 4 || allPersonal12m >= boa12Limit;
  const boaNeedsHeavyBricks =
    !boaBlocked &&
    ((profile.hasBoaRelationship && allPersonal12m >= 3) || openBoaPersonal.length >= 4);

  const boaDetails: string[] = [
    en
      ? `BoA Personal 2/3/4 (2/12/24m): ${boa2m}/2 · ${boa12m}/3 · ${boa24m}/4${
          boaBiz24m.length > 0
            ? ` (${boaBiz24m.length} BoA business card(s) underwritten separately, excluded from 2/3/4)`
            : ' (business cards excluded from 2/3/4)'
        }`
      : `BoA 个人卡 2/3/4（近 2/12/24 月）：${boa2m}/2 · ${boa12m}/3 · ${boa24m}/4${
          boaBiz24m.length > 0
            ? `（名下 ${boaBiz24m.length} 张 BoA 商卡走独立商业系统，不计入个人 2/3/4）`
            : '（商业卡不计入个人 2/3/4）'
        }`,
    en
      ? `All-bank new personal cards in 12m: ${allPersonal12m} (strictly 3/12 without deposits; up to 7/12 with BoA Checking/PR, though ≥3/12 on Atmos cards heavily weighs deposit balance)`
      : `近 12 个月全行新个人卡 ${allPersonal12m} 张（无砖严卡 3/12；有砖理论上限 7/12，但 ≥3/12 申卡尤其是 Atmos 系列极看砖量厚度，少砖仍易秒拒）`,
  ];
  if (openBoaPersonal.length >= 4) {
    boaDetails.push(
      en
        ? `Max-exposure alert: ${openBoaPersonal.length} open BoA personal cards${
            openBoaBiz.length > 0 ? ` (+${openBoaBiz.length} Biz)` : ''
          } — often triggers "Too many accounts" / total exposure denials unless backed by $50k+/PR or credit reallocation Recon`
        : `本行多卡预警：名下在用 BoA 个人卡已达 ${openBoaPersonal.length} 张${
            openBoaBiz.length > 0 ? `（另加 ${openBoaBiz.length} 张商卡）` : ''
          }，易触发 Too many accounts / 总授信上限被拒，常需厚砖 (50k+/PR) 或先关旧卡 Recon`
    );
  }
  if (boaBiz2m.length >= 2) {
    boaDetails.push(
      en
        ? `Note: ${boaBiz2m.length} BoA business cards approved in 60d — exempt from 2/3/4, but watch total BoA credit exposure`
        : `提示：近 2 个月已连批 ${boaBiz2m.length} 张 BoA 商业卡，虽不占 2/3/4，短期再申留意总授信风控`
    );
  }
  if (allPersonal12m >= boa12Limit) {
    const unlock12 = formatYmd(
      addDays(parseLocalDate(allPersonal12mCards[boa12Limit - 1].openedDate), 366)
    );
    boaDetails.push(
      en
        ? `Drops to ${boa12Limit - 1}/12 on ${unlock12}${
            !profile.hasBoaRelationship ? ' (or open BoA/Merrill deposits to unlock 7/12)' : ''
          }`
        : `预计 ${unlock12} 降至 ${boa12Limit - 1}/12 解锁${
            !profile.hasBoaRelationship ? '（或先搬厚砖进 BoA/美林解锁 7/12）' : ''
          }`
    );
  } else if (boa2m >= 2) {
    const dt = formatYmd(addDays(parseLocalDate(boa2mCards[1].openedDate), 62));
    boaDetails.push(
      en ? `BoA personal 2/2m cooldown until ${dt}` : `本行个人 2/2月 冷却至 ${dt}`
    );
  } else if (boa12m >= 3) {
    const dt = formatYmd(addDays(parseLocalDate(boa12mCards[2].openedDate), 366));
    boaDetails.push(
      en ? `BoA personal 3/12m cooldown until ${dt}` : `本行个人 3/12月 冷却至 ${dt}`
    );
  } else if (boa24m >= 4) {
    const dt = formatYmd(addDays(parseLocalDate(boa24mCards[3].openedDate), 731));
    boaDetails.push(
      en ? `BoA personal 4/24m cooldown until ${dt}` : `本行个人 4/24月 冷却至 ${dt}`
    );
  }

  const boaMetrics: IssuerRuleMetric[] = [
    {
      label: en ? 'Personal 2/3/4' : '个人 2/3/4',
      value: `${boa2m}/2·${boa12m}/3·${boa24m}/4`,
      status: boa2m >= 2 || boa12m >= 3 || boa24m >= 4 ? 'blocked' : 'ok',
    },
    {
      label: en
        ? `12m New (${profile.hasBoaRelationship ? 'PR' : 'No Dep'})`
        : `全行新户 (${profile.hasBoaRelationship ? '有砖' : '无砖'})`,
      value: `${allPersonal12m}/${boa12Limit}`,
      status:
        allPersonal12m >= boa12Limit
          ? 'blocked'
          : profile.hasBoaRelationship && allPersonal12m >= 3
          ? 'warn'
          : 'ok',
    },
    {
      label: en ? 'Open BoA' : '本行在用',
      value: en
        ? `${openBoaPersonal.length}P · ${openBoaBiz.length}B`
        : `${openBoaPersonal.length}个人·${openBoaBiz.length}商`,
      status: openBoaPersonal.length >= 4 ? 'warn' : 'ok',
    },
  ];

  const boaAlerts: { level: RuleStatus; text: string }[] = [];
  if (allPersonal12m >= boa12Limit) {
    const unlock12 = formatYmd(
      addDays(parseLocalDate(allPersonal12mCards[boa12Limit - 1].openedDate), 366)
    );
    boaAlerts.push({
      level: 'blocked',
      text: en
        ? `At ${boa12Limit}/12 cap — unlocks ${unlock12}${
            !profile.hasBoaRelationship ? ' (or add BoA deposits for 7/12)' : ''
          }`
        : `全行近一年满 ${boa12Limit}/12，预计 ${unlock12} 解锁${
            !profile.hasBoaRelationship ? '（或搬厚砖解锁 7/12）' : ''
          }`,
    });
  } else if (boa2m >= 2) {
    const dt = formatYmd(addDays(parseLocalDate(boa2mCards[1].openedDate), 62));
    boaAlerts.push({
      level: 'blocked',
      text: en ? `BoA personal 2/2m cooldown until ${dt}` : `本行个人 2/2月 冷却至 ${dt}`,
    });
  } else if (boa12m >= 3) {
    const dt = formatYmd(addDays(parseLocalDate(boa12mCards[2].openedDate), 366));
    boaAlerts.push({
      level: 'blocked',
      text: en ? `BoA personal 3/12m cooldown until ${dt}` : `本行个人 3/12月 冷却至 ${dt}`,
    });
  } else if (boa24m >= 4) {
    const dt = formatYmd(addDays(parseLocalDate(boa24mCards[3].openedDate), 731));
    boaAlerts.push({
      level: 'blocked',
      text: en ? `BoA personal 4/24m cooldown until ${dt}` : `本行个人 4/24月 冷却至 ${dt}`,
    });
  } else if (profile.hasBoaRelationship && allPersonal12m >= 3) {
    boaAlerts.push({
      level: 'warn',
      text: en
        ? `${allPersonal12m}/12 exceeds non-depositor 3/12 — Atmos & premium cards strongly favor $20k–$50k+ / PR tier`
        : `近一年全行 ${allPersonal12m} 卡已超无砖 3/12 线，申 Atmos 等卡极看砖量（建议 $20k–$50k+/PR）`,
    });
  }
  if (openBoaPersonal.length >= 4) {
    boaAlerts.push({
      level: 'warn',
      text: en
        ? `${openBoaPersonal.length} open BoA personal cards — high exposure risk; prepare to reallocate CL on Recon`
        : `在用 BoA 个人卡达 ${openBoaPersonal.length} 张，易触发本行多户/总授信拒信，常需挪额度 Recon`,
    });
  }
  if (boaBiz2m.length >= 2) {
    boaAlerts.push({
      level: 'ok',
      text: en
        ? `${boaBiz2m.length} BoA Biz cards in 60d (separate commercial channel, exempt from 2/3/4)`
        : `近 2 月已批 ${boaBiz2m.length} 张 BoA 商卡（走独立商业系统不占 2/3/4）`,
    });
  }

  const boaSummary: IssuerRuleSummary = {
    issuer: 'BoA',
    label: 'BoA',
    status: boaBlocked ? 'blocked' : boaNeedsHeavyBricks ? 'warn' : 'ok',
    headline: en
      ? `${allPersonal12m}/${boa12Limit} (12m)`
      : `全行 ${allPersonal12m}/${boa12Limit}`,
    gauge: {
      caption: en
        ? `All banks 12mo (${boa12Limit}/12)`
        : `近 12 月全行新卡（${boa12Limit}/12）`,
      used: allPersonal12m,
      limit: boa12Limit,
      limitWord: en ? 'cap' : '上限',
    },
    subline:
      allPersonal12m >= boa12Limit
        ? en
          ? `Hit ${boa12Limit}/12 cap (${profile.hasBoaRelationship ? 'PR' : 'no deposits'})`
          : `触及 ${boa12Limit}/12 上限（${profile.hasBoaRelationship ? '有砖' : '无砖'}）`
        : boa2m >= 2 || boa12m >= 3 || boa24m >= 4
        ? en
          ? `Hit 2/3/4 rule (${boa2m}/${boa12m}/${boa24m})`
          : `触及个人 2/3/4 (${boa2m}/${boa12m}/${boa24m})`
        : boaNeedsHeavyBricks
        ? en
          ? `Needs PR · ${openBoaPersonal.length} open`
          : `需厚砖/PR 加持 · 在用 ${openBoaPersonal.length} 卡`
        : en
        ? `2/3/4 clear: ${boa2m}/${boa12m}/${boa24m}`
        : `个人 2/3/4：${boa2m}/${boa12m}/${boa24m}`,
    metrics: boaMetrics,
    alerts: boaAlerts,
    details: boaDetails,
  };

  // 5. Capital One: 1/6 (1 card per 6 months) + "Too many revolving accounts" multi-card churner wall
  const c1Cards = sortedNewest.filter((c) => c.issuer === 'CapitalOne' && c.kind !== 'au');
  const c1Last6m = c1Cards.filter((c) => isWithinPastDays(c.openedDate, today, 183));
  const c1Blocked = c1Last6m.length >= 1;
  const c1Unlock = c1Blocked
    ? formatYmd(addDays(parseLocalDate(c1Last6m[0].openedDate), 184))
    : null;
  const c1HighRevolvingRisk =
    !c1Blocked && (allPersonal6m >= 1 || allPersonal12m >= 4 || totalOpenPersonal >= 12);

  const c1Details: string[] = [];
  if (c1Blocked) {
    c1Details.push(
      en
        ? `Within 6-month C1 spacing rule — eligible after ${c1Unlock}`
        : `距上张 C1 未满 6 个月，预计 ${c1Unlock} 后可申`
    );
  } else if (c1HighRevolvingRisk) {
    c1Details.push(
      en
        ? `Churner algorithm alert: ${totalOpenPersonal} open personal cards (${allPersonal6m} in 6m · ${allPersonal12m} in 12m) frequently triggers C1 "Too many revolving accounts" auto-denial`
        : `多卡党高拒率预警：当前在用个人卡 ${totalOpenPersonal} 张、近半年 ${allPersonal6m} 新卡、近一年 ${allPersonal12m} 新卡，极易触发 C1 算法 Too many revolving accounts 秒拒`
    );
    c1Details.push(
      en
        ? 'Golden rule: Always check the dedicated Venture X Pre-approval tool first — never blind-apply and burn 3 hard pulls'
        : '铁律：务必先跑官网 Venture X 专属 Pre-approval，未过切勿硬冲白送三家 HP'
    );
  } else {
    c1Details.push(
      en
        ? 'Passes C1 1/6 rule with low recent velocity (still verify via online Pre-approval first)'
        : '符合 C1 半年 1 卡限制且近期新户少（申前建议跑官网 Pre-approval 确认）'
    );
  }

  const c1Metrics: IssuerRuleMetric[] = [
    {
      label: en ? 'C1 in 6m' : '本行 6 月',
      value: `${c1Last6m.length}/1`,
      status: c1Blocked ? 'blocked' : 'ok',
    },
    {
      label: en ? 'Open Personal' : '在用个人卡',
      value: en ? `${totalOpenPersonal}` : `${totalOpenPersonal} 张`,
      status: totalOpenPersonal >= 12 ? 'warn' : 'ok',
    },
    {
      label: en ? 'Recent New' : '近期新户',
      value: en
        ? `${allPersonal6m}/6m · ${allPersonal12m}/12m`
        : `${allPersonal6m}/6月·${allPersonal12m}/12月`,
      status: allPersonal6m >= 1 || allPersonal12m >= 4 ? 'warn' : 'ok',
    },
  ];

  const c1Alerts: { level: RuleStatus; text: string }[] = [];
  if (c1Blocked) {
    c1Alerts.push({
      level: 'blocked',
      text: en
        ? `C1 1/6m spacing rule — unlocks ${c1Unlock}`
        : `距上张 C1 未满半年，预计 ${c1Unlock} 解锁`,
    });
  } else if (c1HighRevolvingRisk) {
    c1Alerts.push({
      level: 'warn',
      text: en
        ? `${totalOpenPersonal} open cards / recent velocity risks algorithm denial (0 Recon override) — check VX Pre-approval first`
        : `在用 ${totalOpenPersonal} 卡 / 近期有新户易触发算法拒信（0 人工权限），申前必跑 VX Pre-approval`,
    });
  }

  const c1Summary: IssuerRuleSummary = {
    issuer: 'CapitalOne',
    label: 'Capital One',
    status: c1Blocked ? 'blocked' : c1HighRevolvingRisk ? 'warn' : 'ok',
    // Same notation as Chase "x/24" & Citi "x/65天": C1 cards opened in the past 6 months (1/6 rule)
    headline: en ? `${c1Last6m.length}/6 mo` : `${c1Last6m.length}/6 月`,
    gauge: {
      caption: en ? 'C1 new 6mo (1/6)' : '近 6 月 C1 新卡（1/6）',
      used: c1Last6m.length,
      limit: 1,
      limitWord: en ? 'cap' : '上限',
    },
    subline: c1Blocked
      ? en
        ? `Unlocks ${c1Unlock}`
        : `${c1Unlock} 解锁`
      : c1HighRevolvingRisk
      ? en
        ? `${totalOpenPersonal} open · Pre-approval`
        : `在用 ${totalOpenPersonal} 卡 · 先跑预批`
      : en
      ? 'No C1 card in past 6m'
      : '半年内无 C1 新卡',
    metrics: c1Metrics,
    alerts: c1Alerts,
    details: c1Details,
  };

  // 6. U.S. Bank ("0/6 & 1/12" strictness + optional per-bureau 6m HP check) / Wells Fargo (1/6 + implicit 6/24) / Barclays (6/24 + TU pull)
  const wfPersonal6m = sortedNewest.filter(
    (c) => c.issuer === 'WellsFargo' && c.kind === 'personal' && isWithinPastDays(c.openedDate, today, 183)
  );
  const usbBureauPrimary = getBureauAdvice(profile.state, 'USBank', lang).primary;
  const maxUsbPrimaryHp6m = !hpSnap.hasAnyHpInput
    ? 0
    : isTotalHpMode
    ? hpSnap.total6m
    : Math.max(...usbBureauPrimary.map((b) => hpSnap.hp6m[b]));
  const minUsbPrimaryHp6m = !hpSnap.hasAnyHpInput
    ? 0
    : isTotalHpMode
    ? hpSnap.total6m
    : Math.min(...usbBureauPrimary.map((b) => hpSnap.hp6m[b]));

  const usbHighRisk = allPersonal6m >= 2 || allPersonal12m >= 3;
  const usbBlocked = wfPersonal6m.length >= 1 || usbHighRisk;
  const usbStatus: RuleStatus = usbBlocked
    ? 'blocked'
    : allPersonal6m >= 1 || allPersonal12m >= 2 || (hpSnap.hasAnyHpInput && maxUsbPrimaryHp6m >= 2)
    ? 'warn'
    : 'ok';

  const usbDetails: string[] = [
    allPersonal6m === 0 && allPersonal12m <= 1
      ? en
        ? `U.S. Bank sweet spot: ${allPersonal6m}/6 · ${allPersonal12m}/12 meets strict 0/6 & 1/12 preference`
        : `U.S. Bank 黄金窗口：当前 ${allPersonal6m}/6 · ${allPersonal12m}/12，符合严苛的 0/6 与 1/12 偏好`
      : en
      ? `U.S. Bank 0/6 warning: Currently ${allPersonal6m}/6 · ${allPersonal12m}/12 (high denial odds at ≥1/6 or ≥2/12 without prior USB Checking relationship)`
      : `U.S. Bank 0/6 铁律预警：当前 ${allPersonal6m}/6 · ${allPersonal12m}/12（无本行 Checking 砖在 ≥1/6 或 ≥2/12 拒率极高）`,
    en
      ? `Wells Fargo / Barclays note: ${count524}/6 in 24m (both dislike ≥6/24; WF rarely overturns, while Barclays allows CL-shift Recon)`
      : `Wells Fargo / Barclays 参考：24 个月新户 ${count524}/6（两家对 ≥6/24 多卡党均易拒，WF 无人工翻盘，Barclays 可挪额度 Recon）`,
  ];
  if (hpSnap.hasAnyHpInput && maxUsbPrimaryHp6m >= 2) {
    if (isTotalHpMode) {
      usbDetails.push(
        en
          ? `${maxUsbPrimaryHp6m} HPs in 6m — U.S. Bank dislikes ≥2/6 HPs on its ${profile.state} pull (${usbBureauPrimary.join('/')}) without prior deposits (tap HP chip to split by bureau if known; Barclays pulls TU)`
          : `近半年共 ${maxUsbPrimaryHp6m} 个 HP：若落在 ${profile.state} 主拉局 (${usbBureauPrimary.join('/')}) 无砖申 U.S. Bank 拒率偏高（知晓具体哪家可按局细分；Barclays 90%+ 只看 TU）`
      );
    } else if (usbBureauPrimary.length > 1 && minUsbPrimaryHp6m <= 1) {
      const highB = usbBureauPrimary.find((b) => hpSnap.hp6m[b] === maxUsbPrimaryHp6m)!;
      const lowB = usbBureauPrimary.find((b) => hpSnap.hp6m[b] === minUsbPrimaryHp6m)!;
      usbDetails.push(
        en
          ? `Bureau 6m HP split (${highB} ${maxUsbPrimaryHp6m} vs ${lowB} ${minUsbPrimaryHp6m}): Barclays pulls TU (safe to freeze EX); U.S. Bank has elevated denial risk if it pulls ${highB}`
          : `各局半年 HP 分化（${highB} ${maxUsbPrimaryHp6m} · ${lowB} ${minUsbPrimaryHp6m}）：Barclays 90%+ 只看 TU 可锁 EX 申；U.S. Bank 若抽中 ${highB} 无砖拒率偏高`
      );
    } else {
      usbDetails.push(
        en
          ? `High 6m inquiries on ${profile.state} primary bureaus (${usbBureauPrimary.join('/')}: ${maxUsbPrimaryHp6m} HPs) — U.S. Bank dislikes ≥2/6 HPs without a prior deposit relationship`
          : `${profile.state} 主拉局 (${usbBureauPrimary.join('/')}) 近半年达 ${maxUsbPrimaryHp6m} HP，无本行 Checking 关系直申 U.S. Bank 拒率偏高`
      );
    }
  }
  if (wfPersonal6m.length >= 1) {
    const wfUnlock = formatYmd(addDays(parseLocalDate(wfPersonal6m[0].openedDate), 184));
    usbDetails.push(
      en
        ? `Wells Fargo 1/6 hard cooldown: Next WF personal card eligible after ${wfUnlock}`
        : `Wells Fargo 1/6 硬冷却中：预计 ${wfUnlock} 后可再申 WF 个人卡`
    );
  }

  const usbMetrics: IssuerRuleMetric[] = [
    {
      label: 'USB 0/6·1/12',
      value: en
        ? `${allPersonal6m}/6m · ${allPersonal12m}/12m`
        : `${allPersonal6m}/6月·${allPersonal12m}/12月`,
      status: usbHighRisk ? 'blocked' : allPersonal6m >= 1 || allPersonal12m >= 2 ? 'warn' : 'ok',
    },
    {
      label: en ? 'WF 1/6m' : 'WF 本行 1/6',
      value: `${wfPersonal6m.length}/1`,
      status: wfPersonal6m.length >= 1 ? 'blocked' : 'ok',
    },
    {
      label: en ? '24m New' : '24月总新户',
      value: `${count524}/6`,
      status: count524 >= 6 ? 'warn' : 'ok',
    },
  ];
  if (hpSnap.hasAnyHpInput) {
    usbMetrics.push(
      isTotalHpMode
        ? {
            label: en ? '6m HPs' : '半年 HP',
            value: `${hpSnap.total6m}`,
            status: maxUsbPrimaryHp6m >= 2 ? 'warn' : 'ok',
            isHpMetric: true,
          }
        : {
            label: en
              ? `${usbBureauPrimary.join('/')} 6m HP`
              : `${usbBureauPrimary.join('/')} 半年HP`,
            value: usbBureauPrimary
              .map((b) =>
                usbBureauPrimary.length > 1 ? `${b} ${hpSnap.hp6m[b]}` : `${hpSnap.hp6m[b]}`
              )
              .join('·'),
            status: maxUsbPrimaryHp6m >= 2 ? 'warn' : 'ok',
            isHpMetric: true,
          }
    );
  }

  const usbAlerts: { level: RuleStatus; text: string }[] = [];
  if (usbHighRisk) {
    usbAlerts.push({
      level: 'blocked',
      text: en
        ? 'Exceeds strict U.S. Bank 0/6 · 1/12 threshold — high denial risk without USB deposit relationship'
        : '已超 U.S. Bank 严苛 0/6·1/12 铁律，无本行 Checking 厚砖直申拒率极高',
    });
  } else if (allPersonal6m >= 1 || allPersonal12m >= 2) {
    usbAlerts.push({
      level: 'warn',
      text: en
        ? 'Borderline U.S. Bank 1/6 or 2/12 — prior USB Checking/card relationship recommended'
        : '处于 U.S. Bank 1/6 或 2/12 临界区，建议有本行 Checking/老户关系再申',
    });
  }
  if (hpSnap.hasAnyHpInput && maxUsbPrimaryHp6m >= 2) {
    if (isTotalHpMode) {
      usbAlerts.push({
        level: 'warn',
        text: en
          ? `${maxUsbPrimaryHp6m} HPs in 6m — U.S. Bank prefers ≤1/6 HPs without deposits (tap HP chip to split by bureau if known)`
          : `近半年共 ${maxUsbPrimaryHp6m} 个 HP，无砖申 U.S. Bank 偏悬（知晓具体哪家可点铅笔按局细分）`,
      });
    } else if (usbBureauPrimary.length > 1 && minUsbPrimaryHp6m <= 1) {
      const highB = usbBureauPrimary.find((b) => hpSnap.hp6m[b] === maxUsbPrimaryHp6m)!;
      const lowB = usbBureauPrimary.find((b) => hpSnap.hp6m[b] === minUsbPrimaryHp6m)!;
      usbAlerts.push({
        level: 'warn',
        text: en
          ? `6m HPs: ${highB} ${maxUsbPrimaryHp6m} vs ${lowB} ${minUsbPrimaryHp6m} — Barclays pulls TU (safe to freeze EX); USB risks denial if ${highB} pulled`
          : `各局半年 HP 分化（${highB} ${maxUsbPrimaryHp6m} · ${lowB} ${minUsbPrimaryHp6m}）：Barclays 看 TU 可锁 EX 申；USB 若抽中 ${highB} 偏悬`,
      });
    } else {
      usbAlerts.push({
        level: 'warn',
        text: en
          ? `${usbBureauPrimary.join('/')} has ${maxUsbPrimaryHp6m} HPs in 6m — U.S. Bank prefers ≤1/6 HPs without deposits`
          : `主拉局 (${usbBureauPrimary.join('/')}) 近半年达 ${maxUsbPrimaryHp6m} HP，无砖申 U.S. Bank 拒率偏高`,
      });
    }
  }
  if (count524 >= 6) {
    usbAlerts.push({
      level: 'warn',
      text: en
        ? `${count524} new in 24m: WF soft 6/24 rarely overturns; Barclays 6/24 can Recon via CL shift`
        : `24 月新户 ${count524} 张：WF 隐形 6/24 难翻盘；Barclays 6/24 可致电 Recon 挪额度`,
    });
  }
  if (wfPersonal6m.length >= 1) {
    const wfUnlock = formatYmd(addDays(parseLocalDate(wfPersonal6m[0].openedDate), 184));
    usbAlerts.push({
      level: 'blocked',
      text: en
        ? `Wells Fargo personal 1/6 cooldown until ${wfUnlock}`
        : `Wells Fargo 个人卡 1/6 冷却至 ${wfUnlock}`,
    });
  }

  const usbSummary: IssuerRuleSummary = {
    issuer: 'USBank',
    label: en ? 'U.S. Bank +' : 'U.S. Bank / 其他',
    status: usbStatus,
    headline: `${allPersonal6m}/6 · ${allPersonal12m}/12`,
    gauge: {
      caption: en ? 'All banks 6mo (0/6)' : '近 6 月全行新卡（0/6）',
      used: allPersonal6m,
      limit: 0,
      limitWord: en ? 'ideal' : '建议',
    },
    subline:
      wfPersonal6m.length >= 1
        ? en
          ? 'WF 1/6 cooldown'
          : 'WF 1/6 冷却中'
        : allPersonal6m >= 2 || allPersonal12m >= 3
        ? en
          ? 'Over 0/6 rule · High risk'
          : '超 0/6 铁律 · 无砖高危'
        : usbStatus === 'warn'
        ? en
          ? 'Needs USB relationship'
          : '需 U.S. Bank 砖/老户加持'
        : en
        ? 'Meets 0/6 & 1/12 sweet spot'
        : '符合 0/6 与 1/12 黄金线',
    metrics: usbMetrics,
    alerts: usbAlerts,
    details: usbDetails,
  };

  const { active: activeShutdowns, singleHints: singleGrantorHints } = resolveIssuerShutdowns(
    profile,
    today
  );

  const applyShutdownOverlay = (summary: IssuerRuleSummary): IssuerRuleSummary => {
    const sd = activeShutdowns[summary.issuer];
    if (!sd) return summary;

    const fullMsg = buildIssuerShutdownMessage(sd, lang, false);
    const conciseAlertMsg = buildIssuerShutdownMessage(sd, lang, true);
    const metaCopy = getIssuerShutdownMetaCopy(sd, lang, count524);

    if (sd.phase === 'active_ban') {
      return {
        ...summary,
        status: 'blocked',
        badgeText: en ? 'Shutdown' : '封禁',
        headline: metaCopy.tileHeadline,
        gauge: undefined,
        subline: metaCopy.tileSubline,
        alerts: [{ level: 'blocked', text: conciseAlertMsg }],
        details: [fullMsg],
      };
    }

    // Chase past ~7-year mark: downgrade green 'ok' to yellow 'warn' with reincarnation caution
    const nextStatus: RuleStatus = summary.status === 'blocked' ? 'blocked' : 'warn';
    return {
      ...summary,
      status: nextStatus,
      subline:
        nextStatus === 'warn'
          ? en
            ? '7y+ post-shutdown · Caution'
            : '被杀已满 7 年 · 试水需谨慎'
          : summary.subline,
      alerts: [{ level: 'warn', text: conciseAlertMsg }, ...summary.alerts],
      details: [fullMsg, ...summary.details],
    };
  };

  // Surface any secondary issuer shutdowns (Barclays / Wells Fargo / Bilt / Discover) inside the 6th "U.S. Bank / 其他" summary
  const secondaryShutdownIssuers: IssuerId[] = ['Barclays', 'WellsFargo', 'Bilt', 'Discover'];
  let usbFinal = applyShutdownOverlay(usbSummary);
  for (const secIss of secondaryShutdownIssuers) {
    const secSd = activeShutdowns[secIss];
    if (!secSd) continue;
    const secMsg = buildIssuerShutdownMessage(secSd, lang);
    const secLevel: RuleStatus = secSd.phase === 'active_ban' ? 'blocked' : 'warn';
    usbFinal = {
      ...usbFinal,
      alerts: [{ level: secLevel, text: secMsg }, ...usbFinal.alerts],
      details: [secMsg, ...usbFinal.details],
    };
  }

  return {
    count524,
    auIn524,
    exUnlockDate,
    safeUnlockDate,
    futureCardsCount: futureCards.length,
    latestFutureOpenDate: futureCards.length > 0 ? futureCards[0].openedDate : null,
    rules: [
      applyShutdownOverlay(chaseSummary),
      applyShutdownOverlay(amexSummary),
      applyShutdownOverlay(citiSummary),
      applyShutdownOverlay(boaSummary),
      applyShutdownOverlay(c1Summary),
      usbFinal,
    ],
    shutdowns: activeShutdowns,
    singleGrantorHints,
  };
}

/**
 * Simulates applying for a specific catalog card today (supports 'zh' and pure 'en')
 */
export function checkTargetCardEligibility(
  target: CatalogCard,
  rawProfile: ProfileData,
  today = new Date(),
  lang: Language = 'zh'
): TargetCardCheckResult {
  const en = lang === 'en';
  const profile: ProfileData = {
    ...rawProfile,
    cards: rawProfile.cards
      .filter((c) => isCardOpenedBy(c, today))
      .map((c) => ({ ...c, closed: !isCardOpenAt(c, today) })),
  };
  const targetName = getCatalogCardName(target, lang);
  const cardLabel = (c: UserCard) => getUserCardDisplayName(c, lang);
  const joinSep = en ? '; ' : '；';

  const messages: { level: RuleStatus; text: string }[] = [];
  const evalResult = evaluateAllRules(profile, today, lang);
  const useEx = isChaseMostlyExOnly(profile.state);
  const targetShutdown = evalResult.shutdowns[target.issuer];

  if (targetShutdown) {
    messages.push({
      level: targetShutdown.phase === 'active_ban' ? 'blocked' : 'warn',
      text: buildIssuerShutdownMessage(targetShutdown, lang),
    });
  }

  if (target.discontinued) {
    messages.push({
      level: 'blocked',
      text: en
        ? `${targetName} is closed to direct applications (e.g., Ritz-Carlton requires upgrading Boundless after 12m with $10k+ CL; UAR/legacy cards are discontinued).`
        : `${targetName} 已不开放直接网申（如栗子卡需由 Boundless 满 1 年且额度 ≥$10k 升级，UAR / 老版卡已停发）。`,
    });
  }

  const cardsWithMeta = profile.cards.map((c) => ({
    card: c,
    cat: matchCatalogForUserCard(c),
  }));

  // 1. Chase Checks
  if (target.issuer === 'Chase') {
    if (evalResult.count524 >= 5) {
      const unlockDt = useEx ? evalResult.exUnlockDate : evalResult.safeUnlockDate;
      messages.push({
        level: 'blocked',
        text: en
          ? `Blocked by Chase 5/24 (currently ${evalResult.count524}/24, drops below 5/24 on ${unlockDt}; Chase business cards also require being under 5/24 to qualify).`
          : `受限于 Chase 5/24（当前 ${evalResult.count524}/24，预计 ${unlockDt} 出狱；Chase 商业卡同样要求个人 <5/24 才能获批）。`,
      });
    }
    const chaseLast30 = profile.cards.filter(
      (c) => c.issuer === 'Chase' && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 30)
    );
    const chaseBizLast30 = chaseLast30.filter((c) => c.kind === 'business');
    if (target.kind === 'business' && chaseBizLast30.length >= 1) {
      messages.push({
        level: 'blocked',
        text: en
          ? 'Chase business card already opened within the past 30 days (violates strict 1/30 business rule).'
          : '30 天内已申请过 Chase 商业卡（违反商卡 1/30 铁律）。',
      });
    } else if (chaseLast30.length >= 2) {
      messages.push({
        level: 'blocked',
        text: en
          ? '2 Chase cards already opened within the past 30 days (blocked by 2/30 rule).'
          : '30 天内已批 2 张 Chase 卡（触发 2/30 限制）。',
      });
    }

    if (target.kind === 'business') {
      const openBiz = profile.cards.filter(
        (c) => !c.closed && c.issuer === 'Chase' && c.kind === 'business'
      );
      const personal12m = profile.cards.filter(
        (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 365)
      ).length;
      if (openBiz.length >= 3) {
        messages.push({
          level: 'warn',
          text: en
            ? `You already hold ${openBiz.length} open Chase business cards — Multi-Ink scrutiny is strict; close unused Inks and lower total CL before applying.`
            : `名下在用 Chase 商业卡已达 ${openBiz.length} 张，近期 Multi-Ink 严打极易被拒，强烈建议先关旧卡并降额度。`,
        });
      }
      if (evalResult.count524 < 5 && personal12m >= 4) {
        messages.push({
          level: 'warn',
          text: en
            ? `High personal velocity: Although under 5/24, opening ${personal12m} personal cards in 12 months can occasionally trigger Chase business denials.`
            : `个人信报新户偏密：虽未满 5/24，但近 12 个月已开 ${personal12m} 张个人卡，申 Chase 商卡偶因个人近期新户过多被拒。`,
        });
      }
    }

    if (target.family === 'chase_sapphire') {
      const sameProductOpen = cardsWithMeta.find(
        ({ card, cat }) => !card.closed && cat?.id === target.id && card.kind === 'personal'
      );
      const sameProductEver = cardsWithMeta.find(
        ({ card, cat }) => cat?.id === target.id && card.kind === 'personal'
      );
      if (sameProductOpen) {
        messages.push({
          level: 'blocked',
          text: en
            ? `Currently holding ${targetName} — cannot re-apply for the same Sapphire card (downgrade to a Freedom card and wait ~4+ days first).`
            : `当前正在持有 ${targetName}，不可重复新申同款（需先降级为 Freedom 系列并等几天系统刷新）。`,
        });
      } else if (sameProductEver) {
        messages.push({
          level: 'warn',
          text: en
            ? 'Previously held this Sapphire product: Chase replaced the 48-month rule with dynamic pop-up eligibility (CSP & CSR tracked separately) — you can back out with 0 HP if a pop-up appears.'
            : '曾持有过该款蓝宝石：Chase 已取消 48 个月旧规改为弹窗判定（CSP 与 CSR 独立计算），网申若弹窗无奖励可无 HP 退出。',
        });
      } else {
        messages.push({
          level: 'ok',
          text: en
            ? 'Under current Chase rules, CSP and CSR welcome bonuses are independent — you can test pop-up eligibility risk-free even while holding the other.'
            : 'Chase 新规下 CSP 与 CSR 开卡奖彼此独立，即使持另一张也可无损测弹窗资格。',
        });
      }
    } else if (target.family === 'chase_southwest') {
      const openSwPersonal = cardsWithMeta.find(
        ({ card, cat }) => !card.closed && cat?.family === 'chase_southwest' && card.kind === 'personal'
      );
      const recentSw24 = cardsWithMeta.find(
        ({ card, cat }) =>
          cat?.family === 'chase_southwest' &&
          card.kind === 'personal' &&
          isWithinPastDays(card.openedDate, today, 730)
      );
      if (openSwPersonal) {
        messages.push({
          level: 'blocked',
          text: en
            ? `Currently holding an open Southwest personal card (${cardLabel(openSwPersonal.card)}) — cannot hold two SW personal cards simultaneously (pair 1 Personal + 1 Business for Companion Pass).`
            : `当前持有在用西南个人卡（${cardLabel(openSwPersonal.card)}），不可双持两张西南个人卡（冲伴飞票应搭配 1 个人 + 1 商卡）。`,
        });
      } else if (recentSw24) {
        messages.push({
          level: 'warn',
          text: en
            ? 'Opened a Southwest personal card within 24 months — subject to the 24-month Southwest personal SUB cooldown.'
            : '24 个月内开过西南个人卡，受同系列 24 个月开卡礼冷却限制。',
        });
      }
    } else if (target.family === 'chase_ihg') {
      const openIhgPersonal = cardsWithMeta.find(
        ({ card, cat }) => !card.closed && cat?.family === 'chase_ihg' && card.kind === 'personal'
      );
      const recentIhg24 = cardsWithMeta.find(
        ({ card, cat }) =>
          cat?.family === 'chase_ihg' &&
          card.kind === 'personal' &&
          isWithinPastDays(card.openedDate, today, 730)
      );
      if (openIhgPersonal) {
        messages.push({
          level: 'blocked',
          text: en
            ? `Currently holding a personal IHG card (${cardLabel(openIhgPersonal.card)}) — IHG Premier and Traveler personal cards block each other (IHG Business remains eligible!).`
            : `当前持有个人 IHG 卡（${cardLabel(openIhgPersonal.card)}），Premier 与 Traveler 个人卡彼此互斥无法再拿开卡礼（但可独立申 IHG 商业卡！）。`,
        });
      } else if (recentIhg24) {
        messages.push({
          level: 'warn',
          text: en
            ? 'Opened a personal IHG card within 24 months — subject to the 24-month personal IHG SUB cooldown (IHG Business is unaffected).'
            : '24 个月内开过个人 IHG 卡，受个人 IHG 系列 24 个月开卡礼冷却限制（IHG 商业卡不受影响）。',
        });
      }
    } else if (target.kind === 'personal' && target.family !== 'chase_marriott') {
      const sameOpen = cardsWithMeta.find(
        ({ card, cat }) => !card.closed && cat?.id === target.id && card.kind === 'personal'
      );
      const sameRecent24 = cardsWithMeta.find(
        ({ card, cat }) =>
          cat?.id === target.id &&
          card.kind === 'personal' &&
          isWithinPastDays(card.openedDate, today, 730)
      );
      if (sameOpen) {
        messages.push({
          level: 'blocked',
          text: en
            ? `Currently holding ${targetName} — cannot re-apply for the same product (downgrade/close first and ensure 24 months since last SUB).`
            : `当前正在持有同款 ${targetName}，不可直接重申拿开卡奖（需先降级/关卡且距上次奖励满 24 个月）。`,
        });
      } else if (sameRecent24) {
        messages.push({
          level: 'warn',
          text: en
            ? `Opened ${targetName} within the past 24 months — check the 24-month SUB cooldown since bonus receipt.`
            : `24 个月内开过同款 ${targetName}，留意同产品 24 个月开卡礼冷却限制。`,
        });
      } else if (target.family === 'chase_united' || target.family === 'chase_avios') {
        const openSibling = cardsWithMeta.find(
          ({ card, cat }) => !card.closed && cat?.family === target.family && cat?.id !== target.id
        );
        if (openSibling) {
          messages.push({
            level: 'ok',
            text: en
              ? `${targetName} is an independent product from ${cardLabel(openSibling.card)} — holding both and earning both SUBs is allowed.`
              : `${targetName} 与你持有的 ${cardLabel(openSibling.card)} 属于独立产品，开卡礼互不影响，可合法双持拿奖励。`,
          });
        }
      }
    }
  }

  // 2. Amex Checks
  if (target.issuer === 'Amex') {
    const isCharge = target.amexSlot === 'charge';
    const amexCards = profile.cards.filter((c) => c.issuer === 'Amex' && c.kind !== 'au');
    const openCredit = amexCards.filter((c) => !c.closed && !isAmexChargeCard(c));

    // 1/90 Same-Card Rule (Applies even to Charge Cards / NLL!)
    const sameAmexLast90 = cardsWithMeta.filter(
      ({ card, cat }) =>
        card.kind !== 'au' &&
        cat?.id === target.id &&
        isWithinPastDays(card.openedDate, today, 90)
    );
    if (sameAmexLast90.length >= 1) {
      const unlock91 = formatYmd(
        addDays(parseLocalDate(sameAmexLast90[0].card.openedDate), 91)
      );
      messages.push({
        level: 'blocked',
        text: en
          ? `Blocked by Amex 1/90 same-product rule (even NLL Biz Plat / Biz Gold / Aspire repeats must be spaced >90 days apart) — unlocks ${unlock91}.`
          : `触发 Amex 同款卡 1/90 防重铁律（即使 NLL 连刷商白/商金/Aspire 也必须间隔 >90 天），${unlock91} 解锁。`,
      });
    }

    if (!isCharge) {
      if (openCredit.length >= 5) {
        messages.push({
          level: 'blocked',
          text: en
            ? `Amex credit card slots full (${openCredit.length}/5) — close an existing Amex credit card (or call 877-399-3083 to swap a slot) before approval.`
            : `Amex 信用卡槽已满 (${openCredit.length}/5)，需先关掉一张旧 Amex 信用卡（或致电 877-399-3083 置换卡槽）才能批。`,
        });
      } else if (openCredit.length === 4) {
        messages.push({
          level: 'warn',
          text: en
            ? '4-slot gray cap alert: Holding 4 open Amex credit cards — some accounts are capped at 4 (if denied, call 877-399-3083 to close one & swap on the spot).'
            : '4 卡槽灰度预警：当前已有 4 张在用 Amex 信用卡，2026 部分账户硬上限已下调至 4 槽（若拒可打 877-399-3083 当场关一开一）。',
        });
      }
      const last5 = amexCards.filter(
        (c) => !isAmexChargeCard(c) && isWithinPastDays(c.openedDate, today, 5)
      );
      const last90 = amexCards.filter(
        (c) => !isAmexChargeCard(c) && isWithinPastDays(c.openedDate, today, 90)
      );
      if (last5.length >= 1) {
        const dt = formatYmd(addDays(parseLocalDate(last5[0].openedDate), 6));
        messages.push({
          level: 'blocked',
          text: en
            ? `Blocked by Amex 1/5 credit card cooldown — wait until ${dt}.`
            : `触发 Amex 信用卡 1/5 冷却，需等 ${dt}。`,
        });
      }
      if (last90.length >= 2) {
        const dt = formatYmd(addDays(parseLocalDate(last90[1].openedDate), 91));
        messages.push({
          level: 'blocked',
          text: en
            ? `Blocked by Amex 2/90 credit card rule — wait until ${dt}.`
            : `触发 Amex 信用卡 2/90 限制，需等 ${dt}。`,
        });
      }
    } else {
      const openPersonalCharge = amexCards.filter(
        (c) => !c.closed && c.kind === 'personal' && isAmexChargeCard(c)
      );
      const openBizCharge = amexCards.filter(
        (c) => !c.closed && c.kind === 'business' && isAmexChargeCard(c)
      );
      const openTotalCharge = openPersonalCharge.length + openBizCharge.length;

      if (openTotalCharge >= 10) {
        messages.push({
          level: 'warn',
          text: en
            ? `Shared 10-Charge cap alert: Personal and Business Charge cards share a 10-card total limit (currently ${openPersonalCharge.length}P + ${openBizCharge.length}B = ${openTotalCharge}/10) — close an older Charge card first.`
            : `Charge 共用 10 槽上限预警：个人与商业 Charge 卡合并共享 10 张总上限（当前已有个人 ${openPersonalCharge.length} + 商卡 ${openBizCharge.length} = ${openTotalCharge}/10），除极少数 NLL 破限外直申易拒，建议先关旧 Charge 卡。`,
        });
      } else if (target.kind === 'personal' && openPersonalCharge.length >= 5) {
        messages.push({
          level: 'warn',
          text: en
            ? `Personal Charge gray cap alert: Since Oct 2025, many accounts face a ~5 personal Charge card sub-cap (currently ${openPersonalCharge.length}/~5, shared pool ${openTotalCharge}/10, YMMV) — remaining slots still work for Business Charge.`
            : `个人签账卡灰度子上限预警：2025.10 起部分账户个人绿/金/白金收紧至 ~5 张（当前个人 ${openPersonalCharge.length}/~5，共用总槽 ${openTotalCharge}/10，YMMV），再申个人 Charge 易触发卡槽拒信（剩余槽位仍可申商业 Charge）。`,
        });
      } else if (sameAmexLast90.length === 0) {
        messages.push({
          level: 'ok',
          text: en
            ? `Charge card (shared pool ${openTotalCharge}/10, personal ${openPersonalCharge.length}/~5) — exempt from Amex's 5-credit-card cap, 1/5, and 2/90 rules.`
            : `该卡为 Charge 卡（当前共用总槽 ${openTotalCharge}/10，其中个人 ${openPersonalCharge.length}/~5），豁免 Amex 5 信用卡槽、1/5 与 2/90 限制。`,
        });
      }
    }

    // Amex Upward Family Ladders: MR (incl. Vanilla/Schwab/MS Plat unified rank 3), Delta Personal, Delta Biz, Blue Cash
    if (
      (target.family === 'amex_mr_charge' ||
        target.family === 'amex_delta' ||
        target.family === 'amex_delta_biz' ||
        target.family === 'amex_blue_cash') &&
      target.tierRank
    ) {
      const higherOrSameHeld = cardsWithMeta.filter(
        ({ card, cat }) =>
          card.kind !== 'au' &&
          cat?.family === target.family &&
          (cat?.tierRank ?? 0) >= target.tierRank!
      );
      if (higherOrSameHeld.length > 0) {
        const names = higherOrSameHeld.map((x) => cardLabel(x.card)).join(' / ');
        const isPlatCross =
          target.family === 'amex_mr_charge' &&
          target.tierRank === 3 &&
          higherOrSameHeld.some((x) => x.cat?.id !== target.id);
        messages.push({
          level: 'warn',
          text: isPlatCross
            ? en
              ? `Platinum family cross-restriction: Vanilla, Schwab, and Morgan Stanley Platinums share family language — prior ${names} usually blocks public SUBs (requires NLL).`
              : `白金家族互通限制：普白、嘉信白 (Schwab) 与大摩白 (MS) 已合并同组，曾持过 ${names} 申其他个人白金大概率无开卡奖（需 NLL）。`
            : en
            ? `Family ladder warning: History includes same- or higher-tier family card (${names}) — public links will likely pop up ineligible for SUB (requires NLL link).`
            : `家族阶梯预警：记录中已有同级或更高级同系卡（${names}），公开链接大概率弹窗无开卡奖（需 NLL 链接破限）。`,
        });
      }
    } else if (target.family !== 'amex_hilton' && target.family !== 'amex_marriott') {
      const heldSameEver = cardsWithMeta.find(
        ({ card, cat }) => card.kind !== 'au' && cat?.id === target.id
      );
      if (heldSameEver && sameAmexLast90.length === 0) {
        messages.push({
          level: 'warn',
          text: en
            ? 'Previously held this exact Amex product (public links enforce once-per-lifetime language; use an NLL offer to earn another SUB).'
            : '记录中已持过同款 Amex 卡（公开链接受 Lifetime 限制，重申需用 NLL 链接）。',
        });
      }
    }

    if (target.family === 'amex_hilton') {
      const heldSame = cardsWithMeta.find(
        ({ card, cat }) => card.kind !== 'au' && cat?.id === target.id
      );
      if (heldSame && sameAmexLast90.length === 0) {
        messages.push({
          level: 'warn',
          text: en
            ? 'Previously held this Hilton card (public links enforce Lifetime language; requires an NLL link for repeat SUBs).'
            : '记录中已持过同款 Hilton 卡（公开链接受 Lifetime 限制，多持/重申需用 NLL 链接）。',
        });
      } else if (!heldSame) {
        messages.push({
          level: 'ok',
          text: en
            ? 'Hilton cards do not enforce bottom-up tier ordering — you can earn each Hilton SUB in any order.'
            : 'Hilton 系列不受 Amex 由低到高阶梯锁死，可任意顺序拿开卡奖。',
        });
      }
    }
  }

  // 3. Cross-Issuer Marriott 30d / 90d / 24m Matrix (Chase x Amex)
  if (target.family === 'chase_marriott' || target.family === 'amex_marriott') {
    const marriottHistory = cardsWithMeta.filter(
      ({ card, cat }) =>
        card.kind !== 'au' &&
        (cat?.family === 'chase_marriott' ||
          cat?.family === 'chase_ritz' ||
          cat?.family === 'amex_marriott' ||
          /marriott|bonvoy|boundless|bountiful|bold|brilliant|bevy|spg|ritz|栗子|大聪明|万豪/i.test(
            card.name
          ))
    );

    if (target.family === 'chase_marriott') {
      const openChaseMarriottOrRitz = marriottHistory.filter(
        ({ card }) => !card.closed && card.issuer === 'Chase'
      );
      const openLegacyAmex95 = marriottHistory.filter(
        ({ card, cat }) =>
          !card.closed &&
          (cat?.id === 'amex-marriott-legacy' ||
            (card.issuer === 'Amex' && /spg|老版|95/.test(card.name.toLowerCase())))
      );
      const recentAmex90 = marriottHistory.filter(
        ({ card }) => card.issuer === 'Amex' && isWithinPastDays(card.openedDate, today, 90)
      );
      const recent24m = marriottHistory.filter(({ card }) =>
        isWithinPastDays(card.openedDate, today, 730)
      );
      const olderOpenAmexMarriott = marriottHistory.filter(
        ({ card, cat }) =>
          !card.closed &&
          card.issuer === 'Amex' &&
          cat?.id !== 'amex-marriott-legacy' &&
          !isWithinPastDays(card.openedDate, today, 730)
      );

      if (openChaseMarriottOrRitz.length > 0) {
        messages.push({
          level: 'blocked',
          text: en
            ? `Currently holding an open Chase Marriott / Ritz card (${cardLabel(openChaseMarriottOrRitz[0].card)}) — ineligible for a new Chase Marriott SUB.`
            : `当前持有在用 Chase 万豪/栗子卡（${cardLabel(openChaseMarriottOrRitz[0].card)}），无法再拿 Chase 万豪开卡礼。`,
        });
      }
      if (openLegacyAmex95.length > 0) {
        messages.push({
          level: 'blocked',
          text: en
            ? `30-day Marriott conflict: Holding ${cardLabel(openLegacyAmex95[0].card)} ($95 legacy Amex Marriott permanently blocks Boundless SUB while open — must close or upgrade to Brilliant 30+ days prior).`
            : `30 天互斥红线：当前持有 ${cardLabel(openLegacyAmex95[0].card)}（老版 $95 Amex 万豪在用期间永久锁死 Boundless 开卡礼，需关卡/升大聪明满 30 天）。`,
        });
      }
      if (recentAmex90.length > 0) {
        const unlock91 = formatYmd(addDays(parseLocalDate(recentAmex90[0].card.openedDate), 91));
        messages.push({
          level: 'blocked',
          text: en
            ? `90-day cross-issuer Marriott rule: Amex Marriott opened <90 days ago (wait until day 91 on ${unlock91}, before the Amex SUB posts, to double-dip).`
            : `90 天跨行互斥：距 Amex 万豪获批未满 90 天（双吃微操需等到第 91 天 ${unlock91}、且对方开卡礼未入账前申请）。`,
        });
      } else if (recent24m.length > 0) {
        messages.push({
          level: 'warn',
          text: en
            ? `Opened ${cardLabel(recent24m[0].card)} within 24 months: Receiving a Marriott welcome/upgrade bonus in the past 24m blocks the Chase Marriott SUB.`
            : `24 个月内开过 ${cardLabel(recent24m[0].card)}：若 24 个月内拿过其开卡/升级礼，将无法获得 Chase 万豪开卡礼。`,
        });
      } else if (olderOpenAmexMarriott.length > 0 && openLegacyAmex95.length === 0) {
        messages.push({
          level: 'ok',
          text: en
            ? `Holding ${cardLabel(olderOpenAmexMarriott[0].card)} (>24m old) does NOT block Boundless (can upgrade Boundless → Ritz after 1 yr with $10k+ CL).`
            : `已持满 24 个月以上的 ${cardLabel(olderOpenAmexMarriott[0].card)} 不阻碍新申 Boundless（满 1 年且额度 ≥$10k 可升栗子达成双持）。`,
        });
      }
    }

    if (target.family === 'amex_marriott') {
      const isActiveOrClosedWithin30d = (card: UserCard) =>
        !card.closed ||
        (Boolean(card.closedDate) && isWithinPastDays(card.closedDate!, today, 30));

      const openChaseNonRitz = marriottHistory.filter(
        ({ card, cat }) =>
          isActiveOrClosedWithin30d(card) &&
          card.issuer === 'Chase' &&
          cat?.family !== 'chase_ritz' &&
          !/ritz|栗子|丽思/i.test(card.name)
      );
      const openChaseRitz = marriottHistory.filter(
        ({ card, cat }) =>
          isActiveOrClosedWithin30d(card) &&
          card.issuer === 'Chase' &&
          (cat?.family === 'chase_ritz' || /ritz|栗子|丽思/i.test(card.name))
      );
      const recentChase90 = marriottHistory.filter(
        ({ card }) => card.issuer === 'Chase' && isWithinPastDays(card.openedDate, today, 90)
      );
      const recentChase24m = marriottHistory.filter(
        ({ card }) => card.issuer === 'Chase' && isWithinPastDays(card.openedDate, today, 730)
      );

      if (target.id === 'amex-marriott-biz') {
        if (openChaseNonRitz.length > 0) {
          messages.push({
            level: 'blocked',
            text: en
              ? `Marriott 30-day block: Currently holding ${cardLabel(openChaseNonRitz[0].card)} (or closed/PC'd <30 days ago) blocks the Amex Marriott Business SUB (wait 30+ days after upgrading Boundless to Ritz).`
              : `万豪互斥红线：当前正在持有 ${cardLabel(openChaseNonRitz[0].card)}（或关/升转卡未满 30 天），直申万豪商卡无开卡礼（若刚升栗子需满 30 天后再申）。`,
          });
        } else if (openChaseRitz.length > 0 && recentChase24m.length === 0) {
          messages.push({
            level: 'ok',
            text: en
              ? 'Holding Chase Ritz-Carlton does NOT block the Amex Marriott Business SUB — and stacks 15 Personal + 15 Business = 30 Elite Night Credits!'
              : '持有栗子卡 (Ritz) 不阻碍拿 Amex 万豪商卡开卡礼，且可实现个人 15 + 商卡 15 = 30 定级房晚叠加！',
          });
        }
      } else if (openChaseNonRitz.length > 0 || openChaseRitz.length > 0) {
        const blocker = cardLabel((openChaseRitz[0] ?? openChaseNonRitz[0]).card);
        messages.push({
          level: 'blocked',
          text: en
            ? `Marriott conflict: Holding ${blocker} (or closed/PC'd within 30 days) blocks the ${targetName} SUB!`
            : `万豪互斥红线：当前正在持有 ${blocker}（持有栗子/Chase 万豪个人卡或关/降未满 30 天），直申 ${targetName} 无开卡礼！`,
        });
      }

      if (recentChase90.length > 0) {
        messages.push({
          level: 'blocked',
          text: en
            ? 'Chase Marriott card opened <90 days ago — blocked by 90-day cross-issuer Marriott rule.'
            : '距 Chase 万豪卡获批未满 90 天，触发跨行 90 天互斥。',
        });
      } else if (recentChase24m.length > 0) {
        messages.push({
          level: 'warn',
          text: en
            ? `Opened ${cardLabel(recentChase24m[0].card)} within 24 months — earning its SUB/upgrade bonus in the past 24m triggers Amex pop-up ineligibility.`
            : `24 个月内开过 ${cardLabel(recentChase24m[0].card)}，若 24 个月内拿过其开卡/升级礼将触发弹窗互斥。`,
        });
      }

      if (target.id === 'amex-bevy') {
        const heldBrilliant = marriottHistory.find(({ cat }) => cat?.id === 'amex-brilliant');
        if (heldBrilliant) {
          messages.push({
            level: 'warn',
            text: en
              ? 'Previously held Marriott Brilliant — Amex tier rules block the SUB on lower-tier Bevy.'
              : '已持过大聪明 Brilliant，按阶梯规则再申低一档 Bevy 无开卡奖。',
          });
        }
      }
    }
  }

  // 4. Citi Checks (incl. Custom Cash 1-direct-app limit & Strata Elite/Premier HP/velocity wall & 4506-C)
  if (target.issuer === 'Citi') {
    const citiRule = evalResult.rules.find((r) => r.issuer === 'Citi');
    const p6m = profile.cards.filter(
      (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 183)
    ).length;
    const p12m = profile.cards.filter(
      (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 365)
    ).length;

    if (target.kind === 'personal' && citiRule?.status === 'blocked') {
      messages.push({ level: 'blocked', text: citiRule.details.join(joinSep) });
    }
    if (target.id === 'citi-custom-cash') {
      const openCcc = cardsWithMeta.find(
        ({ card, cat }) => !card.closed && card.kind === 'personal' && cat?.id === 'citi-custom-cash'
      );
      if (openCcc) {
        messages.push({
          level: 'blocked',
          text: en
            ? 'Custom Cash direct-app limit: Citi allows only 1 active Custom Cash via direct application — obtain a 2nd/3rd copy via Product Change from a 1yr+ Strata or Double Cash.'
            : 'Custom Cash 直申限制：每人仅限直接网申 1 张 Custom Cash；想多持第 2/3 张只能用满 1 年的 Strata / Double Cash 转卡获得。',
        });
      }
    }
    if (target.kind === 'business') {
      const hpSnapTarget = computeBureauHpSnapshot(profile, today);
      const citiPersonalT = profile.cards.filter((c) => c.issuer === 'Citi' && c.kind === 'personal');
      const citiBizT = profile.cards.filter((c) => c.issuer === 'Citi' && c.kind === 'business');
      const citiBizDates95 = collectCitiApplicationDates(
        citiPersonalT,
        citiBizT,
        hpSnapTarget.activeHardPulls
      ).bizDates.filter((d) => isWithinPastDays(d, today, 95));
      if (citiBizDates95.length >= 1) {
        const dt = formatYmd(addDays(parseLocalDate(citiBizDates95[0]), 96));
        messages.push({
          level: 'blocked',
          text: en
            ? `Blocked by Citi Business 1/95 rule — eligible on ${dt}.`
            : `触发 Citi 商业卡 1/95 限制，需等到 ${dt}。`,
        });
      }
    }
    if (target.family === 'citi_strata') {
      const hpSnapTarget = computeBureauHpSnapshot(profile, today);
      const isTotalTarget = hpSnapTarget.mode === 'total';
      const citiPrimaryT = getBureauAdvice(profile.state, 'Citi', lang).primary;
      const maxHp6mT = !hpSnapTarget.hasAnyHpInput
        ? 0
        : isTotalTarget
        ? hpSnapTarget.total6m
        : Math.max(...citiPrimaryT.map((b) => hpSnapTarget.hp6m[b]));
      const recent7dT =
        hpSnapTarget.hasAnyHpInput &&
        (isTotalTarget
          ? hpSnapTarget.totalDated7d >= 1
          : citiPrimaryT.some((b) => hpSnapTarget.dated7d[b] >= 1));

      if (p6m >= 2 || p12m >= 4 || maxHp6mT >= 2 || recent7dT) {
        const hpPhraseEn = isTotalTarget
          ? `${maxHp6mT} total HPs in 6m`
          : `${citiPrimaryT.join('/')} has ${maxHp6mT} HPs in 6m`;
        const hpPhraseZh = isTotalTarget
          ? `近半年共 ${maxHp6mT} HP`
          : `主拉局 ${citiPrimaryT.join('/')} 近半年 ${maxHp6mT} HP`;
        messages.push({
          level: 'warn',
          text:
            hpSnapTarget.hasAnyHpInput && (maxHp6mT >= 2 || recent7dT)
              ? en
                ? `High HP-waste risk: Citi Strata strictly penalizes recent inquiries (${hpPhraseEn}${recent7dT ? ', incl. <7d HP' : ''}; accounts ${p6m}/6m · ${p12m}/12m) with minimal Recon recourse.`
                : `送 HP 高危预警：Strata 系列对近期查询极严苛（${hpPhraseZh}${recent7dT ? '，且近 7 天有新 HP' : ''}；新户 ${p6m}/6 · ${p12m}/12），秒拒率极高且 Recon 几乎无法翻盘。`
              : en
              ? `High HP-waste risk: Citi Strata underwriting penalizes recent velocity (${p6m}/6m · ${p12m}/12m) with high auto-denial odds and minimal Recon recourse.`
              : `送 HP 高危预警：Strata 系列对近期新户/HP 极严苛（当前 ${p6m}/6 · ${p12m}/12），秒拒率极高且 Recon 几乎无法翻盘。`,
        });
      }
      if (target.id === 'citi-strata-elite') {
        messages.push({
          level: 'warn',
          text: en
            ? 'Strata Elite note: High stated income can trigger an IRS Form 4506-C tax transcript check — ensure stated income matches filed returns.'
            : 'Strata Elite 提醒：高收入填报较易触发 IRS 4506-C 税表核查，确保填报收入与报税单可印证。',
        });
      }
      const heldSame = cardsWithMeta.find(
        ({ card, cat }) => card.kind !== 'au' && cat?.id === target.id
      );
      if (heldSame) {
        messages.push({
          level: 'warn',
          text: en
            ? 'Citi Strata now uses per-product Lifetime bonus language (replacing the old 48m rule) with an online eligibility pop-up.'
            : 'Citi Strata 系列已采用同产品 Lifetime 限制（取代旧 48 个月），网申会有弹窗提示有无奖励。',
        });
      }
    }
    if (target.family === 'citi_aa') {
      const recentSame48 = cardsWithMeta.find(
        ({ card, cat }) =>
          card.kind !== 'au' &&
          cat?.id === target.id &&
          isWithinPastDays(card.openedDate, today, 1461)
      );
      if (recentSame48) {
        messages.push({
          level: 'warn',
          text: en
            ? 'Opened this Citi AAdvantage card within 48 months (check terms if migrated from Aviator Red) — subject to 48-month SUB cooldown.'
            : '48 个月内开过同款 Citi AA 卡（含原红飞自动转卡需留意条款），受 48 个月开卡奖冷却限制。',
        });
      }
    }
  }

  // 5. BoA Checks (Personal vs Business + Atmos Family + Heavy Brick Threshold)
  if (target.issuer === 'BoA' && target.kind === 'personal') {
    const boaRule = evalResult.rules.find((r) => r.issuer === 'BoA');
    const allPersonal12m = profile.cards.filter(
      (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 365)
    ).length;
    const openBoaPersonalCount = profile.cards.filter(
      (c) => !c.closed && c.issuer === 'BoA' && c.kind === 'personal'
    ).length;

    if (targetShutdown?.phase === 'active_ban') {
      // Shutdown block already surfaced at top
    } else if (boaRule?.status === 'blocked') {
      messages.push({ level: 'blocked', text: boaRule.details.join(joinSep) });
    } else if (allPersonal12m >= 3 || openBoaPersonalCount >= 4) {
      messages.push({
        level: 'warn',
        text: en
          ? `High denial risk: ${allPersonal12m} new personal cards in 12m and ${openBoaPersonalCount} open BoA personal cards often triggers "Too many recent accounts" without $20k–$50k+ Preferred Rewards deposits or CL-shift Recon.`
          : `高拒率预警：近一年外行新卡已达 ${allPersonal12m} 张且在用 BoA 个人卡 ${openBoaPersonalCount} 张，少砖/普通 Checking 极易因 Too many recent accounts 被拒（通常需 20k~50k+ Preferred Rewards 厚砖或关旧卡 Recon）。`,
      });
    }

    const sameOpen = cardsWithMeta.find(
      ({ card, cat }) => !card.closed && card.kind === 'personal' && cat?.id === target.id
    );
    const sameBoa24m = cardsWithMeta.find(
      ({ card, cat }) =>
        card.kind === 'personal' &&
        cat?.id === target.id &&
        (isWithinPastDays(card.openedDate, today, 730) ||
          (Boolean(card.closedDate) && isWithinPastDays(card.closedDate!, today, 730)))
    );

    if (sameOpen && target.family === 'boa_atmos') {
      messages.push({
        level: 'blocked',
        text: en
          ? `24-month same-card block: Currently holding ${cardLabel(sameOpen.card)} — cannot apply for a duplicate Atmos personal card.`
          : `24 个月同卡死线：当前正在持有 ${cardLabel(sameOpen.card)}，不可重复新申同款 Atmos 个人卡。`,
      });
    } else if (sameBoa24m) {
      messages.push({
        level: 'warn',
        text:
          target.id === 'boa-123'
            ? en
              ? 'BoA 24-month same-card rule: Currently holding or opened vanilla BoA 123 within 24m blocks direct apps — apply for an Affiliate 123 (e.g., Komen / Alumni) or PC an older BoA card instead.'
              : 'BoA 24 个月同卡限制：已持有或 24 个月内开过原版 123 直申会被拒；泥潭解法是申联名马甲版（如 Komen / 校友 123）或由老卡转卡多持。'
            : en
            ? 'BoA 24-month same-card rule: Currently holding or closed this exact card within 24 months carries high auto-denial odds.'
            : 'BoA 24 个月同卡限制：正在持有或 24 个月内关过同款卡，重申极易秒拒。',
      });
    }

    if (target.family === 'boa_atmos' && !sameOpen) {
      const siblingAtmosRecent = cardsWithMeta.find(
        ({ card, cat }) =>
          card.kind === 'personal' &&
          cat?.family === 'boa_atmos' &&
          cat?.id !== target.id &&
          isWithinPastDays(card.openedDate, today, 730)
      );
      if (siblingAtmosRecent) {
        messages.push({
          level: 'warn',
          text: en
            ? `Atmos sibling spacing alert: Opened ${cardLabel(siblingAtmosRecent.card)} within 24m — many DPs report denials citing a recent Alaska/Atmos card when applying for both Summit & Ascent within a year (strong deposits needed for Recon).`
            : `Atmos 同系连开限制：近 24 个月内已开过 ${cardLabel(siblingAtmosRecent.card)}，泥潭大量 DP 反馈一年内连申 Summit 与 Ascent 易被客服以“近期已开过同系 Alaska/Atmos 卡”拒批（需厚砖强推 Recon）。`,
        });
      }
    }
  } else if (target.issuer === 'BoA' && target.kind === 'business') {
    const boaBiz60d = profile.cards.filter(
      (c) => c.issuer === 'BoA' && c.kind === 'business' && isWithinPastDays(c.openedDate, today, 61)
    );
    if (boaBiz60d.length >= 2) {
      messages.push({
        level: 'warn',
        text: en
          ? `BoA business cards bypass personal 2/3/4, but ${boaBiz60d.length} BoA business approvals in 60 days may trigger manual review or deposit/financial verification.`
          : `BoA 商卡虽不受个人 2/3/4 限制，但近 60 天内你已连下 ${boaBiz60d.length} 张 BoA 商卡，短期再申易触发人工审核或要求补存款/税表。`,
      });
    } else {
      messages.push({
        level: 'ok',
        text: en
          ? 'BoA business cards use a separate commercial underwriting channel and are exempt from personal 2/3/4 and 3/12 (7/12) caps.'
          : 'BoA 商业卡走独立审核通道，不受个人卡 2/3/4 与 3/12 (7/12) 额度限制。',
      });
    }
  }

  // 6. Capital One Checks (1/6 + Too many revolving accounts + 48-month Venture upward ladder)
  if (target.issuer === 'CapitalOne') {
    const c1Rule = evalResult.rules.find((r) => r.issuer === 'CapitalOne');
    if (targetShutdown?.phase === 'active_ban') {
      // Shutdown block already surfaced at top
    } else if (c1Rule?.status === 'blocked') {
      messages.push({ level: 'blocked', text: c1Rule.details.join(joinSep) });
    } else if (c1Rule?.status === 'warn') {
      messages.push({ level: 'warn', text: c1Rule.details[0] });
    }
    if (target.family === 'c1_venture' && target.tierRank) {
      const higherOrSameVenture48 = cardsWithMeta.filter(
        ({ card, cat }) =>
          card.kind === 'personal' &&
          cat?.family === 'c1_venture' &&
          (cat?.tierRank ?? 0) >= target.tierRank! &&
          isWithinPastDays(card.openedDate, today, 1461)
      );
      if (higherOrSameVenture48.length > 0) {
        messages.push({
          level: 'warn',
          text: en
            ? `Capital One 48-month upward Venture ladder: Opened ${cardLabel(higherOrSameVenture48[0].card)} within 48m — applying for same- or lower-tier ${targetName} forfeits the SUB (moving up toward Venture X is unaffected).`
            : `C1 Venture 48 个月向上阶梯规则：近 48 个月内开过 ${cardLabel(higherOrSameVenture48[0].card)}，向下或同级申 ${targetName} 无开卡奖励（由低向高申 VX 则不受影响）。`,
        });
      }
    }
  }

  // 7. Wells Fargo (1/6 hard rule + implicit >=6/24 multi-card rejection wall)
  if (target.issuer === 'WellsFargo' && target.kind === 'personal') {
    const wf6m = profile.cards.filter(
      (c) => c.issuer === 'WellsFargo' && c.kind === 'personal' && isWithinPastDays(c.openedDate, today, 183)
    );
    if (wf6m.length >= 1) {
      const dt = formatYmd(addDays(parseLocalDate(wf6m[0].openedDate), 184));
      messages.push({
        level: 'blocked',
        text: en
          ? `Blocked by Wells Fargo 1/6 rule (1 WF card per 6 months) — unlocks ${dt}.`
          : `触发 Wells Fargo 半年 1 卡限制 (1/6)，预计 ${dt} 解锁。`,
      });
    } else if (evalResult.count524 >= 6) {
      messages.push({
        level: 'warn',
        text: en
          ? `Implicit 6/24 denial warning: At ${evalResult.count524} new accounts in 24m, WF frequently auto-denies without strong WF deposits, and Recon rarely overturns.`
          : `隐性 6/24 拒卡预警：当前 24 个月新户达 ${evalResult.count524} 张，泥潭大量 DP 反馈高 N/24 无厚砖直冲 WF 极易秒拒且无人工 Recon 翻盘。`,
      });
    }
  }

  // 8. U.S. Bank (0/6 & 1/12), Barclays (6/24 + active spend), Discover (2-card cap & 12m first card), Bilt 2.0 (Cardless address trap)
  if (target.issuer === 'USBank') {
    const usbRule = evalResult.rules.find((r) => r.issuer === 'USBank');
    if (
      targetShutdown?.phase !== 'active_ban' &&
      (usbRule?.status === 'warn' || usbRule?.status === 'blocked')
    ) {
      messages.push({
        level: 'warn',
        text: en
          ? `${usbRule.details[0]}; also verify SageStream and ARS are unfrozen before applying.`
          : `${usbRule.details[0]}；申前务必确认 SageStream / ARS 未冻结。`,
      });
    }
  }
  if (target.issuer === 'Barclays') {
    const openBarclays = profile.cards.filter(
      (c) => !c.closed && c.issuer === 'Barclays' && c.kind !== 'au'
    );
    if (evalResult.count524 >= 6) {
      messages.push({
        level: 'warn',
        text: en
          ? `${evalResult.count524} new accounts in 24m exceeds Barclays' soft 6/24 guideline — prepare to call 866-408-4064 Recon and shift credit limits.`
          : `当前 24 个月新户 ${evalResult.count524} 张（超过 Barclays 偏好的 6/24，可能需致电 866-408-4064 挪额度 Recon）。`,
      });
    }
    if (openBarclays.length > 0) {
      messages.push({
        level: 'warn',
        text: en
          ? 'Sock-drawer spend reminder: You already hold an open Barclays card — if it has $0 recent spend, Barclays often denies new apps for underutilized existing credit (put a few purchases on it first).'
          : '刷卡活跃度提醒：你名下已有在用 Barclays 卡，若长期放抽屉 0 消费，Barclays 极易以“未充分利用现有授信”拒批新卡（申前建议先刷几笔）。',
      });
    }
  }
  if (target.issuer === 'Discover' && target.kind === 'personal') {
    const openDiscover = profile.cards.filter(
      (c) => !c.closed && c.issuer === 'Discover' && c.kind === 'personal'
    );
    const recentDiscover12m = openDiscover.filter((c) =>
      isWithinPastDays(c.openedDate, today, 365)
    );
    if (openDiscover.length >= 2) {
      messages.push({
        level: 'blocked',
        text: en
          ? 'Discover 2-card max cap: You can hold at most 2 open Discover personal cards concurrently.'
          : 'Discover 持卡上限铁律：每人最多同时持有 2 张在用 Discover 个人卡。',
      });
    } else if (recentDiscover12m.length >= 1) {
      const dt = formatYmd(addDays(parseLocalDate(recentDiscover12m[0].openedDate), 366));
      messages.push({
        level: 'blocked',
        text: en
          ? `Discover 12-month seasoning rule: Your first Discover card must be open 12 full months before applying for a 2nd (unlocks ${dt}).`
          : `Discover 首卡满年铁律：第一张 Discover 必须开满 12 个月后才能申请第 2 张（预计 ${dt} 解锁）。`,
      });
    }
  }
  if (target.issuer === 'Bilt') {
    messages.push({
      level: 'warn',
      text: en
        ? 'Cardless address check: Street abbreviations and Apt/Unit formatting must match Experian character-for-character to avoid a 45-day ID verification lockout; Bilt 1.0 → 2.0 also counts as 1 slot toward 5/24.'
        : 'Cardless 地址防坑：网申街道缩写与 Apt/Unit 格式务必与 Experian 信报逐字一致，否则易卡身份验证死锁 45 天；1.0 转 2.0 亦会占用 1 个 5/24 名额。',
    });
  }

  const hasHardBlock = messages.some((m) => m.level === 'blocked');
  if (targetShutdown?.phase === 'active_ban') {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].level === 'ok') messages.splice(i, 1);
    }
  }

  // 9. Strategic Next-Step 5/24 Chain-Reaction Insight (When sitting at 4/24 or applying for Biz!)
  if (!hasHardBlock) {
    if (
      target.reportsToPersonal &&
      evalResult.count524 === 4 &&
      target.issuer !== 'Chase' &&
      evalResult.shutdowns.Chase?.phase !== 'active_ban'
    ) {
      messages.push({
        level: 'warn',
        text: en
          ? 'Sequencing tip: You are at 4/24! Approving this card will push you to 5/24 and lock out Chase — grab any desired Chase cards before applying here.'
          : '顺序提醒：你目前正处 4/24 黄金位！此卡获批上信报后将满 5/24 锁死 Chase；若近期还有想申的 Chase 卡，建议先申 Chase 再申此卡。',
      });
    } else if (!target.reportsToPersonal && evalResult.count524 <= 4) {
      messages.push({
        level: 'ok',
        text: en
          ? `5/24 friendly: This business card does not report to personal bureaus — your 5/24 count stays at ${evalResult.count524}/24.`
          : `卡槽优势：该商业卡不上个人信报，获批后你的 5/24 仍保持 ${evalResult.count524}/24。`,
      });
    } else if (target.reportsToPersonal && target.kind === 'business') {
      messages.push({
        level: 'warn',
        text: en
          ? 'Personal-reporting business card alert: This business card reports to personal bureaus and WILL add +1 to your Chase 5/24 count!'
          : '罕见商卡预警：该商业卡会上报个人信报，获批后将占用 1 个 Chase 5/24 名额！',
      });
    }
  }

  if (messages.length === 0) {
    messages.push({
      level: 'ok',
      text: en
        ? 'No issuer velocity blocks or family conflicts triggered — check your state bureau pull notes below before applying.'
        : '未触发本行频次红线与同家族互斥规则，可结合下方本州信用局建议申请。',
    });
  }

  const verdict: RuleStatus = hasHardBlock
    ? 'blocked'
    : messages.some((m) => m.level === 'warn')
    ? 'warn'
    : 'ok';

  const headline =
    verdict === 'blocked'
      ? en
        ? 'Hard Rule Block Detected'
        : '存在硬性拦截红线'
      : verdict === 'warn'
      ? en
        ? 'Eligible · Check Pop-Up / Sequencing Notes'
        : '可尝试 · 留意弹窗或顺序提示'
      : en
      ? 'All Clear · Meets Rules'
      : '规则绿灯 · 符合申请条件';

  return { target, verdict, headline, messages };
}

function getRefundRuleNote(issuer: IssuerId, lang: Language = 'zh'): string {
  const en = lang === 'en';
  switch (issuer) {
    case 'Amex':
      return en
        ? 'Keep open 365+ days before closing/downgrading (avoid clawbacks; accepting a Retention Offer requires keeping 12 more months). Full AF refund if closed within 30d of billing; prorated refund on downgrades.'
        : '满 365 天方可动卡（忌刚撸完新报销秒关防 Clawback；接 Retention 须再留 12 个月，间隔 13 个月可再化缘）；账单后 30 天内关卡全退，降级按比例退';
    case 'Chase':
      return en
        ? 'Full AF refund if downgraded or closed within 41 days of AF statement date (prorated thereafter; product changes do not create a new 5/24 account).'
        : '年费账单日后 41 天内降级或关卡全退年费（超期按比例退；转卡不产生新账户不加 5/24）';
    case 'Citi':
      return en
        ? 'Citi PCs process slowly! Full AF refund within 37 days of statement — initiate downgrade right after AF posts to avoid billing delays.'
        : '渣 IT 转卡生效慢！虽账单后 37 天内退，建议满周年出年费前后尽早处理防拖延反撸';
    case 'BoA':
      return en
        ? 'Full AF refund when closed or downgraded to a $0 AF card within 30 days after the fee posts.'
        : '年费入账后 30 天内关卡或转无年费卡可全额退年费';
    case 'CapitalOne':
      return en
        ? 'Full AF refund if closed within 30 days of posting; check online Upgrade Offers link for self-service downgrades.'
        : '年费出账 30 天内关卡全退；降级请查网银内 Upgrade Offer 自助链接';
    default:
      return en
        ? 'Contact customer service within 30 days after the anniversary AF posts to downgrade or close.'
        : '满周年且年费账单出账 30 天内联系客服降级或关卡';
  }
}

function getRefundWindowDays(issuer: IssuerId): number {
  if (issuer === 'Chase') return 41;
  if (issuer === 'Citi') return 37;
  return 30;
}

export function computeAnnualFeeTimeline(
  cards: UserCard[],
  today = new Date(),
  lang: Language = 'zh'
): AnnualFeeItem[] {
  const activeFeeCards = cards.filter((c) => isCardOpenAt(c, today) && c.annualFee > 0);

  const items: AnnualFeeItem[] = activeFeeCards.map((card) => {
    const opened = parseLocalDate(card.openedDate);
    const windowDays = getRefundWindowDays(card.issuer);
    let annivYear = Math.max(opened.getFullYear() + 1, today.getFullYear());
    let anniv = new Date(annivYear, opened.getMonth(), opened.getDate());

    if (diffDays(anniv, today) > windowDays) {
      annivYear += 1;
      anniv = new Date(annivYear, opened.getMonth(), opened.getDate());
    }

    const daysFromToday = diffDays(today, anniv);
    const refundEnd = addDays(anniv, windowDays);

    return {
      card,
      anniversaryDate: formatYmd(anniv),
      refundWindowEnd: formatYmd(refundEnd),
      daysFromToday,
      isFirstYear: annivYear === opened.getFullYear() + 1,
      refundRuleNote: getRefundRuleNote(card.issuer, lang),
    };
  });

  return items.sort((a, b) => a.daysFromToday - b.daysFromToday);
}

function detectExplicitBrandIssuer(lower: string): IssuerId | null {
  if (/\bchase\b|jpmcb/.test(lower)) return 'Chase';
  if (/\bamex\b|american express/.test(lower)) return 'Amex';
  if (/\bciti\b|citicards|cbna/.test(lower)) return 'Citi';
  if (/\bboa\b|bank of america|bk of amer|\batmos\b/.test(lower)) return 'BoA';
  if (/capital one|cap one|\bc1\b/.test(lower)) return 'CapitalOne';
  if (/u\.?s\.?\s*bank/.test(lower)) return 'USBank';
  if (/\bbilt\b|cardless/.test(lower)) return 'Bilt';
  if (/wells fargo|wfbna|\bwf\b/.test(lower)) return 'WellsFargo';
  if (/barclays?/.test(lower)) return 'Barclays';
  if (/\bdiscover\b/.test(lower)) return 'Discover';
  return null;
}

export function inferIssuerFromName(rawName: string): IssuerId {
  const lower = rawName.toLowerCase().replace(/[™®©]/g, '');
  const explicit = detectExplicitBrandIssuer(lower);
  if (explicit) return explicit;

  if (
    /sapphire|freedom|ink|hyatt|ihg|aeroplan|united|southwest|ritz|boundless|bountiful|british airways|iberia|aer lingus|instacart|doordash|蓝宝石|栗子/.test(
      lower
    )
  )
    return 'Chase';
  if (
    /platinum|schwab|morgan stanley|hilton|aspire|surpass|brilliant|bevy|blue cash|everyday|delta|plum|商白|商金|商绿|嘉信白|大摩白|大聪明|水钻/.test(
      lower
    )
  )
    return 'Amex';
  if (/strata|custom cash|double cash|aadvantage|mile\s*up|rewards\+|globe|costco/.test(lower))
    return 'Citi';
  if (/customized cash|travel rewards|alaska|premium rewards|komen/.test(lower)) return 'BoA';
  if (/venture|savor|quicksilver|spark/.test(lower)) return 'CapitalOne';
  if (/altitude|\buar\b|smartly|cash\+|kroger|ralphs|harris teeter|shopper cash/.test(lower))
    return 'USBank';
  if (/obsidian|palladium/.test(lower)) return 'Bilt';
  if (/autograph|active cash|choice privileges|one key|signify/.test(lower)) return 'WellsFargo';
  if (/aviator|红飞|wyndham|hawaiian|hawaii|jetblue/.test(lower)) return 'Barclays';
  return 'Other';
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

function extractDateFromLine(line: string): { ymd: string; matchedText: string } | null {
  let m = line.match(/(\d{4})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号]?)?/);
  if (m) {
    const y = Number(m[1]);
    const mo = String(Math.min(12, Math.max(1, Number(m[2])))).padStart(2, '0');
    const d = String(Math.min(31, Math.max(1, Number(m[3] || 1)))).padStart(2, '0');
    if (y >= 2000 && y <= 2100) return { ymd: `${y}-${mo}-${d}`, matchedText: m[0] };
  }

  m = line.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})\b/i
  );
  if (m) {
    const moNum = EN_MONTHS[m[1].toLowerCase().replace('.', '')];
    const d = String(Math.min(31, Math.max(1, Number(m[2] || 1)))).padStart(2, '0');
    const y = Number(m[3]);
    if (moNum && y >= 2000 && y <= 2100) {
      const mo = String(moNum).padStart(2, '0');
      return { ymd: `${y}-${mo}-${d}`, matchedText: m[0] };
    }
  }

  m = line.match(/\b(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?\b/);
  if (m) {
    const y = Number(m[1]);
    const mo = String(Math.min(12, Math.max(1, Number(m[2])))).padStart(2, '0');
    const d = String(Math.min(31, Math.max(1, Number(m[3] || 1)))).padStart(2, '0');
    if (y >= 2000 && y <= 2100) return { ymd: `${y}-${mo}-${d}`, matchedText: m[0] };
  }

  m = line.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})\b/);
  if (m) {
    const mo = String(Math.min(12, Math.max(1, Number(m[1])))).padStart(2, '0');
    const d = String(Math.min(31, Math.max(1, Number(m[2])))).padStart(2, '0');
    const rawY = Number(m[3]);
    const y = rawY < 100 ? 2000 + rawY : rawY;
    if (y >= 2000 && y <= 2100) return { ymd: `${y}-${mo}-${d}`, matchedText: m[0] };
  }

  m = line.match(/\b(\d{1,2})[-/](\d{4})\b/);
  if (m) {
    const mo = String(Math.min(12, Math.max(1, Number(m[1])))).padStart(2, '0');
    const y = Number(m[2]);
    if (yearValid(y)) return { ymd: `${y}-${mo}-01`, matchedText: m[0] };
  }

  return null;
}

function yearValid(y: number): boolean {
  return y >= 2000 && y <= 2100;
}

function isTableNoiseOrMetaLine(line: string): boolean {
  const lower = line.trim().toLowerCase();
  if (!lower) return true;
  if (
    /^(?:name|card|date|opened|open date|close date|closed date|关卡日期|开卡日期|status|notes?|annual fee)$/i.test(
      lower
    )
  )
    return true;
  if (/^out\s+\d+\/\d+\??$/i.test(lower)) return true;
  if (/^(?:yes|no|y|n|business|personal|open)$/i.test(lower)) return true;
  if (/^(?:your\s+)?application\s+reference\s+number\b/i.test(lower)) return true;
  if (/^credit\s+limit\s*:/i.test(lower)) return true;
  return false;
}

function extractFeeFromCardTitle(text: string): number | null {
  if (/credit\s+limit/i.test(text)) return null;
  const withoutLargeAmounts = text.replace(/\$\s*\d{1,3},\d{3}\b/g, '');
  const feeMatch = withoutLargeAmounts.match(/\(\s*\$\s*(\d{1,3})\s*\)|\$\s*(\d{1,3})\b/);
  if (!feeMatch) return null;
  return Number(feeMatch[1] ?? feeMatch[2]);
}

export function buildUserCardFromNameAndDate(
  rawNameInput: string,
  ymd: string,
  explicitFee: number | null,
  extraClosed = false,
  closedDate?: string
): UserCard | null {
  const cleanedInput = rawNameInput.replace(/[™®©]/g, '').trim();
  const isAu = /\bau\b|副卡|authorized/i.test(cleanedInput);
  const isGrantorClosed = /(?:credit\s+)?grantor|银行关户|被杀|杀全家/i.test(cleanedInput);
  const isClosed =
    extraClosed || Boolean(closedDate) || isGrantorClosed || /closed|已关|关卡/i.test(cleanedInput);

  const strippedName = cleanedInput
    .replace(/\((?:au|副卡|closed(?:\s+by\s+(?:credit\s+)?grantor)?|account\s+closed[^)]*|已关|关卡|银行关户|被杀|杀全家)\)/gi, '')
    .replace(/\(\s*\$\s*\d{1,4}\s*\)/g, '')
    .replace(/\$\s*\d{1,4}(?:\s*\/\s*(?:yr|year|年))?/gi, '')
    .replace(/\b(?:au|closed)\b/gi, '')
    .replace(/副卡|已关卡|已关/g, '')
    .replace(/^[\s,\t|;-]+|[\s,\t|;-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!strippedName) return null;

  const arrowParts = strippedName.split(/\s*(?:->|→)\s*/).filter(Boolean);
  const isProductChanged = arrowParts.length >= 2;
  const lookupTarget = isProductChanged
    ? `${inferIssuerFromName(strippedName)} ${arrowParts[arrowParts.length - 1]}`
    : strippedName;

  const matchedCatalog =
    findCatalogCardByText(lookupTarget) ?? findCatalogCardByText(strippedName);

  if (matchedCatalog) {
    const displayName = isProductChanged
      ? `${arrowParts[0]} → ${matchedCatalog.name}`
      : /\bnyu\b/i.test(strippedName)
      ? `${strippedName} (校友马甲 123)`
      : matchedCatalog.name;

    return {
      id: crypto.randomUUID(),
      catalogId: matchedCatalog.id,
      name: displayName,
      issuer: matchedCatalog.issuer,
      openedDate: ymd,
      kind: isAu ? 'au' : matchedCatalog.kind,
      annualFee: explicitFee !== null ? explicitFee : matchedCatalog.annualFee,
      amexSlot: matchedCatalog.amexSlot,
      reportsToPersonal: isAu ? true : matchedCatalog.reportsToPersonal,
      downgradeTo: matchedCatalog.downgradeTo,
      closed: isClosed,
      ...(closedDate ? { closedDate } : {}),
      ...(isGrantorClosed ? { closedByGrantor: true } : {}),
    };
  }

  const isBiz = /\bbiz\b|business|商业|商卡|商白|商金|商绿/i.test(strippedName);
  const issuer = inferIssuerFromName(strippedName);
  const reportsToPersonal = isAu
    ? true
    : isBiz
    ? /spark\s+(?:miles\s+select|cash\s+select|classic)|ventureone\s+business|discover|td\s+bank/i.test(
        strippedName
      )
    : true;

  return {
    id: crypto.randomUUID(),
    name: strippedName,
    issuer,
    openedDate: ymd,
    kind: isAu ? 'au' : isBiz ? 'business' : 'personal',
    annualFee: explicitFee ?? 0,
    reportsToPersonal,
    downgradeTo: '查看同系列无年费转卡选项',
    closed: isClosed,
    ...(closedDate ? { closedDate } : {}),
    ...(isGrantorClosed ? { closedByGrantor: true } : {}),
  };
}

function pickMoreSpecificDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a.slice(0, 7) === b.slice(0, 7)) {
    if (a.endsWith('-01') && !b.endsWith('-01')) return b;
    if (b.endsWith('-01') && !a.endsWith('-01')) return a;
  }
  return a;
}

export function mergeImportedCards(existing: UserCard[], incoming: UserCard[]): UserCard[] {
  const result = existing.map((c) => ({ ...c }));
  const claimedUnidentifiedMatch = new Set<number>();

  for (const inc of incoming) {
    let matchIdx = result.findIndex(
      (ex) =>
        ex.openedDate === inc.openedDate &&
        ((ex.catalogId && inc.catalogId && ex.catalogId === inc.catalogId) ||
          ex.name.toLowerCase() === inc.name.toLowerCase()) &&
        ex.annualFee === inc.annualFee &&
        !claimedUnidentifiedMatch.has(result.indexOf(ex))
    );

    // If incoming is a generic credit-report tradeline (or existing is generic), deduplicate across separate EX/EQ/TU PDF uploads
    // even when one bureau reports month-only (YYYY-MM-01) and another reports exact day (YYYY-MM-DD)!
    if (matchIdx < 0 && inc.unidentified && !inc.catalogId) {
      const incMonth = inc.openedDate.slice(0, 7);
      const incIsFirstOfMonth = inc.openedDate.endsWith('-01');
      matchIdx = result.findIndex(
        (ex, idx) =>
          !claimedUnidentifiedMatch.has(idx) &&
          ex.issuer === inc.issuer &&
          (ex.openedDate === inc.openedDate ||
            ((incIsFirstOfMonth || ex.openedDate.endsWith('-01')) &&
              ex.openedDate.slice(0, 7) === incMonth)) &&
          (ex.kind === inc.kind || (ex.kind === 'personal' && inc.kind === 'personal')) &&
          // Don't merge two named distinct Amex slot cards, but allow unidentified Amex tradelines across bureaus
          !(ex.catalogId && ex.amexSlot && inc.amexSlot && ex.amexSlot !== inc.amexSlot)
      );
      if (matchIdx >= 0) {
        claimedUnidentifiedMatch.add(matchIdx);
        const curEx = result[matchIdx];
        const betterDate = pickMoreSpecificDate(curEx.openedDate, inc.openedDate) ?? curEx.openedDate;
        const betterClosedDate = pickMoreSpecificDate(curEx.closedDate, inc.closedDate);
        const upgradedAmexSlot =
          !curEx.catalogId && (curEx.amexSlot === 'charge' || inc.amexSlot === 'charge')
            ? 'charge'
            : curEx.amexSlot ?? inc.amexSlot;
        result[matchIdx] = {
          ...curEx,
          openedDate: betterDate,
          ...(upgradedAmexSlot ? { amexSlot: upgradedAmexSlot } : {}),
          ...(upgradedAmexSlot === 'charge' && curEx.unidentified && curEx.issuer === 'Amex'
            ? { name: 'Amex 签账卡 (信报导入)' }
            : {}),
          closed: Boolean(curEx.closed || inc.closed),
          ...(betterClosedDate ? { closedDate: betterClosedDate } : {}),
          ...(curEx.closedByGrantor || inc.closedByGrantor ? { closedByGrantor: true } : {}),
        };
        continue;
      }
    }

    // Conversely, if existing has a generic unidentified tradeline and incoming has the specific named card on the same date/month, upgrade it
    if (matchIdx < 0 && !inc.unidentified && (inc.catalogId || inc.issuer !== 'Other')) {
      const incMonth = inc.openedDate.slice(0, 7);
      const incIsFirstOfMonth = inc.openedDate.endsWith('-01');
      matchIdx = result.findIndex(
        (ex, idx) =>
          !claimedUnidentifiedMatch.has(idx) &&
          Boolean(ex.unidentified) &&
          !ex.catalogId &&
          ex.issuer === inc.issuer &&
          (ex.openedDate === inc.openedDate ||
            ((ex.openedDate.endsWith('-01') || incIsFirstOfMonth) &&
              ex.openedDate.slice(0, 7) === incMonth))
      );
      if (matchIdx >= 0) {
        claimedUnidentifiedMatch.add(matchIdx);
        const curEx = result[matchIdx];
        const betterDate = pickMoreSpecificDate(inc.openedDate, curEx.openedDate) ?? inc.openedDate;
        const betterClosedDate = pickMoreSpecificDate(inc.closedDate, curEx.closedDate);
        result[matchIdx] = {
          ...inc,
          id: curEx.id,
          openedDate: betterDate,
          closed: Boolean(curEx.closed || inc.closed),
          ...(betterClosedDate ? { closedDate: betterClosedDate } : {}),
          ...(curEx.closedByGrantor || inc.closedByGrantor ? { closedByGrantor: true } : {}),
        };
        continue;
      }
    }

    // Fuzzy fallback: reconcile a report tradeline with the user's pre-existing manually entered card when the
    // dates differ slightly (user typed approval day vs bureau "Date Opened", ±31 days). Only matches cards that
    // were already in the wallet before this import AND requires a single unambiguous candidate. This prevents a
    // stale "open" manual duplicate from masking a bank-closed (杀全家) tradeline.
    if (matchIdx < 0 && inc.issuer !== 'Other') {
      const incT = parseLocalDate(inc.openedDate);
      const cands: number[] = [];
      for (let idx = 0; idx < existing.length; idx++) {
        if (claimedUnidentifiedMatch.has(idx)) continue;
        const ex = result[idx];
        if (ex.issuer !== inc.issuer || ex.kind !== inc.kind) continue;
        if (inc.catalogId && ex.catalogId && ex.catalogId !== inc.catalogId) continue;
        if (ex.amexSlot && inc.amexSlot && ex.amexSlot !== inc.amexSlot) continue;
        if (Math.abs(diffDays(parseLocalDate(ex.openedDate), incT)) > 31) continue;
        cands.push(idx);
      }
      if (cands.length === 1) matchIdx = cands[0];
    }

    if (matchIdx >= 0) {
      claimedUnidentifiedMatch.add(matchIdx);
      const curEx = result[matchIdx];
      const betterClosedDate = pickMoreSpecificDate(curEx.closedDate, inc.closedDate);
      result[matchIdx] = {
        ...curEx,
        closed: Boolean(curEx.closed || inc.closed),
        ...(betterClosedDate ? { closedDate: betterClosedDate } : {}),
        ...(curEx.closedByGrantor || inc.closedByGrantor ? { closedByGrantor: true } : {}),
      };
    } else {
      result.push(inc);
    }
  }

  return result;
}

export function parseBulkPasteLines(rawText: string): UserCard[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const hasClosedDateColumnHeader = lines.some((l) =>
    /^(?:close date|closed date|关卡日期)$/i.test(l)
  );

  const parsed: UserCard[] = [];
  let pendingName: string | null = null;
  let pendingFee: number | null = null;

  for (const line of lines) {
    if (/^(?:closed|已关|已关卡)$/i.test(line)) {
      if (!pendingName && parsed.length > 0) {
        parsed[parsed.length - 1].closed = true;
      }
      continue;
    }

    if (isTableNoiseOrMetaLine(line)) continue;

    const extracted = extractDateFromLine(line);
    if (!extracted) {
      const candidateName = line
        .replace(/^\s*(?:#?\d+[.)、]\s*|[-*•]\s*)/, '')
        .trim();
      if (candidateName) {
        pendingName = candidateName;
        pendingFee = extractFeeFromCardTitle(candidateName);
      }
      continue;
    }

    const { ymd, matchedText } = extracted;
    const lineClosed = /closed|已关|关卡/i.test(line);

    let remainder = line.replace(matchedText, '');
    const secondDate = extractDateFromLine(remainder);
    if (secondDate) {
      remainder = remainder.replace(secondDate.matchedText, '');
    }

    const lineFee = extractFeeFromCardTitle(remainder);

    const inlineName = remainder
      .replace(/\bopened(?:\s+on)?\b/gi, '')
      .replace(/\(\s*(?:closed|已关|关卡)\s*\)/gi, '')
      .replace(/\$\s*\d{1,3}(?:,\d{3})?(?:\s*\/\s*(?:yr|year|年))?/gi, '')
      .replace(/^\s*(?:#?\d+[.)、]\s*|[-*•]\s*)/, '')
      .replace(/^[\s,\t|;()~-]+|[\s,\t|;()~-]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (inlineName) {
      const card = buildUserCardFromNameAndDate(
        inlineName,
        ymd,
        lineFee,
        lineClosed || Boolean(secondDate),
        secondDate?.ymd
      );
      if (card) parsed.push(card);
      pendingName = null;
      pendingFee = null;
    } else if (pendingName) {
      const card = buildUserCardFromNameAndDate(
        pendingName,
        ymd,
        pendingFee ?? lineFee,
        lineClosed || Boolean(secondDate),
        secondDate?.ymd
      );
      if (card) parsed.push(card);
      pendingName = null;
      pendingFee = null;
    } else if (
      parsed.length > 0 &&
      (lineClosed || hasClosedDateColumnHeader || !parsed[parsed.length - 1].closedDate)
    ) {
      const prev = parsed[parsed.length - 1];
      if (ymd >= prev.openedDate) {
        prev.closed = true;
        prev.closedDate = ymd;
      }
    }
  }

  return parsed;
}

export function buildIcsContent(
  items: AnnualFeeItem[],
  playerLabel: string,
  lang: Language = 'zh'
): string {
  const en = lang === 'en';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    en ? 'PRODID:-//CardPilot//AnnualFeeCalendar//EN' : 'PRODID:-//CardPilot//AnnualFeeCalendar//CN',
    'CALSCALE:GREGORIAN',
  ];

  for (const item of items) {
    const dt = item.anniversaryDate.replace(/-/g, '');
    const nextDay = formatYmd(addDays(parseLocalDate(item.anniversaryDate), 1)).replace(/-/g, '');
    const cardName = getUserCardDisplayName(item.card, lang);
    const downgrade = getUserCardDowngrade(item.card, lang);
    const summary = en
      ? `[${playerLabel}] ${cardName} Anniversary ($${item.card.annualFee})`
      : `[${playerLabel}] ${cardName} 满周年 ($${item.card.annualFee})`;
    const desc = en
      ? `365-Day Anti-Clawback Safe Date: ${item.anniversaryDate}\\nEst. Refund Deadline: ${item.refundWindowEnd}\\nDowngrade Path: ${downgrade}\\nIssuer Rule: ${item.refundRuleNote}`
      : `满365天防Clawback安全线: ${item.anniversaryDate}\\n退年费窗口参考: ${item.refundWindowEnd}\\n降级建议: ${downgrade}\\n各行规则: ${item.refundRuleNote}`;

    lines.push(
      'BEGIN:VEVENT',
      `UID:cardpilot-${item.card.id}-${dt}@local`,
      `DTSTART;VALUE=DATE:${dt}`,
      `DTEND;VALUE=DATE:${nextDay}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${desc}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
