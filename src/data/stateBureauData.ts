import type { Bureau, IssuerId } from '../types';

export interface StateInfo {
  code: string;
  name: string;
}

export const US_STATES: StateInfo[] = [
  { code: 'AK', name: 'AK · 阿拉斯加 (Alaska)' },
  { code: 'AL', name: 'AL · 阿拉巴马 (Alabama)' },
  { code: 'AR', name: 'AR · 阿肯色 (Arkansas)' },
  { code: 'AZ', name: 'AZ · 亚利桑那 (Arizona)' },
  { code: 'CA', name: 'CA · 加州 (California)' },
  { code: 'CO', name: 'CO · 科罗拉多 (Colorado)' },
  { code: 'CT', name: 'CT · 康州 (Connecticut)' },
  { code: 'DC', name: 'DC · 华盛顿特区 (D.C.)' },
  { code: 'DE', name: 'DE · 特拉华 (Delaware)' },
  { code: 'FL', name: 'FL · 佛州 (Florida)' },
  { code: 'GA', name: 'GA · 佐治亚 (Georgia)' },
  { code: 'HI', name: 'HI · 夏威夷 (Hawaii)' },
  { code: 'IA', name: 'IA · 爱荷华 (Iowa)' },
  { code: 'ID', name: 'ID · 爱达荷 (Idaho)' },
  { code: 'IL', name: 'IL · 伊利诺伊 (Illinois)' },
  { code: 'IN', name: 'IN · 印第安纳 (Indiana)' },
  { code: 'KS', name: 'KS · 堪萨斯 (Kansas)' },
  { code: 'KY', name: 'KY · 肯塔基 (Kentucky)' },
  { code: 'LA', name: 'LA · 路易斯安那 (Louisiana)' },
  { code: 'MA', name: 'MA · 麻省 (Massachusetts)' },
  { code: 'MD', name: 'MD · 马里兰 (Maryland)' },
  { code: 'ME', name: 'ME · 缅因 (Maine)' },
  { code: 'MI', name: 'MI · 密歇根 (Michigan)' },
  { code: 'MN', name: 'MN · 明尼苏达 (Minnesota)' },
  { code: 'MO', name: 'MO · 密苏里 (Missouri)' },
  { code: 'MS', name: 'MS · 密西西比 (Mississippi)' },
  { code: 'MT', name: 'MT · 蒙大拿 (Montana)' },
  { code: 'NC', name: 'NC · 北卡 (North Carolina)' },
  { code: 'ND', name: 'ND · 北达科他 (North Dakota)' },
  { code: 'NE', name: 'NE · 内布拉斯加 (Nebraska)' },
  { code: 'NH', name: 'NH · 新罕布什尔 (New Hampshire)' },
  { code: 'NJ', name: 'NJ · 新泽西 (New Jersey)' },
  { code: 'NM', name: 'NM · 新墨西哥 (New Mexico)' },
  { code: 'NV', name: 'NV · 内华达 (Nevada)' },
  { code: 'NY', name: 'NY · 纽约 (New York)' },
  { code: 'OH', name: 'OH · 俄亥俄 (Ohio)' },
  { code: 'OK', name: 'OK · 俄克拉荷马 (Oklahoma)' },
  { code: 'OR', name: 'OR · 俄勒冈 (Oregon)' },
  { code: 'PA', name: 'PA · 宾州 (Pennsylvania)' },
  { code: 'RI', name: 'RI · 罗德岛 (Rhode Island)' },
  { code: 'SC', name: 'SC · 南卡 (South Carolina)' },
  { code: 'SD', name: 'SD · 南达科他 (South Dakota)' },
  { code: 'TN', name: 'TN · 田纳西 (Tennessee)' },
  { code: 'TX', name: 'TX · 德州 (Texas)' },
  { code: 'UT', name: 'UT · 犹他 (Utah)' },
  { code: 'VA', name: 'VA · 弗吉尼亚 (Virginia)' },
  { code: 'VT', name: 'VT · 佛蒙特 (Vermont)' },
  { code: 'WA', name: 'WA · 华州 (Washington)' },
  { code: 'WI', name: 'WI · 威斯康星 (Wisconsin)' },
  { code: 'WV', name: 'WV · 西弗吉尼亚 (West Virginia)' },
  { code: 'WY', name: 'WY · 怀俄明 (Wyoming)' },
];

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

const CHASE_RECON_NOTE =
  'Recon：个人 888-270-2127 (借贷部 800-278-8830) · 商卡 800-453-9719 —— 可挪旧卡额度 (总额度上限约年收入 50%) 或剔除副卡；注意 Recon 按申卡当天信报快照判定，30 天内才熬出 5/24 无法靠旧申请翻盘，须次月重申。';

export function getBureauAdvice(state: string, issuer: IssuerId): BureauPullAdvice {
  switch (issuer) {
    case 'Chase': {
      if (CHASE_EQ_PRIMARY.has(state)) {
        return {
          primary: ['EQ', 'EX'],
          secondary: ['TU'],
          tip: `${state} 是少见的 Chase 主拉 Equifax (EQ) 州（偶有 EX 双拉）；出 5/24 务必稳等第 25 个月 1 号，切勿卡第 24 个月初早冲。`,
          recon: CHASE_RECON_NOTE,
        };
      }
      if (CHASE_TU_PRIMARY.has(state)) {
        return {
          primary: ['TU', 'EX'],
          secondary: ['EQ'],
          tip: `${state} 是 Chase 高频拉 TransUnion (TU) 地区；因 TU 抹除 24 个月边界晚于 EX，出 5/24 建议稳等第 25 个月 1 号。`,
          recon: CHASE_RECON_NOTE,
        };
      }
      if (CHASE_EX_EQ_MIXED.has(state)) {
        return {
          primary: ['EX', 'EQ'],
          secondary: ['TU'],
          tip: `${state} 常见 Pull EX 或 EX+EQ（德州/佛州/东南部典型特征）；卡第 24 个月月初冲易在 EQ 翻车，出 5/24 建议稳等第 25 个月 1 号。`,
          recon: CHASE_RECON_NOTE,
        };
      }
      if (CHASE_EX_TU_MIXED.has(state)) {
        return {
          primary: ['EX', 'TU'],
          secondary: ['EQ'],
          tip: `${state} 常见 Pull EX 或 TU（伊州/纽约常见双 Pull）；若压线出 5/24 留意 TU 可能比 EX 晚一个月刷新。`,
          recon: CHASE_RECON_NOTE,
        };
      }
      return {
        primary: ['EX'],
        secondary: ['EQ', 'TU'],
        tip: `${state} 绝大多数 DP 仅单拉 EX；第 24 个月当月 1 号按 EX 出 5/24 成功率极高，但锁 EX 申 Chase 基本无法下卡。`,
        recon: CHASE_RECON_NOTE,
      };
    }

    case 'Amex':
      return {
        primary: ['EX'],
        secondary: ['TU'],
        tip: '全美 95%+ 看 EX。已持卡老户申新卡常仅 Soft Pull（0 HP）；若自行关卡腾卡槽，务必等 5~7 天后端同步后再申，否则仍秒拒 Limit Reached。',
        recon:
          'Recon：新户线 877-399-3083 —— 卡在 4/5 信用卡槽上限被拒时可致电申请「当场关一开一」置换卡槽；弹窗无开卡礼则人工无法破除。',
      };

    case 'Citi': {
      const citiRecon =
        'Recon：800-695-5171 —— 近年人工权限极弱，主要仅用于解冻信报提供临时 PIN 或验证身份，因近期多 HP/新户被拒极难翻盘。';
      if (CITI_EQ_STATES.has(state)) {
        return {
          primary: ['EQ', 'EX'],
          secondary: ['TU'],
          tip: `${state} 常见 Pull EQ 或 EX。Citi 强锁主局不会自动换局（会 Pending 要求给解锁 PIN），且近半年新户 ≥3 或近期有 HP 极易秒拒。`,
          recon: citiRecon,
        };
      }
      if (CITI_TU_STATES.has(state)) {
        return {
          primary: ['EX', 'TU'],
          secondary: ['EQ'],
          tip: `${state} 常见 Pull EX 或 TU。申前尽量保证近 6 个月 0~1 个新 HP。`,
          recon: citiRecon,
        };
      }
      return {
        primary: ['EX'],
        secondary: ['EQ'],
        tip: `${state} 高频只看 EX。实测锁 EX 无法逼 Citi 改拉其他局（客服会要求先解冻 EX），且对近半年多新户（如 3/6）极敏感。`,
        recon: citiRecon,
      };
    }

    case 'BoA': {
      const boaRecon =
        'Recon：若被拒但名下有 BoA Checking/砖或刚搬砖入账，可致电要求重审关联资产；无砖且超 3/12 几乎无法翻盘。';
      if (BOA_TU_STATES.has(state)) {
        return {
          primary: ['EX', 'TU'],
          secondary: ['EQ'],
          tip: `${state} 常见 Pull EX 或 TU。有 BoA Checking 砖可解锁 7/12 宽松线，无砖严格卡 3/12。`,
          recon: boaRecon,
        };
      }
      return {
        primary: ['EX'],
        secondary: ['TU'],
        tip: `${state} 80%+ DP 只看 EX。建议先开 Checking 搬砖再申卡，批卡红线直接从 3/12 放宽至 7/12。`,
        recon: boaRecon,
      };
    }

    case 'CapitalOne':
      return {
        primary: ['EX', 'EQ', 'TU'],
        secondary: [],
        tip: 'C1 默认三局全 Pull。泥潭实测技巧：可尝试「仅锁 EX、解开 EQ+TU」省掉 1 个宝贵的 EX HP（先跑官网 Pre-approval 无损测，YMMV）。',
        recon:
          'Recon 警告：100% 纯算法黑盒审批，客服 0 人工改判权限；网申被拒切勿死磕 Recon（防白吃额外 HP）。',
      };

    case 'USBank': {
      const usbRecon =
        'Recon：800-947-1444 —— 喜提 7-10 天或秒拒常因小局未解或缺乏砖，解冻 SageStream/ARS 后致电人工重审救活率很高。';
      if (USBANK_TU_STATES.has(state)) {
        return {
          primary: ['TU', 'EX'],
          secondary: ['EQ'],
          tip: `${state} 高频拉 TU 或 EX。重点防坑：除对应三大局外，申前务必确认小局 SageStream 与 ARS 未处于冻结状态！`,
          recon: usbRecon,
        };
      }
      if (USBANK_EQ_STATES.has(state)) {
        return {
          primary: ['EQ', 'EX'],
          secondary: ['TU'],
          tip: `${state} 常见拉 EQ 或 EX。务必一并解冻小局 SageStream 与 ARS，且近 6~12 个月新账户越少越稳。`,
          recon: usbRecon,
        };
      }
      return {
        primary: ['TU', 'EX'],
        secondary: ['EQ'],
        tip: '除三大局外，U.S. Bank 常查 SageStream / ARS，锁了小局极易秒拒转人工 Recon。',
        recon: usbRecon,
      };
    }

    case 'Barclays':
      return {
        primary: ['TU'],
        secondary: ['EX'],
        tip: '全美 90%+ 州只拉 TransUnion (TU)，完全不消耗 EX HP；可放心保持 EX 冻结状态申请。',
        recon:
          'Recon：866-408-4064 —— 审单员人工权限极高！准备好航司/酒店真实消费理由并主动提挪旧卡额度，极易当场救活。',
      };

    case 'WellsFargo':
      return {
        primary: ['EX'],
        secondary: ['EQ', 'TU'],
        tip: `${state} 多数看 EX（部分州看 TU/EQ）；除半年限 1 卡 (1/6) 硬规外，WF 极排斥高 N/24（≥6/24 多卡党无砖极易因 24 个月新户过多秒拒）。`,
        recon:
          'Recon：866-412-5956 —— 类似 C1 偏纯系统自动审批，客服几乎无人工推翻拒信权限（仅能核验身份地址）。',
      };

    case 'Bilt':
      return {
        primary: ['EX'],
        secondary: ['EQ', 'TU'],
        tip: 'Bilt 2.0 (Cardless) 主看 EX；重点避坑：网申街道缩写与 Apt/Unit 格式必须与 Experian 信报逐字一致，否则秒拒卡身份验证且须苦等 45~46 天冷却重置！',
        recon:
          '风控：1.0 转 2.0 虽免 HP 但计入新账户占 5/24；对近期多 HP 与高负债率较敏感，纯线上系统无挪额度 Recon。',
      };

    default:
      return {
        primary: ['EX'],
        secondary: ['TU', 'EQ'],
        tip: '申请前建议临时解冻主力信用局，批卡后随手重新 Freeze 防盗用。',
        recon: '收到 Pending 建议等待 1 个工作日后致电银行新账户审核部核验身份。',
      };
  }
}
