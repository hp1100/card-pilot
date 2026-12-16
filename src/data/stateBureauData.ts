import type { Bureau, IssuerId, Language } from '../types';

export interface StateInfo {
  code: string;
  name: string;
  nameEn: string;
}

export const US_STATES: StateInfo[] = [
  { code: 'AK', name: 'AK · 阿拉斯加 (Alaska)', nameEn: 'AK · Alaska' },
  { code: 'AL', name: 'AL · 阿拉巴马 (Alabama)', nameEn: 'AL · Alabama' },
  { code: 'AR', name: 'AR · 阿肯色 (Arkansas)', nameEn: 'AR · Arkansas' },
  { code: 'AZ', name: 'AZ · 亚利桑那 (Arizona)', nameEn: 'AZ · Arizona' },
  { code: 'CA', name: 'CA · 加州 (California)', nameEn: 'CA · California' },
  { code: 'CO', name: 'CO · 科罗拉多 (Colorado)', nameEn: 'CO · Colorado' },
  { code: 'CT', name: 'CT · 康州 (Connecticut)', nameEn: 'CT · Connecticut' },
  { code: 'DC', name: 'DC · 华盛顿特区 (D.C.)', nameEn: 'DC · Washington, D.C.' },
  { code: 'DE', name: 'DE · 特拉华 (Delaware)', nameEn: 'DE · Delaware' },
  { code: 'FL', name: 'FL · 佛州 (Florida)', nameEn: 'FL · Florida' },
  { code: 'GA', name: 'GA · 佐治亚 (Georgia)', nameEn: 'GA · Georgia' },
  { code: 'HI', name: 'HI · 夏威夷 (Hawaii)', nameEn: 'HI · Hawaii' },
  { code: 'IA', name: 'IA · 爱荷华 (Iowa)', nameEn: 'IA · Iowa' },
  { code: 'ID', name: 'ID · 爱达荷 (Idaho)', nameEn: 'ID · Idaho' },
  { code: 'IL', name: 'IL · 伊利诺伊 (Illinois)', nameEn: 'IL · Illinois' },
  { code: 'IN', name: 'IN · 印第安纳 (Indiana)', nameEn: 'IN · Indiana' },
  { code: 'KS', name: 'KS · 堪萨斯 (Kansas)', nameEn: 'KS · Kansas' },
  { code: 'KY', name: 'KY · 肯塔基 (Kentucky)', nameEn: 'KY · Kentucky' },
  { code: 'LA', name: 'LA · 路易斯安那 (Louisiana)', nameEn: 'LA · Louisiana' },
  { code: 'MA', name: 'MA · 麻省 (Massachusetts)', nameEn: 'MA · Massachusetts' },
  { code: 'MD', name: 'MD · 马里兰 (Maryland)', nameEn: 'MD · Maryland' },
  { code: 'ME', name: 'ME · 缅因 (Maine)', nameEn: 'ME · Maine' },
  { code: 'MI', name: 'MI · 密歇根 (Michigan)', nameEn: 'MI · Michigan' },
  { code: 'MN', name: 'MN · 明尼苏达 (Minnesota)', nameEn: 'MN · Minnesota' },
  { code: 'MO', name: 'MO · 密苏里 (Missouri)', nameEn: 'MO · Missouri' },
  { code: 'MS', name: 'MS · 密西西比 (Mississippi)', nameEn: 'MS · Mississippi' },
  { code: 'MT', name: 'MT · 蒙大拿 (Montana)', nameEn: 'MT · Montana' },
  { code: 'NC', name: 'NC · 北卡 (North Carolina)', nameEn: 'NC · North Carolina' },
  { code: 'ND', name: 'ND · 北达科他 (North Dakota)', nameEn: 'ND · North Dakota' },
  { code: 'NE', name: 'NE · 内布拉斯加 (Nebraska)', nameEn: 'NE · Nebraska' },
  { code: 'NH', name: 'NH · 新罕布什尔 (New Hampshire)', nameEn: 'NH · New Hampshire' },
  { code: 'NJ', name: 'NJ · 新泽西 (New Jersey)', nameEn: 'NJ · New Jersey' },
  { code: 'NM', name: 'NM · 新墨西哥 (New Mexico)', nameEn: 'NM · New Mexico' },
  { code: 'NV', name: 'NV · 内华达 (Nevada)', nameEn: 'NV · Nevada' },
  { code: 'NY', name: 'NY · 纽约 (New York)', nameEn: 'NY · New York' },
  { code: 'OH', name: 'OH · 俄亥俄 (Ohio)', nameEn: 'OH · Ohio' },
  { code: 'OK', name: 'OK · 俄克拉荷马 (Oklahoma)', nameEn: 'OK · Oklahoma' },
  { code: 'OR', name: 'OR · 俄勒冈 (Oregon)', nameEn: 'OR · Oregon' },
  { code: 'PA', name: 'PA · 宾州 (Pennsylvania)', nameEn: 'PA · Pennsylvania' },
  { code: 'RI', name: 'RI · 罗德岛 (Rhode Island)', nameEn: 'RI · Rhode Island' },
  { code: 'SC', name: 'SC · 南卡 (South Carolina)', nameEn: 'SC · South Carolina' },
  { code: 'SD', name: 'SD · 南达科他 (South Dakota)', nameEn: 'SD · South Dakota' },
  { code: 'TN', name: 'TN · 田纳西 (Tennessee)', nameEn: 'TN · Tennessee' },
  { code: 'TX', name: 'TX · 德州 (Texas)', nameEn: 'TX · Texas' },
  { code: 'UT', name: 'UT · 犹他 (Utah)', nameEn: 'UT · Utah' },
  { code: 'VA', name: 'VA · 弗吉尼亚 (Virginia)', nameEn: 'VA · Virginia' },
  { code: 'VT', name: 'VT · 佛蒙特 (Vermont)', nameEn: 'VT · Vermont' },
  { code: 'WA', name: 'WA · 华州 (Washington)', nameEn: 'WA · Washington' },
  { code: 'WI', name: 'WI · 威斯康星 (Wisconsin)', nameEn: 'WI · Wisconsin' },
  { code: 'WV', name: 'WV · 西弗吉尼亚 (West Virginia)', nameEn: 'WV · West Virginia' },
  { code: 'WY', name: 'WY · 怀俄明 (Wyoming)', nameEn: 'WY · Wyoming' },
];

export function getStateDisplayName(s: StateInfo, lang: Language = 'zh'): string {
  return lang === 'en' ? s.nameEn : s.name;
}

export interface BureauPullAdvice {
  primary: Bureau[];
  secondary: Bureau[];
  tip: string;
  recon: string;
}

const CHASE_EQ_PRIMARY = new Set(['GA']);
const CHASE_TU_PRIMARY = new Set(['MI']);
const CHASE_EX_EQ_MIXED = new Set(['TX', 'FL', 'NC', 'SC', 'VA', 'MD', 'DC', 'PA', 'AL', 'TN', 'LA', 'OH']);
const CHASE_EX_TU_MIXED = new Set(['IL', 'NY', 'IN', 'WI', 'MO', 'KY']);

const CITI_EQ_STATES = new Set(['GA', 'FL', 'NC', 'SC', 'VA', 'MD', 'DC', 'TX', 'TN', 'PA']);
const CITI_TU_STATES = new Set(['IL', 'MI', 'WI', 'IN']);

const USBANK_TU_STATES = new Set(['CA', 'WA', 'OR', 'IL', 'WI', 'MN', 'OH', 'MI', 'PA', 'NY', 'NJ']);
const USBANK_EQ_STATES = new Set(['GA', 'FL', 'NC', 'SC', 'TX', 'VA']);

const BOA_TU_STATES = new Set(['NY', 'NJ', 'PA', 'MA', 'CT', 'MD', 'VA', 'WA']);

export function isChaseMostlyExOnly(state: string): boolean {
  return (
    !CHASE_EQ_PRIMARY.has(state) &&
    !CHASE_TU_PRIMARY.has(state) &&
    !CHASE_EX_EQ_MIXED.has(state) &&
    !CHASE_EX_TU_MIXED.has(state)
  );
}

const CHASE_RECON_NOTE_ZH =
  'Recon：个人 888-270-2127 (借贷部 800-278-8830) · 商卡 800-453-9719 —— 可挪旧卡额度 (总额度上限约年收入 50%) 或剔除副卡；注意 Recon 按申卡当天信报快照判定，30 天内才熬出 5/24 无法靠旧申请翻盘，须次月重申。';

const CHASE_RECON_NOTE_EN =
  'Recon: Personal 888-270-2127 (Lending 800-278-8830) · Business 800-453-9719 — Reallocate existing CL (total Chase exposure generally capped around ~50% of income) or ask rep to exclude AU cards. Note: Recon evaluates the credit snapshot from your application date; dropping below 5/24 later within 30 days requires a fresh application.';

export function getBureauAdvice(
  state: string,
  issuer: IssuerId,
  lang: Language = 'zh'
): BureauPullAdvice {
  const en = lang === 'en';

  switch (issuer) {
    case 'Chase': {
      const recon = en ? CHASE_RECON_NOTE_EN : CHASE_RECON_NOTE_ZH;
      if (CHASE_EQ_PRIMARY.has(state)) {
        return {
          primary: ['EQ', 'EX'],
          secondary: ['TU'],
          tip: en
            ? `${state} is one of the rare states where Chase primarily pulls Equifax (EQ), occasionally double-pulling EX. Wait until the 1st of the 25th month to clear 5/24 safely — avoid applying on the 24th month.`
            : `${state} 是少见的 Chase 主拉 Equifax (EQ) 州（偶有 EX 双拉）；出 5/24 务必稳等第 25 个月 1 号，切勿卡第 24 个月初早冲。`,
          recon,
        };
      }
      if (CHASE_TU_PRIMARY.has(state)) {
        return {
          primary: ['TU', 'EX'],
          secondary: ['EQ'],
          tip: en
            ? `${state} frequently sees TransUnion (TU) pulls from Chase. Since TU ages off 24-month accounts later than EX, wait until the 1st of the 25th month to exit 5/24 safely.`
            : `${state} 是 Chase 高频拉 TransUnion (TU) 地区；因 TU 抹除 24 个月边界晚于 EX，出 5/24 建议稳等第 25 个月 1 号。`,
          recon,
        };
      }
      if (CHASE_EX_EQ_MIXED.has(state)) {
        return {
          primary: ['EX', 'EQ'],
          secondary: ['TU'],
          tip: en
            ? `Chase commonly pulls EX or EX+EQ in ${state} (typical across TX/FL/Southeast). Applying early on the 1st of the 24th month risks an EQ 5/24 denial — waiting until the 25th month 1st is safest.`
            : `${state} 常见 Pull EX 或 EX+EQ（德州/佛州/东南部典型特征）；卡第 24 个月月初冲易在 EQ 翻车，出 5/24 建议稳等第 25 个月 1 号。`,
          recon,
        };
      }
      if (CHASE_EX_TU_MIXED.has(state)) {
        return {
          primary: ['EX', 'TU'],
          secondary: ['EQ'],
          tip: en
            ? `Chase frequently pulls EX or EX+TU in ${state} (common in IL/NY). Note that TU may refresh 24-month account age one month later than EX when borderline 5/24.`
            : `${state} 常见 Pull EX 或 TU（伊州/纽约常见双 Pull）；若压线出 5/24 留意 TU 可能比 EX 晚一个月刷新。`,
          recon,
        };
      }
      return {
        primary: ['EX'],
        secondary: ['EQ', 'TU'],
        tip: en
          ? `Overwhelming majority of ${state} DPs pull Experian (EX) only. Accounts reliably drop off 5/24 on the 1st of the 24th month on EX, though freezing EX almost always blocks approval.`
          : `${state} 绝大多数 DP 仅单拉 EX；第 24 个月当月 1 号按 EX 出 5/24 成功率极高，但锁 EX 申 Chase 基本无法下卡。`,
        recon,
      };
    }

    case 'Amex':
      return {
        primary: ['EX'],
        secondary: ['TU'],
        tip: en
          ? '95%+ nationwide pulls EX. Existing Amex cardholders usually get a Soft Pull (0 HP) on new apps. If you close a card online to free a slot, wait 5–7 days for backend sync before applying.'
          : '全美 95%+ 看 EX。已持卡老户申新卡常仅 Soft Pull（0 HP）；若自行关卡腾卡槽，务必等 5~7 天后端同步后再申，否则仍秒拒 Limit Reached。',
        recon: en
          ? 'Recon: New Accounts 877-399-3083 — If denied for the 4/5 credit card slot limit, call to close an existing card and swap the slot on the spot; pop-up jail (ineligible for SUB) cannot be overridden manually.'
          : 'Recon：新户线 877-399-3083 —— 卡在 4/5 信用卡槽上限被拒时可致电申请「当场关一开一」置换卡槽；弹窗无开卡礼则人工无法破除。',
      };

    case 'Citi': {
      const citiRecon = en
        ? 'Recon: 800-695-5171 — Manual underwriting discretion is very limited; reps mainly accept temporary unfreeze PINs or verify ID, and velocity/HP denials rarely overturn.'
        : 'Recon：800-695-5171 —— 近年人工权限极弱，主要仅用于解冻信报提供临时 PIN 或验证身份，因近期多 HP/新户被拒极难翻盘。';
      if (CITI_EQ_STATES.has(state)) {
        return {
          primary: ['EQ', 'EX'],
          secondary: ['TU'],
          tip: en
            ? `Citi commonly pulls EQ or EX in ${state}. Freezing the primary bureau will not force a switch (application goes Pending asking for an unfreeze PIN), and ≥3/6 new accounts or recent HPs carry high auto-denial risk.`
            : `${state} 常见 Pull EQ 或 EX。Citi 强锁主局不会自动换局（会 Pending 要求给解锁 PIN），且近半年新户 ≥3 或近期有 HP 极易秒拒。`,
          recon: citiRecon,
        };
      }
      if (CITI_TU_STATES.has(state)) {
        return {
          primary: ['EX', 'TU'],
          secondary: ['EQ'],
          tip: en
            ? `Citi commonly pulls EX or TU in ${state}. Aim for 0–1 recent inquiries in the past 6 months before applying.`
            : `${state} 常见 Pull EX 或 TU。申前尽量保证近 6 个月 0~1 个新 HP。`,
          recon: citiRecon,
        };
      }
      return {
        primary: ['EX'],
        secondary: ['EQ'],
        tip: en
          ? `Citi pulls EX almost exclusively in ${state}. Freezing EX will not force Citi onto another bureau (reps require unfreezing EX), and Citi is highly sensitive to recent velocity (e.g., ≥3/6).`
          : `${state} 高频只看 EX。实测锁 EX 无法逼 Citi 改拉其他局（客服会要求先解冻 EX），且对近半年多新户（如 3/6）极敏感。`,
        recon: citiRecon,
      };
    }

    case 'BoA': {
      const boaRecon = en
        ? 'Recon: If denied despite holding BoA Checking / Merrill assets (or recent deposits), call to request a manual review factoring relationship balances; without deposits, >3/12 rarely overturns.'
        : 'Recon：若被拒但名下有 BoA Checking/砖或刚搬砖入账，可致电要求重审关联资产；无砖且超 3/12 几乎无法翻盘。';
      if (BOA_TU_STATES.has(state)) {
        return {
          primary: ['EX', 'TU'],
          secondary: ['EQ'],
          tip: en
            ? `BoA commonly pulls EX or TU in ${state}. A BoA deposit relationship unlocks the 7/12 rule; non-depositors are strictly capped at 3/12.`
            : `${state} 常见 Pull EX 或 TU。有 BoA Checking 砖可解锁 7/12 宽松线，无砖严格卡 3/12。`,
          recon: boaRecon,
        };
      }
      return {
        primary: ['EX'],
        secondary: ['TU'],
        tip: en
          ? `80%+ of ${state} DPs pull EX only. Opening a BoA Checking account and funding deposits beforehand relaxes the new-account cap from 3/12 to 7/12.`
          : `${state} 80%+ DP 只看 EX。建议先开 Checking 搬砖再申卡，批卡红线直接从 3/12 放宽至 7/12。`,
        recon: boaRecon,
      };
    }

    case 'CapitalOne':
      return {
        primary: ['EX', 'EQ', 'TU'],
        secondary: [],
        tip: en
          ? 'Capital One triple-pulls all 3 bureaus by default. Community tactic: try freezing EX while leaving EQ+TU thawed to save an EX inquiry (always run the soft-pull Pre-approval tool first, YMMV).'
          : 'C1 默认三局全 Pull。泥潭实测技巧：可尝试「仅锁 EX、解开 EQ+TU」省掉 1 个宝贵的 EX HP（先跑官网 Pre-approval 无损测，YMMV）。',
        recon: en
          ? 'Recon Warning: 100% automated black-box underwriting with zero manual override authority. Do not push for Recon after a denial — it only risks wasting extra hard pulls.'
          : 'Recon 警告：100% 纯算法黑盒审批，客服 0 人工改判权限；网申被拒切勿死磕 Recon（防白吃额外 HP）。',
      };

    case 'USBank': {
      const usbRecon = en
        ? 'Recon: 800-947-1444 — 7–10 day messages or instant denials often stem from frozen secondary bureaus or no prior relationship; unfreezing SageStream/ARS and calling Recon has a strong approval rate.'
        : 'Recon：800-947-1444 —— 喜提 7-10 天或秒拒常因小局未解或缺乏砖，解冻 SageStream/ARS 后致电人工重审救活率很高。';
      if (USBANK_TU_STATES.has(state)) {
        return {
          primary: ['TU', 'EX'],
          secondary: ['EQ'],
          tip: en
            ? `U.S. Bank frequently pulls TU or EX in ${state}. Key reminder: ensure secondary bureaus SageStream and ARS are unfrozen before applying!`
            : `${state} 高频拉 TU 或 EX。重点防坑：除对应三大局外，申前务必确认小局 SageStream 与 ARS 未处于冻结状态！`,
          recon: usbRecon,
        };
      }
      if (USBANK_EQ_STATES.has(state)) {
        return {
          primary: ['EQ', 'EX'],
          secondary: ['TU'],
          tip: en
            ? `U.S. Bank commonly pulls EQ or EX in ${state}. Also unfreeze secondary bureaus SageStream and ARS, and keep 6–12 month velocity minimal.`
            : `${state} 常见拉 EQ 或 EX。务必一并解冻小局 SageStream 与 ARS，且近 6~12 个月新账户越少越稳。`,
          recon: usbRecon,
        };
      }
      return {
        primary: ['TU', 'EX'],
        secondary: ['EQ'],
        tip: en
          ? 'Beyond the big 3 bureaus, U.S. Bank frequently checks SageStream and ARS — keeping them frozen often triggers instant denial requiring manual Recon.'
          : '除三大局外，U.S. Bank 常查 SageStream / ARS，锁了小局极易秒拒转人工 Recon。',
        recon: usbRecon,
      };
    }

    case 'Barclays':
      return {
        primary: ['TU'],
        secondary: ['EX'],
        tip: en
          ? '90%+ of states pull TransUnion (TU) exclusively, sparing your EX report — you can safely keep EX frozen while applying.'
          : '全美 90%+ 州只拉 TransUnion (TU)，完全不消耗 EX HP；可放心保持 EX 冻结状态申请。',
        recon: en
          ? 'Recon: 866-408-4064 — Underwriters have generous manual authority! Prepare clear travel/spend rationale and offer to shift credit limits from existing Barclays cards.'
          : 'Recon：866-408-4064 —— 审单员人工权限极高！准备好航司/酒店真实消费理由并主动提挪旧卡额度，极易当场救活。',
      };

    case 'WellsFargo':
      return {
        primary: ['EX'],
        secondary: ['EQ', 'TU'],
        tip: en
          ? `${state} mostly pulls EX (occasionally TU/EQ). Beyond the strict 1/6 rule (1 WF card per 6 months), WF heavily penalizes ≥6/24 velocity unless backed by significant WF deposits.`
          : `${state} 多数看 EX（部分州看 TU/EQ）；除半年限 1 卡 (1/6) 硬规外，WF 极排斥高 N/24（≥6/24 多卡党无砖极易因 24 个月新户过多秒拒）。`,
        recon: en
          ? 'Recon: 866-412-5956 — Largely system-driven like Capital One; reps rarely overturn velocity denials (mostly limited to ID/address verification).'
          : 'Recon：866-412-5956 —— 类似 C1 偏纯系统自动审批，客服几乎无人工推翻拒信权限（仅能核验身份地址）。',
      };

    case 'Bilt':
      return {
        primary: ['EX'],
        secondary: ['EQ', 'TU'],
        tip: en
          ? 'Bilt 2.0 (Cardless) primarily pulls EX. Critical pitfall: your street abbreviation and Apt/Unit formatting must match your Experian report character-for-character, or ID verification fails with a 45–46 day lockout!'
          : 'Bilt 2.0 (Cardless) 主看 EX；重点避坑：网申街道缩写与 Apt/Unit 格式必须与 Experian 信报逐字一致，否则秒拒卡身份验证且须苦等 45~46 天冷却重置！',
        recon: en
          ? 'Underwriting: Bilt 1.0 → 2.0 migration skips an HP but reports as a new tradeline (counts toward 5/24); sensitive to recent HPs/utilization with no credit-reallocation Recon.'
          : '风控：1.0 转 2.0 虽免 HP 但计入新账户占 5/24；对近期多 HP 与高负债率较敏感，纯线上系统无挪额度 Recon。',
      };

    default:
      return {
        primary: ['EX'],
        secondary: ['TU', 'EQ'],
        tip: en
          ? 'Temporarily thaw your primary bureau before applying and re-freeze immediately after approval.'
          : '申请前建议临时解冻主力信用局，批卡后随手重新 Freeze 防盗用。',
        recon: en
          ? 'If Pending, wait 1 business day and call the issuer’s New Accounts department to verify identity.'
          : '收到 Pending 建议等待 1 个工作日后致电银行新账户审核部核验身份。',
      };
  }
}
