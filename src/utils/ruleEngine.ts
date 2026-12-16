import { CARD_CATALOG } from '../data/cardCatalog';
import { isChaseMostlyExOnly } from '../data/stateBureauData';
import type {
  AnnualFeeItem,
  CatalogCard,
  IssuerId,
  IssuerRuleMetric,
  IssuerRuleSummary,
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

interface PhraseEntry {
  phrase: string;
  card: CatalogCard;
}

const CATALOG_PHRASES: PhraseEntry[] = (() => {
  const entries: PhraseEntry[] = [];
  for (const card of CARD_CATALOG) {
    const baseName = card.name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
    const candidates = new Set<string>([
      card.name.toLowerCase(),
      baseName,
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
  return findCatalogCardByText(card.name);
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

export function isCardIn524(
  card: UserCard,
  today: Date,
  excludeAu: boolean,
  useExRule: boolean
): boolean {
  if (!card.reportsToPersonal) return false;
  if (card.kind === 'au' && excludeAu) return false;
  if (diffDays(parseLocalDate(card.openedDate), today) < 0) return false;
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

export function evaluateAllRules(profile: ProfileData, today = new Date()): {
  count524: number;
  auIn524: number;
  exUnlockDate: string | null;
  safeUnlockDate: string | null;
  rules: IssuerRuleSummary[];
} {
  const useEx = isChaseMostlyExOnly(profile.state);
  const sortedNewest = [...profile.cards].sort((a, b) =>
    b.openedDate.localeCompare(a.openedDate)
  );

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
        ? `出 5/24：${exUnlockDate}（${profile.state} 单拉 EX 地区）· 稳妥 ${safeUnlockDate}`
        : `出 5/24：建议稳等 ${safeUnlockDate}（${profile.state} 常拉 EQ/TU，EX 尝鲜 ${exUnlockDate} 易翻车）`
    );
  } else if (in24thMonthGrayZone) {
    const grayCard = eligible524Safe[4];
    const safeDt = formatYmd(get524DropDates(grayCard.openedDate).safeDrop);
    chaseDetails.push(
      `第 24 个月临界期：按 ${profile.state} 单拉 EX 已降为 ${count524}/24 可冲个人卡；若申商业卡或求 100% 避开双拉翻车，稳妥日为 ${safeDt}`
    );
  } else if (count524 === 4) {
    chaseDetails.push(
      allPersonal12m >= 4
        ? `4/24 临界位（近一年已开 ${allPersonal12m} 卡，高频新户 MDD Recon 难度极高，建议先申不占卡槽的商卡）`
        : '4/24 黄金位：先申 Chase 商业卡不加 5/24，或最后冲个人卡'
    );
  }
  if (openChaseBiz.length >= 3) {
    chaseDetails.push(
      `在用 Chase 商卡达 ${openChaseBiz.length} 张：近期 Multi-Ink 风控极严，再申前建议先关旧卡并主动降总额度`
    );
  } else if (chaseBizLast90.length >= 1) {
    chaseDetails.push('近 90 天内已批过 Chase 商卡，连申多张 Ink 拒率显著升高（建议隔 90 天+）');
  }
  if (auIn524 > 0 && !profile.excludeAuFrom524) {
    chaseDetails.push(`含 ${auIn524} 张副卡计入 5/24（勾选右上角可模拟电话 Recon 人工剔除）`);
  }
  if (chaseLast30.length > 0) {
    chaseDetails.push(`30 天内已批 Chase ${chaseLast30.length}/2 张（商业卡严守 1/30）`);
  }
  if (!chaseBlocked && allPersonal90d >= 2) {
    chaseDetails.push(
      `风控红线预警：近 90 天跨行已开 ${allPersonal90d} 张新卡，逼近 Chase 民间 2/90 防杀全家高压线，切忌短期密集冲卡`
    );
  }
  if (!chaseBlocked && openChaseAll.length >= 3) {
    chaseDetails.push(
      `额度提示：名下已有 ${openChaseAll.length} 张在用 Chase 卡，若总授信接近年收入 50% 申新卡前建议发 SM 主动降旧卡额度`
    );
  }

  const openChasePersonalCount = Math.max(0, openChaseAll.length - openChaseBiz.length);
  const chaseMetrics: IssuerRuleMetric[] = [
    {
      label: '5/24 卡槽',
      value: `${count524}/24`,
      status: count524 >= 5 ? 'blocked' : count524 === 4 || in24thMonthGrayZone ? 'warn' : 'ok',
    },
    {
      label: '本行 30 天',
      value: `${chaseLast30.length}/2`,
      status: chaseLast30.length >= 2 ? 'blocked' : 'ok',
    },
    {
      label: '跨行 90 天',
      value: `${allPersonal90d}/2`,
      status: allPersonal90d >= 2 ? 'warn' : 'ok',
    },
    {
      label: '本行在用',
      value: `${openChasePersonalCount}个人·${openChaseBiz.length}商`,
      status: openChaseBiz.length >= 3 ? 'warn' : 'ok',
    },
  ];

  const chaseAlerts: { level: RuleStatus; text: string }[] = [];
  if (count524 >= 5 && exUnlockDate && safeUnlockDate) {
    chaseAlerts.push({
      level: 'blocked',
      text: useEx
        ? `出 5/24：${exUnlockDate}（${profile.state} 单拉 EX）· 稳妥日 ${safeUnlockDate}`
        : `出 5/24：稳妥日 ${safeUnlockDate}（${profile.state} 常混拉 EQ/TU，EX 尝鲜 ${exUnlockDate} 易翻车）`,
    });
  } else if (in24thMonthGrayZone) {
    const grayCard = eligible524Safe[4];
    const safeDt = formatYmd(get524DropDates(grayCard.openedDate).safeDrop);
    chaseAlerts.push({
      level: 'warn',
      text: `第 24 月临界期：EX 已出 5/24；若申商卡求 100% 稳妥建议等 ${safeDt}`,
    });
  } else if (count524 === 4) {
    chaseAlerts.push({
      level: 'warn',
      text: '4/24 黄金位：优先申不占卡槽的商业卡，或最后冲个人卡',
    });
  }
  if (openChaseBiz.length >= 3) {
    chaseAlerts.push({
      level: 'warn',
      text: `在用 Ink 商卡达 ${openChaseBiz.length} 张，再申前建议先关旧卡并降总额度`,
    });
  } else if (chaseBizLast90.length >= 1) {
    chaseAlerts.push({
      level: 'warn',
      text: '近 90 天内已批过 Chase 商卡，短期连申拒率偏高（建议隔 90 天+）',
    });
  }
  if (!chaseBlocked && allPersonal90d >= 2) {
    chaseAlerts.push({
      level: 'warn',
      text: `近 90 天跨行新开 ${allPersonal90d} 卡，逼近民间 2/90 防杀全家高压线`,
    });
  }
  if (!chaseBlocked && openChaseAll.length >= 3) {
    chaseAlerts.push({
      level: 'ok',
      text: `名下 ${openChaseAll.length} 张 Chase 在用，总授信若近年收入 50% 建议申前主动降额`,
    });
  }

  const chaseSummary: IssuerRuleSummary = {
    issuer: 'Chase',
    label: 'Chase',
    status: chaseBlocked ? 'blocked' : chaseWarn ? 'warn' : 'ok',
    headline: `${count524} / 24`,
    subline:
      count524 >= 5
        ? `预计 ${useEx ? exUnlockDate : safeUnlockDate} 解锁`
        : chaseLast30.length >= 2
        ? '受限于 2/30 冷却'
        : in24thMonthGrayZone
        ? 'EX 已出 5/24 · 第24月临界期'
        : openChaseBiz.length >= 3
        ? `个人可申 · 留意 ${openChaseBiz.length} 张商卡风控`
        : '符合 5/24 与 2/30',
    metrics: chaseMetrics,
    alerts: chaseAlerts,
    details:
      chaseDetails.length > 0
        ? chaseDetails
        : ['5/24 额度充裕（注：蓝宝石已取消 48 个月旧规，CSP 与 CSR 现按各自弹窗独立判定资格）'],
  };

  // 2. Amex: 4~5 Credit Slot (2026 4-slot gray rollout!), Shared 10-Charge-Card pool (~5 Personal Charge sub-cap), 1/5 & 2/90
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
    `在用卡槽：信用卡 ${openAmexCredit.length}/5（个人+商卡共用） · Charge 总槽 ${openAmexTotalCharge}/10（个人+商卡共用，其中个人 ${openAmexPersonalCharge.length}/5 · 商卡 ${openAmexBizCharge.length}）`,
  ];
  if (openAmexCredit.length === 4) {
    amexDetails.push(
      '4 卡槽灰度预警：2026 大量 DP 显示 Amex 将部分账户信用卡硬上限下调至 4 张（申第 5 张若拒需打 877-399-3083 关一开一）'
    );
  }
  if (openAmexTotalCharge >= 10) {
    amexDetails.push(
      `Charge 总槽预警：个人与商业 Charge 卡共享 10 张总上限（当前合计 ${openAmexTotalCharge}/10：个人 ${openAmexPersonalCharge.length} + 商卡 ${openAmexBizCharge.length}；除极少数 NLL 破限外需先关旧卡）`
    );
  } else if (openAmexPersonalCharge.length >= 5) {
    amexDetails.push(
      `个人签账卡预警：个人绿/金/白金子上限约 ~5 张（当前 ${openAmexPersonalCharge.length}/5），个人+商业 Charge 共用总槽 ${openAmexTotalCharge}/10（剩余槽位仍可申商业 Charge）`
    );
  }
  if (amexCreditLast5.length >= 1) {
    const unlock5 = formatYmd(addDays(parseLocalDate(amexCreditLast5[0].openedDate), 6));
    amexDetails.push(`触发 1/5 冷却（5 天内限批 1 张信用卡），${unlock5} 解锁`);
  }
  if (amexCreditLast90.length >= 2) {
    const unlock90 = formatYmd(addDays(parseLocalDate(amexCreditLast90[1].openedDate), 91));
    amexDetails.push(`触发 2/90（绿/金/白金 Charge 卡不受此限），信用卡 ${unlock90} 解锁`);
  } else {
    amexDetails.push(
      `90 天内新信用卡 ${amexCreditLast90.length}/2（Charge 卡不占 2/90，但同款卡连刷 NLL 受 1/90 限制）`
    );
  }

  const amexMetrics: IssuerRuleMetric[] = [
    {
      label: '信用卡槽',
      value: `${openAmexCredit.length}/5`,
      status:
        openAmexCredit.length >= 5 ? 'blocked' : openAmexCredit.length === 4 ? 'warn' : 'ok',
    },
    {
      label: 'Charge 总槽',
      value: `${openAmexTotalCharge}/10`,
      status: openAmexTotalCharge >= 10 ? 'warn' : 'ok',
    },
    {
      label: '个人 Charge',
      value: `${openAmexPersonalCharge.length}/5`,
      status: openAmexPersonalCharge.length >= 5 ? 'warn' : 'ok',
    },
    {
      label: '信用卡 2/90',
      value: `${amexCreditLast90.length}/2`,
      status: amexCreditLast90.length >= 2 || amexCreditLast5.length >= 1 ? 'blocked' : 'ok',
    },
  ];

  const amexAlerts: { level: RuleStatus; text: string }[] = [];
  if (openAmexCredit.length >= 5) {
    amexAlerts.push({
      level: 'blocked',
      text: '信用卡满 5 槽（个人+商卡共用，Charge 不占此槽；网银关卡需 5–7 天后台释放）',
    });
  } else if (openAmexCredit.length === 4) {
    amexAlerts.push({
      level: 'warn',
      text: '2026 灰度 4 槽预警：申第 5 张信用卡若拒，致电 877-399-3083 人工关一开一',
    });
  }
  if (openAmexTotalCharge >= 10) {
    amexAlerts.push({
      level: 'warn',
      text: `Charge 共用总槽已满 ${openAmexTotalCharge}/10（个人 ${openAmexPersonalCharge.length} + 商卡 ${openAmexBizCharge.length} 共享 10 槽；仅极少数 NLL 可能破限）`,
    });
  } else if (openAmexPersonalCharge.length >= 5) {
    amexAlerts.push({
      level: 'warn',
      text: `个人绿/金/白金已达 ~5 张子上限（个人+商卡共用总槽 ${openAmexTotalCharge}/10，剩余额度仍可申商业 Charge）`,
    });
  }
  if (amexCreditLast5.length >= 1) {
    const unlock5 = formatYmd(addDays(parseLocalDate(amexCreditLast5[0].openedDate), 6));
    amexAlerts.push({ level: 'blocked', text: `信用卡 1/5 冷却至 ${unlock5}` });
  }
  if (amexCreditLast90.length >= 2) {
    const unlock90 = formatYmd(addDays(parseLocalDate(amexCreditLast90[1].openedDate), 91));
    amexAlerts.push({
      level: 'blocked',
      text: `信用卡 2/90 冷却至 ${unlock90}（Charge 卡豁免 2/90，同款 NLL 受 1/90 限制）`,
    });
  }

  const amexSummary: IssuerRuleSummary = {
    issuer: 'Amex',
    label: 'Amex',
    status: amexBlocked ? 'blocked' : amexWarn ? 'warn' : 'ok',
    headline: `卡槽 ${openAmexCredit.length}/5`,
    subline:
      openAmexCredit.length >= 5
        ? openAmexTotalCharge >= 10
          ? '信用卡满 5 槽 · Charge 满 10 槽'
          : '信用卡满 5 槽（仍可申 Charge 卡）'
        : amexCreditLast5.length >= 1
        ? '信用卡 1/5 冷却中'
        : amexCreditLast90.length >= 2
        ? '信用卡 2/90 冷却中'
        : openAmexCredit.length === 4
        ? '留意 4 卡槽灰度上限'
        : openAmexTotalCharge >= 10
        ? `Charge 总槽满 ${openAmexTotalCharge}/10`
        : openAmexPersonalCharge.length >= 5
        ? `个人 Charge 满 ${openAmexPersonalCharge.length}/5`
        : `2/90 正常 (${amexCreditLast90.length}/2)`,
    metrics: amexMetrics,
    alerts: amexAlerts,
    details: amexDetails,
  };

  // 3. Citi: 1/8 & 2/65 (Personal), 1/95 (Business), 3/6 new-account sensitivity
  const citiPersonal = sortedNewest.filter((c) => c.issuer === 'Citi' && c.kind === 'personal');
  const citiBiz = sortedNewest.filter((c) => c.issuer === 'Citi' && c.kind === 'business');
  const citiLast8 = citiPersonal.filter((c) => isWithinPastDays(c.openedDate, today, 8));
  const citiLast65 = citiPersonal.filter((c) => isWithinPastDays(c.openedDate, today, 65));
  const citiBizLast95 = citiBiz.filter((c) => isWithinPastDays(c.openedDate, today, 95));
  const allPersonal6m = sortedNewest.filter(
    (c) => c.reportsToPersonal && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 183)
  ).length;

  const citiBlocked = citiLast8.length >= 1 || citiLast65.length >= 2;
  const citiWarn = !citiBlocked && (allPersonal6m >= 2 || citiBizLast95.length >= 1);
  const citiDetails: string[] = [];
  if (citiLast8.length >= 1) {
    citiDetails.push(
      `个人卡 1/8 冷却至 ${formatYmd(addDays(parseLocalDate(citiLast8[0].openedDate), 9))}（注意被拒申请也算 1/8）`
    );
  }
  if (citiLast65.length >= 2) {
    citiDetails.push(
      `个人卡 2/65 冷却至 ${formatYmd(addDays(parseLocalDate(citiLast65[1].openedDate), 66))}`
    );
  }
  if (citiBizLast95.length >= 1) {
    citiDetails.push(
      `商业卡 1/95 冷却至 ${formatYmd(addDays(parseLocalDate(citiBizLast95[0].openedDate), 96))}`
    );
  }
  if (allPersonal6m >= 3) {
    citiDetails.push(`近半年新个人户达 ${allPersonal6m}/6（泥潭常见 3/6 秒拒高危线，建议缓申 Citi）`);
  } else if (allPersonal6m === 2) {
    citiDetails.push('近半年已有 2 个新账户，Citi 对近期新 HP 与新户较敏感');
  }
  if (citiDetails.length === 0) {
    citiDetails.push('符合 1/8、2/65 与商卡 1/95（注：Strata 系列已改为同卡 Lifetime + 弹窗预警）');
  }

  const citiMetrics: IssuerRuleMetric[] = [
    {
      label: '个人 1/8 · 2/65',
      value: `${citiLast8.length}/1 · ${citiLast65.length}/2`,
      status: citiBlocked ? 'blocked' : 'ok',
    },
    {
      label: '商卡 1/95',
      value: `${citiBizLast95.length}/1`,
      status: citiBizLast95.length >= 1 ? 'warn' : 'ok',
    },
    {
      label: '全行近半年',
      value: `${allPersonal6m} 卡`,
      status: allPersonal6m >= 2 ? 'warn' : 'ok',
    },
  ];

  const citiAlerts: { level: RuleStatus; text: string }[] = [];
  if (citiLast8.length >= 1) {
    citiAlerts.push({
      level: 'blocked',
      text: `个人卡 1/8 冷却至 ${formatYmd(addDays(parseLocalDate(citiLast8[0].openedDate), 9))}（被拒申请也算）`,
    });
  }
  if (citiLast65.length >= 2) {
    citiAlerts.push({
      level: 'blocked',
      text: `个人卡 2/65 冷却至 ${formatYmd(addDays(parseLocalDate(citiLast65[1].openedDate), 66))}`,
    });
  }
  if (citiBizLast95.length >= 1) {
    citiAlerts.push({
      level: 'warn',
      text: `商业卡 1/95 冷却至 ${formatYmd(addDays(parseLocalDate(citiBizLast95[0].openedDate), 96))}`,
    });
  }
  if (allPersonal6m >= 2) {
    citiAlerts.push({
      level: 'warn',
      text: `近半年新开 ${allPersonal6m} 卡，Citi（尤其 Strata 系列）对近期新户/HP 极敏感`,
    });
  }

  const citiSummary: IssuerRuleSummary = {
    issuer: 'Citi',
    label: 'Citi',
    status: citiBlocked ? 'blocked' : citiWarn ? 'warn' : 'ok',
    headline: `${citiLast65.length}/65天`,
    subline: citiBlocked
      ? '触发 1/8 或 2/65 冷却'
      : allPersonal6m >= 3
      ? `近半年 ${allPersonal6m} 卡 · 3/6 高危`
      : citiBizLast95.length >= 1
      ? '个人可申 · 商卡 1/95 冷却'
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
  // Relying on 3/12~6/12 relationship exception OR holding >=4 open personal BoA cards is high-friction (needs heavy deposits / PR)
  const boaNeedsHeavyBricks =
    !boaBlocked &&
    ((profile.hasBoaRelationship && allPersonal12m >= 3) || openBoaPersonal.length >= 4);

  const boaDetails: string[] = [
    `BoA 个人卡 2/3/4（近 2/12/24 月）：${boa2m}/2 · ${boa12m}/3 · ${boa24m}/4${
      boaBiz24m.length > 0
        ? `（名下 ${boaBiz24m.length} 张 BoA 商卡走独立商业系统，不计入个人 2/3/4）`
        : '（商业卡不计入个人 2/3/4）'
    }`,
    `近 12 个月全行新个人卡 ${allPersonal12m} 张（无砖严卡 3/12；有砖理论上限 7/12，但 ≥3/12 申卡尤其是 Atmos 系列极看砖量厚度，少砖仍易秒拒）`,
  ];
  if (openBoaPersonal.length >= 4) {
    boaDetails.push(
      `本行多卡预警：名下在用 BoA 个人卡已达 ${openBoaPersonal.length} 张${
        openBoaBiz.length > 0 ? `（另加 ${openBoaBiz.length} 张商卡）` : ''
      }，易触发 Too many accounts / 总授信上限被拒，常需厚砖 (50k+/PR) 或先关旧卡 Recon`
    );
  }
  if (boaBiz2m.length >= 2) {
    boaDetails.push(
      `提示：近 2 个月已连批 ${boaBiz2m.length} 张 BoA 商业卡，虽不占 2/3/4，短期再申留意总授信风控`
    );
  }
  if (allPersonal12m >= boa12Limit) {
    const unlock12 = formatYmd(
      addDays(parseLocalDate(allPersonal12mCards[boa12Limit - 1].openedDate), 366)
    );
    boaDetails.push(
      `预计 ${unlock12} 降至 ${boa12Limit - 1}/12 解锁${
        !profile.hasBoaRelationship ? '（或先搬厚砖进 BoA/美林解锁 7/12）' : ''
      }`
    );
  } else if (boa2m >= 2) {
    boaDetails.push(
      `本行个人 2/2月 冷却至 ${formatYmd(addDays(parseLocalDate(boa2mCards[1].openedDate), 62))}`
    );
  } else if (boa12m >= 3) {
    boaDetails.push(
      `本行个人 3/12月 冷却至 ${formatYmd(addDays(parseLocalDate(boa12mCards[2].openedDate), 366))}`
    );
  } else if (boa24m >= 4) {
    boaDetails.push(
      `本行个人 4/24月 冷却至 ${formatYmd(addDays(parseLocalDate(boa24mCards[3].openedDate), 731))}`
    );
  }

  const boaMetrics: IssuerRuleMetric[] = [
    {
      label: '个人 2/3/4',
      value: `${boa2m}/2·${boa12m}/3·${boa24m}/4`,
      status: boa2m >= 2 || boa12m >= 3 || boa24m >= 4 ? 'blocked' : 'ok',
    },
    {
      label: `全行新户 (${profile.hasBoaRelationship ? '有砖' : '无砖'})`,
      value: `${allPersonal12m}/${boa12Limit}`,
      status:
        allPersonal12m >= boa12Limit
          ? 'blocked'
          : profile.hasBoaRelationship && allPersonal12m >= 3
          ? 'warn'
          : 'ok',
    },
    {
      label: '本行在用',
      value: `${openBoaPersonal.length}个人·${openBoaBiz.length}商`,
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
      text: `全行近一年满 ${boa12Limit}/12，预计 ${unlock12} 解锁${
        !profile.hasBoaRelationship ? '（或搬厚砖解锁 7/12）' : ''
      }`,
    });
  } else if (boa2m >= 2) {
    boaAlerts.push({
      level: 'blocked',
      text: `本行个人 2/2月 冷却至 ${formatYmd(addDays(parseLocalDate(boa2mCards[1].openedDate), 62))}`,
    });
  } else if (boa12m >= 3) {
    boaAlerts.push({
      level: 'blocked',
      text: `本行个人 3/12月 冷却至 ${formatYmd(addDays(parseLocalDate(boa12mCards[2].openedDate), 366))}`,
    });
  } else if (boa24m >= 4) {
    boaAlerts.push({
      level: 'blocked',
      text: `本行个人 4/24月 冷却至 ${formatYmd(addDays(parseLocalDate(boa24mCards[3].openedDate), 731))}`,
    });
  } else if (profile.hasBoaRelationship && allPersonal12m >= 3) {
    boaAlerts.push({
      level: 'warn',
      text: `近一年全行 ${allPersonal12m} 卡已超无砖 3/12 线，申 Atmos 等卡极看砖量（建议 $20k–$50k+/PR）`,
    });
  }
  if (openBoaPersonal.length >= 4) {
    boaAlerts.push({
      level: 'warn',
      text: `在用 BoA 个人卡达 ${openBoaPersonal.length} 张，易触发本行多户/总授信拒信，常需挪额度 Recon`,
    });
  }
  if (boaBiz2m.length >= 2) {
    boaAlerts.push({
      level: 'ok',
      text: `近 2 月已批 ${boaBiz2m.length} 张 BoA 商卡（走独立商业系统不占 2/3/4）`,
    });
  }

  const boaSummary: IssuerRuleSummary = {
    issuer: 'BoA',
    label: 'BoA',
    status: boaBlocked ? 'blocked' : boaNeedsHeavyBricks ? 'warn' : 'ok',
    headline: `全行 ${allPersonal12m}/${boa12Limit}`,
    subline:
      allPersonal12m >= boa12Limit
        ? `触及 ${boa12Limit}/12 上限（${profile.hasBoaRelationship ? '有砖' : '无砖'}）`
        : boa2m >= 2 || boa12m >= 3 || boa24m >= 4
        ? `触及个人 2/3/4 (${boa2m}/${boa12m}/${boa24m})`
        : boaNeedsHeavyBricks
        ? `需厚砖/PR 加持 · 在用 ${openBoaPersonal.length} 卡`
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
    c1Details.push(`距上张 C1 未满 6 个月，预计 ${c1Unlock} 后可申`);
  } else if (c1HighRevolvingRisk) {
    c1Details.push(
      `多卡党高拒率预警：当前在用个人卡 ${totalOpenPersonal} 张、近半年 ${allPersonal6m} 新卡、近一年 ${allPersonal12m} 新卡，极易触发 C1 算法 Too many revolving accounts 秒拒`
    );
    c1Details.push('铁律：务必先跑官网 Venture X 专属 Pre-approval，未过切勿硬冲白送三家 HP');
  } else {
    c1Details.push('符合 C1 半年 1 卡限制且近期新户少（申前建议跑官网 Pre-approval 确认）');
  }

  const c1Metrics: IssuerRuleMetric[] = [
    {
      label: '本行 1/6',
      value: `${c1Last6m.length}/1`,
      status: c1Blocked ? 'blocked' : 'ok',
    },
    {
      label: '在用个人卡',
      value: `${totalOpenPersonal} 张`,
      status: totalOpenPersonal >= 12 ? 'warn' : 'ok',
    },
    {
      label: '近期新户',
      value: `${allPersonal6m}/6月·${allPersonal12m}/12月`,
      status: allPersonal6m >= 1 || allPersonal12m >= 4 ? 'warn' : 'ok',
    },
  ];

  const c1Alerts: { level: RuleStatus; text: string }[] = [];
  if (c1Blocked) {
    c1Alerts.push({ level: 'blocked', text: `距上张 C1 未满半年，预计 ${c1Unlock} 解锁` });
  } else if (c1HighRevolvingRisk) {
    c1Alerts.push({
      level: 'warn',
      text: `在用 ${totalOpenPersonal} 卡 / 近期有新户易触发算法拒信（0 人工权限），申前必跑 VX Pre-approval`,
    });
  }

  const c1Summary: IssuerRuleSummary = {
    issuer: 'CapitalOne',
    label: 'Capital One',
    status: c1Blocked ? 'blocked' : c1HighRevolvingRisk ? 'warn' : 'ok',
    headline: c1Blocked ? '1/6 冷却' : '1/6 通过',
    subline: c1Blocked
      ? `${c1Unlock} 解锁`
      : c1HighRevolvingRisk
      ? `在用 ${totalOpenPersonal} 卡 · 严查 Pre-approval`
      : '半年内无 C1 新卡',
    metrics: c1Metrics,
    alerts: c1Alerts,
    details: c1Details,
  };

  // 6. U.S. Bank ("0/6 & 1/12" strictness) / Wells Fargo (1/6 + implicit 6/24) / Barclays (6/24 + active spend)
  const wfPersonal6m = sortedNewest.filter(
    (c) => c.issuer === 'WellsFargo' && c.kind === 'personal' && isWithinPastDays(c.openedDate, today, 183)
  );
  // U.S. Bank truly prefers 0/6 and <=1/12 unless backed by strong U.S. Bank deposit relationship
  const usbHighRisk = allPersonal6m >= 2 || allPersonal12m >= 3;
  const usbBlocked = wfPersonal6m.length >= 1 || usbHighRisk;
  const usbStatus: RuleStatus = usbBlocked
    ? 'blocked'
    : allPersonal6m >= 1 || allPersonal12m >= 2
    ? 'warn'
    : 'ok';

  const usbDetails: string[] = [
    allPersonal6m === 0 && allPersonal12m <= 1
      ? `U.S. Bank 黄金窗口：当前 ${allPersonal6m}/6 · ${allPersonal12m}/12，符合严苛的 0/6 与 1/12 偏好`
      : `U.S. Bank 0/6 铁律预警：当前 ${allPersonal6m}/6 · ${allPersonal12m}/12（无本行 Checking 砖在 ≥1/6 或 ≥2/12 拒率极高）`,
    `Wells Fargo / Barclays 参考：24 个月新户 ${count524}/6（两家对 ≥6/24 多卡党均易拒，WF 无人工翻盘，Barclays 可挪额度 Recon）`,
  ];
  if (wfPersonal6m.length >= 1) {
    const wfUnlock = formatYmd(addDays(parseLocalDate(wfPersonal6m[0].openedDate), 184));
    usbDetails.push(`Wells Fargo 1/6 硬冷却中：预计 ${wfUnlock} 后可再申 WF 个人卡`);
  }

  const usbMetrics: IssuerRuleMetric[] = [
    {
      label: 'USB 0/6·1/12',
      value: `${allPersonal6m}/6月·${allPersonal12m}/12月`,
      status: usbHighRisk ? 'blocked' : allPersonal6m >= 1 || allPersonal12m >= 2 ? 'warn' : 'ok',
    },
    {
      label: 'WF 本行 1/6',
      value: `${wfPersonal6m.length}/1`,
      status: wfPersonal6m.length >= 1 ? 'blocked' : 'ok',
    },
    {
      label: '24月总新户',
      value: `${count524}/6`,
      status: count524 >= 6 ? 'warn' : 'ok',
    },
  ];

  const usbAlerts: { level: RuleStatus; text: string }[] = [];
  if (usbHighRisk) {
    usbAlerts.push({
      level: 'blocked',
      text: '已超 U.S. Bank 严苛 0/6·1/12 铁律，无本行 Checking 厚砖直申拒率极高',
    });
  } else if (allPersonal6m >= 1 || allPersonal12m >= 2) {
    usbAlerts.push({
      level: 'warn',
      text: '处于 U.S. Bank 1/6 或 2/12 临界区，建议有本行 Checking/老户关系再申',
    });
  }
  if (count524 >= 6) {
    usbAlerts.push({
      level: 'warn',
      text: `24 月新户 ${count524} 张：WF 隐形 6/24 难翻盘；Barclays 6/24 可致电 Recon 挪额度`,
    });
  }
  if (wfPersonal6m.length >= 1) {
    const wfUnlock = formatYmd(addDays(parseLocalDate(wfPersonal6m[0].openedDate), 184));
    usbAlerts.push({ level: 'blocked', text: `Wells Fargo 个人卡 1/6 冷却至 ${wfUnlock}` });
  }

  const usbSummary: IssuerRuleSummary = {
    issuer: 'USBank',
    label: 'U.S. Bank / 其他',
    status: usbStatus,
    headline: `${allPersonal6m}/6 · ${allPersonal12m}/12`,
    subline:
      wfPersonal6m.length >= 1
        ? 'WF 1/6 冷却中'
        : allPersonal6m >= 2 || allPersonal12m >= 3
        ? '超 0/6 铁律 · 无砖高危'
        : usbStatus === 'warn'
        ? '需 U.S. Bank 砖/老户加持'
        : '符合 0/6 与 1/12 黄金线',
    metrics: usbMetrics,
    alerts: usbAlerts,
    details: usbDetails,
  };

  return {
    count524,
    auIn524,
    exUnlockDate,
    safeUnlockDate,
    rules: [chaseSummary, amexSummary, citiSummary, boaSummary, c1Summary, usbSummary],
  };
}

/**
 * Simulates applying for a specific catalog card today:
 * checks velocity rules, Amex 1/90 same-card & family ladders (MR/Schwab/MS, Delta Personal/Biz, Blue Cash),
 * Chase x Amex Marriott 30d/90d/24m matrix (incl. legacy $95 Amex SPG & Ritz->Marriott Biz 30-EQN exception),
 * Chase 2025+ Sapphire rules, Southwest & IHG personal family locks, United/Avios independent products,
 * Multi-Ink, Citi Strata lifetime & 1/95, BoA 24m same-card, C1 Venture 48m ladder, WF 1/6, AND post-approval 5/24 impact!
 */
export function checkTargetCardEligibility(
  target: CatalogCard,
  profile: ProfileData,
  today = new Date()
): TargetCardCheckResult {
  const messages: { level: RuleStatus; text: string }[] = [];
  const evalResult = evaluateAllRules(profile, today);
  const useEx = isChaseMostlyExOnly(profile.state);

  if (target.discontinued) {
    messages.push({
      level: 'blocked',
      text: `${target.name} 已不开放直接网申（如栗子卡需由 Boundless 满 1 年且额度 ≥$10k 升级，UAR / 老版卡已停发）。`,
    });
  }

  const cardsWithMeta = profile.cards.map((c) => ({
    card: c,
    cat: matchCatalogForUserCard(c),
  }));

  // 1. Chase Checks
  if (target.issuer === 'Chase') {
    if (evalResult.count524 >= 5) {
      messages.push({
        level: 'blocked',
        text: `受限于 Chase 5/24（当前 ${evalResult.count524}/24，预计 ${
          useEx ? evalResult.exUnlockDate : evalResult.safeUnlockDate
        } 出狱；Chase 商业卡同样要求个人 <5/24 才能获批）。`,
      });
    }
    const chaseLast30 = profile.cards.filter(
      (c) => c.issuer === 'Chase' && c.kind !== 'au' && isWithinPastDays(c.openedDate, today, 30)
    );
    const chaseBizLast30 = chaseLast30.filter((c) => c.kind === 'business');
    if (target.kind === 'business' && chaseBizLast30.length >= 1) {
      messages.push({
        level: 'blocked',
        text: '30 天内已申请过 Chase 商业卡（违反商卡 1/30 铁律）。',
      });
    } else if (chaseLast30.length >= 2) {
      messages.push({
        level: 'blocked',
        text: '30 天内已批 2 张 Chase 卡（触发 2/30 限制）。',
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
          text: `名下在用 Chase 商业卡已达 ${openBiz.length} 张，近期 Multi-Ink 严打极易被拒，强烈建议先关旧卡并降额度。`,
        });
      }
      if (evalResult.count524 < 5 && personal12m >= 4) {
        messages.push({
          level: 'warn',
          text: `个人信报新户偏密：虽未满 5/24，但近 12 个月已开 ${personal12m} 张个人卡，申 Chase 商卡偶因个人近期新户过多被拒。`,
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
          text: `当前正在持有 ${target.name}，不可重复新申同款（需先降级为 Freedom 系列并等几天系统刷新）。`,
        });
      } else if (sameProductEver) {
        messages.push({
          level: 'warn',
          text: '曾持有过该款蓝宝石：Chase 已取消 48 个月旧规改为弹窗判定（CSP 与 CSR 独立计算），网申若弹窗无奖励可无 HP 退出。',
        });
      } else {
        messages.push({
          level: 'ok',
          text: 'Chase 新规下 CSP 与 CSR 开卡奖彼此独立，即使持另一张也可无损测弹窗资格。',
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
          text: `当前持有在用西南个人卡（${openSwPersonal.card.name}），不可双持两张西南个人卡（冲伴飞票应搭配 1 个人 + 1 商卡）。`,
        });
      } else if (recentSw24) {
        messages.push({
          level: 'warn',
          text: '24 个月内开过西南个人卡，受同系列 24 个月开卡礼冷却限制。',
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
          text: `当前持有个人 IHG 卡（${openIhgPersonal.card.name}），Premier 与 Traveler 个人卡彼此互斥无法再拿开卡礼（但可独立申 IHG 商业卡！）。`,
        });
      } else if (recentIhg24) {
        messages.push({
          level: 'warn',
          text: '24 个月内开过个人 IHG 卡，受个人 IHG 系列 24 个月开卡礼冷却限制（IHG 商业卡不受影响）。',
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
          text: `当前正在持有同款 ${target.name}，不可直接重申拿开卡奖（需先降级/关卡且距上次奖励满 24 个月）。`,
        });
      } else if (sameRecent24) {
        messages.push({
          level: 'warn',
          text: `24 个月内开过同款 ${target.name}，留意同产品 24 个月开卡礼冷却限制。`,
        });
      } else if (target.family === 'chase_united' || target.family === 'chase_avios') {
        const siblingOpen = cardsWithMeta.find(
          ({ card, cat }) =>
            !card.closed && cat?.family === target.family && cat?.id !== target.id
        );
        if (siblingOpen) {
          messages.push({
            level: 'ok',
            text: `已持有的 ${siblingOpen.card.name} 与本卡属独立产品，Chase 允许同时双持并分别拿开卡礼。`,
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
        text: `触发 Amex 同款卡 1/90 防重铁律（即使 NLL 连刷商白/商金/Aspire 也必须间隔 >90 天），${unlock91} 解锁。`,
      });
    }

    if (!isCharge) {
      if (openCredit.length >= 5) {
        messages.push({
          level: 'blocked',
          text: `Amex 信用卡槽已满 (${openCredit.length}/5)，需先关掉一张旧 Amex 信用卡（或致电 877-399-3083 置换卡槽）才能批。`,
        });
      } else if (openCredit.length === 4) {
        messages.push({
          level: 'warn',
          text: '4 卡槽灰度预警：当前已有 4 张在用 Amex 信用卡，2026 部分账户硬上限已下调至 4 槽（若拒可打 877-399-3083 当场关一开一）。',
        });
      }
      const last5 = amexCards.filter(
        (c) => !isAmexChargeCard(c) && isWithinPastDays(c.openedDate, today, 5)
      );
      const last90 = amexCards.filter(
        (c) => !isAmexChargeCard(c) && isWithinPastDays(c.openedDate, today, 90)
      );
      if (last5.length >= 1) {
        messages.push({
          level: 'blocked',
          text: `触发 Amex 信用卡 1/5 冷却，需等 ${formatYmd(
            addDays(parseLocalDate(last5[0].openedDate), 6)
          )}。`,
        });
      }
      if (last90.length >= 2) {
        messages.push({
          level: 'blocked',
          text: `触发 Amex 信用卡 2/90 限制，需等 ${formatYmd(
            addDays(parseLocalDate(last90[1].openedDate), 91)
          )}。`,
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
          text: `Charge 共用 10 槽上限预警：个人与商业 Charge 卡合并共享 10 张总上限（当前已有个人 ${openPersonalCharge.length} + 商卡 ${openBizCharge.length} = ${openTotalCharge}/10），除极少数 NLL 破限外直申易拒，建议先关旧 Charge 卡。`,
        });
      } else if (target.kind === 'personal' && openPersonalCharge.length >= 5) {
        messages.push({
          level: 'warn',
          text: `个人签账卡子上限预警：个人绿/金/白金上限约 ~5 张（当前个人 ${openPersonalCharge.length}/5，个人+商卡共用总槽 ${openTotalCharge}/10），再申个人 Charge 易触发卡槽拒信（剩余槽位仍可申商业 Charge）。`,
        });
      } else if (sameAmexLast90.length === 0) {
        messages.push({
          level: 'ok',
          text: `该卡为 Charge 卡（当前共用总槽 ${openTotalCharge}/10，其中个人 ${openPersonalCharge.length}/5），豁免 Amex 5 信用卡槽、1/5 与 2/90 限制。`,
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
        const names = higherOrSameHeld.map((x) => x.card.name).join(' / ');
        const isPlatCross =
          target.family === 'amex_mr_charge' &&
          target.tierRank === 3 &&
          higherOrSameHeld.some((x) => x.cat?.id !== target.id);
        messages.push({
          level: 'warn',
          text: isPlatCross
            ? `白金家族互通限制：普白、嘉信白 (Schwab) 与大摩白 (MS) 已合并同组，曾持过 ${names} 申其他个人白金大概率无开卡奖（需 NLL）。`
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
          text: '记录中已持过同款 Amex 卡（公开链接受 Lifetime 限制，重申需用 NLL 链接）。',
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
          text: '记录中已持过同款 Hilton 卡（公开链接受 Lifetime 限制，多持/重申需用 NLL 链接）。',
        });
      } else if (!heldSame) {
        messages.push({
          level: 'ok',
          text: 'Hilton 系列不受 Amex 由低到高阶梯锁死，可任意顺序拿开卡奖。',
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
          text: `当前持有在用 Chase 万豪/栗子卡（${openChaseMarriottOrRitz[0].card.name}），无法再拿 Chase 万豪开卡礼。`,
        });
      }
      if (openLegacyAmex95.length > 0) {
        messages.push({
          level: 'blocked',
          text: `30 天互斥红线：当前持有 ${openLegacyAmex95[0].card.name}（老版 $95 Amex 万豪在用期间永久锁死 Boundless 开卡礼，需关卡/升大聪明满 30 天）。`,
        });
      }
      if (recentAmex90.length > 0) {
        const unlock91 = formatYmd(addDays(parseLocalDate(recentAmex90[0].card.openedDate), 91));
        messages.push({
          level: 'blocked',
          text: `90 天跨行互斥：距 Amex 万豪获批未满 90 天（双吃微操需等到第 91 天 ${unlock91}、且对方开卡礼未入账前申请）。`,
        });
      } else if (recent24m.length > 0) {
        messages.push({
          level: 'warn',
          text: `24 个月内开过 ${recent24m[0].card.name}：若 24 个月内拿过其开卡/升级礼，将无法获得 Chase 万豪开卡礼。`,
        });
      } else if (olderOpenAmexMarriott.length > 0 && openLegacyAmex95.length === 0) {
        messages.push({
          level: 'ok',
          text: `已持满 24 个月以上的 ${olderOpenAmexMarriott[0].card.name} 不阻碍新申 Boundless（满 1 年且额度 ≥$10k 可升栗子达成双持）。`,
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
            text: `万豪互斥红线：当前正在持有 ${openChaseNonRitz[0].card.name}（或关/升转卡未满 30 天），直申万豪商卡无开卡礼（若刚升栗子需满 30 天后再申）。`,
          });
        } else if (openChaseRitz.length > 0 && recentChase24m.length === 0) {
          messages.push({
            level: 'ok',
            text: '持有栗子卡 (Ritz) 不阻碍拿 Amex 万豪商卡开卡礼，且可实现个人 15 + 商卡 15 = 30 定级房晚叠加！',
          });
        }
      } else if (openChaseNonRitz.length > 0 || openChaseRitz.length > 0) {
        const blocker = (openChaseRitz[0] ?? openChaseNonRitz[0]).card.name;
        messages.push({
          level: 'blocked',
          text: `万豪互斥红线：当前正在持有 ${blocker}（持有栗子/Chase 万豪个人卡或关/降未满 30 天），直申 ${target.name} 无开卡礼！`,
        });
      }

      if (recentChase90.length > 0) {
        messages.push({
          level: 'blocked',
          text: '距 Chase 万豪卡获批未满 90 天，触发跨行 90 天互斥。',
        });
      } else if (recentChase24m.length > 0) {
        messages.push({
          level: 'warn',
          text: `24 个月内开过 ${recentChase24m[0].card.name}，若 24 个月内拿过其开卡/升级礼将触发弹窗互斥。`,
        });
      }

      if (target.id === 'amex-bevy') {
        const heldBrilliant = marriottHistory.find(({ cat }) => cat?.id === 'amex-brilliant');
        if (heldBrilliant) {
          messages.push({
            level: 'warn',
            text: '已持过大聪明 Brilliant，按阶梯规则再申低一档 Bevy 无开卡奖。',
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
      messages.push({ level: 'blocked', text: citiRule.details.join('；') });
    }
    if (target.id === 'citi-custom-cash') {
      const openCcc = cardsWithMeta.find(
        ({ card, cat }) => !card.closed && card.kind === 'personal' && cat?.id === 'citi-custom-cash'
      );
      if (openCcc) {
        messages.push({
          level: 'blocked',
          text: 'Custom Cash 直申限制：每人仅限直接网申 1 张 Custom Cash；想多持第 2/3 张只能用满 1 年的 Strata / Double Cash 转卡获得。',
        });
      }
    }
    if (target.kind === 'business') {
      const biz95 = profile.cards.filter(
        (c) => c.issuer === 'Citi' && c.kind === 'business' && isWithinPastDays(c.openedDate, today, 95)
      );
      if (biz95.length >= 1) {
        messages.push({
          level: 'blocked',
          text: `触发 Citi 商业卡 1/95 限制，需等到 ${formatYmd(
            addDays(parseLocalDate(biz95[0].openedDate), 96)
          )}。`,
        });
      }
    }
    if (target.family === 'citi_strata') {
      if (p6m >= 2 || p12m >= 4) {
        messages.push({
          level: 'warn',
          text: `送 HP 高危预警：Strata 系列对近期新户/HP 极严苛（当前 ${p6m}/6 · ${p12m}/12），秒拒率极高且 Recon 几乎无法翻盘。`,
        });
      }
      if (target.id === 'citi-strata-elite') {
        messages.push({
          level: 'warn',
          text: 'Strata Elite 提醒：高收入填报较易触发 IRS 4506-C 税表核查，确保填报收入与报税单可印证。',
        });
      }
      const heldSame = cardsWithMeta.find(
        ({ card, cat }) => card.kind !== 'au' && cat?.id === target.id
      );
      if (heldSame) {
        messages.push({
          level: 'warn',
          text: 'Citi Strata 系列已采用同产品 Lifetime 限制（取代旧 48 个月），网申会有弹窗提示有无奖励。',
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
          text: '48 个月内开过同款 Citi AA 卡（含原红飞自动转卡需留意条款），受 48 个月开卡奖冷却限制。',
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

    if (boaRule?.status === 'blocked') {
      messages.push({ level: 'blocked', text: boaRule.details.join('；') });
    } else if (allPersonal12m >= 3 || openBoaPersonalCount >= 4) {
      messages.push({
        level: 'warn',
        text: `高拒率预警：近一年外行新卡已达 ${allPersonal12m} 张且在用 BoA 个人卡 ${openBoaPersonalCount} 张，少砖/普通 Checking 极易因 Too many recent accounts 被拒（通常需 20k~50k+ Preferred Rewards 厚砖或关旧卡 Recon）。`,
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
        text: `24 个月同卡死线：当前正在持有 ${sameOpen.card.name}，不可重复新申同款 Atmos 个人卡。`,
      });
    } else if (sameBoa24m) {
      messages.push({
        level: 'warn',
        text:
          target.id === 'boa-123'
            ? 'BoA 24 个月同卡限制：已持有或 24 个月内开过原版 123 直申会被拒；泥潭解法是申联名马甲版（如 Komen / 校友 123）或由老卡转卡多持。'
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
          text: `Atmos 同系连开限制：近 24 个月内已开过 ${siblingAtmosRecent.card.name}，泥潭大量 DP 反馈一年内连申 Summit 与 Ascent 易被客服以“近期已开过同系 Alaska/Atmos 卡”拒批（需厚砖强推 Recon）。`,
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
        text: `BoA 商卡虽不受个人 2/3/4 限制，但近 60 天内你已连下 ${boaBiz60d.length} 张 BoA 商卡，短期再申易触发人工审核或要求补存款/税表。`,
      });
    } else {
      messages.push({
        level: 'ok',
        text: 'BoA 商业卡走独立审核通道，不受个人卡 2/3/4 与 3/12 (7/12) 额度限制。',
      });
    }
  }

  // 6. Capital One Checks (1/6 + Too many revolving accounts + 48-month Venture upward ladder)
  if (target.issuer === 'CapitalOne') {
    const c1Rule = evalResult.rules.find((r) => r.issuer === 'CapitalOne');
    if (c1Rule?.status === 'blocked') {
      messages.push({ level: 'blocked', text: c1Rule.details.join('；') });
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
          text: `C1 Venture 48 个月向上阶梯规则：近 48 个月内开过 ${higherOrSameVenture48[0].card.name}，向下或同级申 ${target.name} 无开卡奖励（由低向高申 VX 则不受影响）。`,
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
      messages.push({
        level: 'blocked',
        text: `触发 Wells Fargo 半年 1 卡限制 (1/6)，预计 ${formatYmd(
          addDays(parseLocalDate(wf6m[0].openedDate), 184)
        )} 解锁。`,
      });
    } else if (evalResult.count524 >= 6) {
      messages.push({
        level: 'warn',
        text: `隐性 6/24 拒卡预警：当前 24 个月新户达 ${evalResult.count524} 张，泥潭大量 DP 反馈高 N/24 无厚砖直冲 WF 极易秒拒且无人工 Recon 翻盘。`,
      });
    }
  }

  // 8. U.S. Bank (0/6 & 1/12), Barclays (6/24 + active spend), Discover (2-card cap & 12m first card), Bilt 2.0 (Cardless address trap)
  if (target.issuer === 'USBank') {
    const usbRule = evalResult.rules.find((r) => r.issuer === 'USBank');
    if (usbRule?.status === 'warn') {
      messages.push({
        level: 'warn',
        text: `${usbRule.details[0]}；申前务必确认 SageStream / ARS 未冻结。`,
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
        text: `当前 24 个月新户 ${evalResult.count524} 张（超过 Barclays 偏好的 6/24，可能需致电 866-408-4064 挪额度 Recon）。`,
      });
    }
    if (openBarclays.length > 0) {
      messages.push({
        level: 'warn',
        text: `刷卡活跃度提醒：你名下已有在用 Barclays 卡，若长期放抽屉 0 消费，Barclays 极易以“未充分利用现有授信”拒批新卡（申前建议先刷几笔）。`,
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
        text: 'Discover 持卡上限铁律：每人最多同时持有 2 张在用 Discover 个人卡。',
      });
    } else if (recentDiscover12m.length >= 1) {
      messages.push({
        level: 'blocked',
        text: `Discover 首卡满年铁律：第一张 Discover 必须开满 12 个月后才能申请第 2 张（预计 ${formatYmd(
          addDays(parseLocalDate(recentDiscover12m[0].openedDate), 366)
        )} 解锁）。`,
      });
    }
  }
  if (target.issuer === 'Bilt') {
    messages.push({
      level: 'warn',
      text: 'Cardless 地址防坑：网申街道缩写与 Apt/Unit 格式务必与 Experian 信报逐字一致，否则易卡身份验证死锁 45 天；1.0 转 2.0 亦会占用 1 个 5/24 名额。',
    });
  }

  const hasHardBlock = messages.some((m) => m.level === 'blocked');

  // 9. Strategic Next-Step 5/24 Chain-Reaction Insight (When sitting at 4/24 or applying for Biz!)
  if (!hasHardBlock) {
    if (target.reportsToPersonal && evalResult.count524 === 4 && target.issuer !== 'Chase') {
      messages.push({
        level: 'warn',
        text: '顺序提醒：你目前正处 4/24 黄金位！此卡获批上信报后将满 5/24 锁死 Chase；若近期还有想申的 Chase 卡，建议先申 Chase 再申此卡。',
      });
    } else if (!target.reportsToPersonal && evalResult.count524 <= 4) {
      messages.push({
        level: 'ok',
        text: `卡槽优势：该商业卡不上个人信报，获批后你的 5/24 仍保持 ${evalResult.count524}/24。`,
      });
    } else if (target.reportsToPersonal && target.kind === 'business') {
      messages.push({
        level: 'warn',
        text: '罕见商卡预警：该商业卡会上报个人信报，获批后将占用 1 个 Chase 5/24 名额！',
      });
    }
  }

  if (messages.length === 0) {
    messages.push({
      level: 'ok',
      text: '未触发本行频次红线与同家族互斥规则，可结合下方本州信用局建议申请。',
    });
  }

  const verdict: RuleStatus = hasHardBlock
    ? 'blocked'
    : messages.some((m) => m.level === 'warn')
    ? 'warn'
    : 'ok';

  const headline =
    verdict === 'blocked'
      ? '存在硬性拦截红线'
      : verdict === 'warn'
      ? '可尝试 · 留意弹窗或顺序提示'
      : '规则绿灯 · 符合申请条件';

  return { target, verdict, headline, messages };
}

function getRefundRuleNote(issuer: IssuerId): string {
  switch (issuer) {
    case 'Amex':
      return '满 365 天方可动卡（忌刚撸完新报销秒关防 Clawback；接 Retention 须再留 12 个月，间隔 13 个月可再化缘）；账单后 30 天内关卡全退，降级按比例退';
    case 'Chase':
      return '年费账单日后 41 天内降级或关卡全退年费（超期按比例退；转卡不产生新账户不加 5/24）';
    case 'Citi':
      return '渣 IT 转卡生效慢！虽账单后 37 天内退，建议满周年出年费前后尽早处理防拖延反撸';
    case 'BoA':
      return '年费入账后 30 天内关卡或转无年费卡可全额退年费';
    case 'CapitalOne':
      return '年费出账 30 天内关卡全退；降级请查网银内 Upgrade Offer 自助链接';
    default:
      return '满周年且年费账单出账 30 天内联系客服降级或关卡';
  }
}

function getRefundWindowDays(issuer: IssuerId): number {
  if (issuer === 'Chase') return 41;
  if (issuer === 'Citi') return 37;
  return 30;
}

export function computeAnnualFeeTimeline(cards: UserCard[], today = new Date()): AnnualFeeItem[] {
  const activeFeeCards = cards.filter((c) => !c.closed && c.annualFee > 0);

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
      refundRuleNote: getRefundRuleNote(card.issuer),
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
    /platinum|schwab|morgan stanley|hilton|aspire|surpass|brilliant|bevy|blue cash|everyday|delta|商白|商金|商绿|嘉信白|大摩白|大聪明|水钻/.test(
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
  // Ignore comma-formatted large limits like $7,500 or $12,000
  const withoutLargeAmounts = text.replace(/\$\s*\d{1,3},\d{3}\b/g, '');
  const feeMatch = withoutLargeAmounts.match(/\(\s*\$\s*(\d{1,3})\s*\)|\$\s*(\d{1,3})\b/);
  if (!feeMatch) return null;
  return Number(feeMatch[1] ?? feeMatch[2]);
}

function buildUserCardFromNameAndDate(
  rawNameInput: string,
  ymd: string,
  explicitFee: number | null,
  extraClosed = false,
  closedDate?: string
): UserCard | null {
  const cleanedInput = rawNameInput.replace(/[™®©]/g, '').trim();
  const isAu = /\bau\b|副卡|authorized/i.test(cleanedInput);
  const isClosed = extraClosed || Boolean(closedDate) || /closed|已关|关卡/i.test(cleanedInput);

  let strippedName = cleanedInput
    .replace(/\((?:au|副卡|closed|已关|关卡)\)/gi, '')
    .replace(/\(\s*\$\s*\d{1,4}\s*\)/g, '')
    .replace(/\$\s*\d{1,4}(?:\s*\/\s*(?:yr|year|年))?/gi, '')
    .replace(/\b(?:au|closed)\b/gi, '')
    .replace(/副卡|已关卡|已关/g, '')
    .replace(/^[\s,\t|;-]+|[\s,\t|;-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!strippedName) return null;

  // Handle Product Change arrow notation like "Citi AA -> Mile up" or "BoA Alaska -> BoA 123"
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
  };
}

export function mergeImportedCards(existing: UserCard[], incoming: UserCard[]): UserCard[] {
  const result = existing.map((c) => ({ ...c }));

  for (const inc of incoming) {
    const matchIdx = result.findIndex(
      (ex) =>
        ex.openedDate === inc.openedDate &&
        ((ex.catalogId && inc.catalogId && ex.catalogId === inc.catalogId) ||
          ex.name.toLowerCase() === inc.name.toLowerCase()) &&
        ex.annualFee === inc.annualFee
    );

    if (matchIdx >= 0) {
      result[matchIdx] = {
        ...result[matchIdx],
        closed: Boolean(result[matchIdx].closed || inc.closed),
        closedDate: inc.closedDate ?? result[matchIdx].closedDate,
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

    // Check if there is a second date on the same line (e.g. "Aug 4, 2025 - Apr 22, 2026")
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
    } else if (parsed.length > 0 && (lineClosed || hasClosedDateColumnHeader || !parsed[parsed.length - 1].closedDate)) {
      // Bare second date line immediately following a card's Open Date line = Closed Date!
      const prev = parsed[parsed.length - 1];
      if (ymd >= prev.openedDate) {
        prev.closed = true;
        prev.closedDate = ymd;
      }
    }
  }

  return parsed;
}

export function buildIcsContent(items: AnnualFeeItem[], playerLabel: string): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CardPilot//AnnualFeeCalendar//CN',
    'CALSCALE:GREGORIAN',
  ];

  for (const item of items) {
    const dt = item.anniversaryDate.replace(/-/g, '');
    const nextDay = formatYmd(addDays(parseLocalDate(item.anniversaryDate), 1)).replace(/-/g, '');
    const summary = `[${playerLabel}] ${item.card.name} 满周年 ($${item.card.annualFee})`;
    const desc = `满365天防Clawback安全线: ${item.anniversaryDate}\\n退年费窗口参考: ${item.refundWindowEnd}\\n降级建议: ${item.card.downgradeTo}\\n各行规则: ${item.refundRuleNote}`;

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
