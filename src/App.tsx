import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Clock,
  Download,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { CARD_CATALOG, ISSUER_BADGE_COLORS, ISSUER_LABELS } from './data/cardCatalog';
import { getBureauAdvice, isChaseMostlyExOnly, US_STATES } from './data/stateBureauData';
import type {
  AmexSlotType,
  AppStorage,
  CardKind,
  CatalogCard,
  IssuerId,
  ProfileData,
  RuleStatus,
  UserCard,
} from './types';
import {
  buildIcsContent,
  checkTargetCardEligibility,
  computeAnnualFeeTimeline,
  evaluateAllRules,
  findCatalogCardByText,
  formatYmd,
  get524DropDates,
  inferIssuerFromName,
  isCardIn524,
  mergeImportedCards,
  parseBulkPasteLines,
} from './utils/ruleEngine';

const STORAGE_KEY = 'card_pilot_v1';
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

function createEmptyProfile(): ProfileData {
  return {
    state: 'CA',
    hasBoaRelationship: true,
    excludeAuFrom524: false,
    cards: [],
  };
}

function migrateProfileCards(cards: UserCard[]): UserCard[] {
  return cards.map((c) => {
    const cat = c.catalogId
      ? CARD_CATALOG.find((x) => x.id === c.catalogId)
      : findCatalogCardByText(c.name);
    if (!cat) return c;
    return {
      ...c,
      catalogId: cat.id,
      downgradeTo: cat.downgradeTo,
      amexSlot: c.amexSlot ?? cat.amexSlot,
    };
  });
}

function loadInitialStorage(): AppStorage {
  try {
    // Automatically wipe any previously pre-seeded test data once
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

const STATUS_STYLES: Record<RuleStatus, { dot: string; badge: string; text: string }> = {
  ok: {
    dot: 'bg-emerald-500',
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    text: '可申',
  },
  warn: {
    dot: 'bg-amber-500',
    badge: 'bg-amber-50 text-amber-700 border-amber-200',
    text: '留意',
  },
  blocked: {
    dot: 'bg-rose-500',
    badge: 'bg-rose-50 text-rose-700 border-rose-200',
    text: '受限',
  },
};

type WalletFilter = 'all' | 'in524' | 'active' | 'business' | 'closed';

export const App: React.FC = () => {
  const [store, setStore] = useState<AppStorage>(() => loadInitialStorage());
  const [selectedBureauIssuer, setSelectedBureauIssuer] = useState<IssuerId>('Chase');
  const [issuerFilterMode, setIssuerFilterMode] = useState<'single' | 'other_group'>('single');
  const [targetCardId, setTargetCardId] = useState<string>('');
  const [walletFilter, setWalletFilter] = useState<WalletFilter>('all');
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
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

  // Bulk paste drawer state
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const walletMenuRef = useRef<HTMLDivElement | null>(null);
  const feeSectionRef = useRef<HTMLElement | null>(null);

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
        c.issuer.toLowerCase().includes(q) ||
        c.aliases.some((a) => a.includes(q))
    ).slice(0, 8);
  }, [query]);

  const handleSelectCatalog = (item: CatalogCard) => {
    setPickedCatalog(item);
    setQuery(item.name);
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
      pickedCatalog && pickedCatalog.name === cleanName
        ? pickedCatalog
        : findCatalogCardByText(cleanName);

    const issuer: IssuerId = matched ? matched.issuer : inferIssuerFromName(cleanName);
    const resolvedKind: CardKind = pickedCatalog ? kind : matched && kind === 'personal' ? matched.kind : kind;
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
      name: matched && !pickedCatalog && cleanName.length <= 8 ? matched.name : cleanName,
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
  };

  const handleBulkImport = () => {
    const imported = parseBulkPasteLines(pasteText);
    if (imported.length === 0) return;
    updateProfile({ cards: mergeImportedCards(profile.cards, imported) });
    setPasteText('');
    setPasteOpen(false);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `card-pilot-backup-${formatYmd(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as AppStorage;
        if (parsed && parsed.P1 && parsed.P2) {
          setStore({
            ...parsed,
            P1: { ...parsed.P1, cards: migrateProfileCards(parsed.P1.cards || []) },
            P2: { ...parsed.P2, cards: migrateProfileCards(parsed.P2.cards || []) },
          });
        }
      } catch {
        alert('JSON 文件格式不正确');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const today = useMemo(() => new Date(), []);
  const useEx = isChaseMostlyExOnly(profile.state);

  const evaluation = useMemo(() => evaluateAllRules(profile, today), [profile, today]);
  const feeTimeline = useMemo(
    () => computeAnnualFeeTimeline(profile.cards, today),
    [profile.cards, today]
  );
  const bureauAdvice = useMemo(
    () => getBureauAdvice(profile.state, selectedBureauIssuer),
    [profile.state, selectedBureauIssuer]
  );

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
    return checkTargetCardEligibility(target, profile, today);
  }, [targetCardId, profile, today]);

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
      if (isCardIn524(c, today, profile.excludeAuFrom524, useEx)) in524++;
      if (c.closed) closed++;
      else active++;
      if (c.kind === 'business') business++;
    }
    return { all: sortedCards.length, in524, active, business, closed };
  }, [sortedCards, today, profile.excludeAuFrom524, useEx]);

  const filteredCards = useMemo(() => {
    switch (walletFilter) {
      case 'in524':
        return sortedCards.filter((c) => isCardIn524(c, today, profile.excludeAuFrom524, useEx));
      case 'active':
        return sortedCards.filter((c) => !c.closed);
      case 'business':
        return sortedCards.filter((c) => c.kind === 'business');
      case 'closed':
        return sortedCards.filter((c) => Boolean(c.closed));
      default:
        return sortedCards;
    }
  }, [sortedCards, walletFilter, today, profile.excludeAuFrom524, useEx]);

  const urgentFeeItems = useMemo(
    () => feeTimeline.filter((item) => item.daysFromToday <= 30),
    [feeTimeline]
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

  const isAddFormOpen = profile.cards.length < 3 || addFormManualOpen;

  const handleJumpToFees = () => {
    feeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setFeeHighlight(true);
    window.setTimeout(() => setFeeHighlight(false), 1800);
  };

  const groupedTargetOptions = useMemo(() => {
    const activeCards = CARD_CATALOG.filter((c) => !c.discontinued);
    if (issuerFilterMode === 'single') {
      const issuerCards = activeCards.filter((c) => c.issuer === selectedBureauIssuer);
      const personal = issuerCards.filter((c) => c.kind === 'personal');
      const business = issuerCards.filter((c) => c.kind === 'business');
      const groups: { label: string; cards: CatalogCard[] }[] = [];
      if (personal.length > 0) {
        groups.push({
          label: `${ISSUER_LABELS[selectedBureauIssuer]} · 个人卡`,
          cards: personal,
        });
      }
      if (business.length > 0) {
        groups.push({
          label: `${ISSUER_LABELS[selectedBureauIssuer]} · 商业卡`,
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
      label: ISSUER_LABELS[issuerId],
      cards,
    }));
    return { groups, totalCount: otherCards.length };
  }, [issuerFilterMode, selectedBureauIssuer]);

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
    const content = buildIcsContent(feeTimeline, store.activePlayer);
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

  return (
    <div className="min-h-screen text-slate-900">
      {/* Top Bar */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="font-semibold tracking-tight text-base text-slate-900">
              Card Pilot
            </span>
            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs text-slate-500 bg-slate-100">
              <Lock className="w-3 h-3 text-emerald-600" />
              纯本地存储 · 申卡排雷与降级日历
            </span>
          </div>

          <div className="flex items-center gap-2">
            {/* P1 / P2 Switch */}
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
              {(['P1', 'P2'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setStore((prev) => ({ ...prev, activePlayer: p }))}
                  className={`px-2.5 py-1 rounded-md transition ${
                    store.activePlayer === p
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            {/* State Selector */}
            <select
              aria-label="所在州"
              value={profile.state}
              onChange={(e) => updateProfile({ state: e.target.value })}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 focus:outline-none focus:border-slate-400 max-w-[130px] sm:max-w-[175px]"
            >
              {US_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </select>

            {/* Paste & Backup */}
            <button
              type="button"
              onClick={() => setPasteOpen((v) => !v)}
              className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1"
            >
              <ClipboardPaste className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden sm:inline">批量粘贴</span>
            </button>

            <button
              type="button"
              onClick={handleExportJson}
              title="导出 JSON 备份"
              className="h-8 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-600 inline-flex items-center"
            >
              <Download className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="恢复 JSON 备份"
              className="h-8 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-600 inline-flex items-center"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              onChange={handleImportJson}
              className="hidden"
            />
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-4 py-6">
        {/* Optional Slide-down Bulk Paste Box */}
        {pasteOpen && (
          <div className="mb-5 bg-white border border-slate-200 rounded-xl p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-slate-700">
                粘贴表格或信报记录（每行含「卡名 + 开卡日期」，支持中英文日期、Credit Karma 格式及已关/副卡标记）
              </span>
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                className="text-xs text-slate-400 hover:text-slate-600"
              >
                收起
              </button>
            </div>
            <textarea
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={`示例：\nCSR\t2025-04-12\nAmex Business Platinum, Opened Oct 20, 2025\n蓝宝石 2025年8月15日`}
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs font-mono focus:outline-none focus:border-slate-400"
            />
            <div className="mt-2 flex items-center justify-between">
              <span className="text-xs text-slate-400">
                支持 YYYY-MM-DD / MM/DD/YYYY / Apr 12, 2025 / 2025年4月 及副卡 (AU)、已关 (closed)
              </span>
              <button
                type="button"
                onClick={handleBulkImport}
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
              >
                识别并导入
              </button>
            </div>
          </div>
        )}

        {/* Optional Full-Width Dismissible Urgent Fee Banner (Keeps Left & Right Columns 100% Aligned) */}
        {showUrgentFeeBanner && (
          <div className="mb-5 flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl border border-amber-200 bg-amber-50/80 text-xs text-amber-900">
            <button
              type="button"
              onClick={handleJumpToFees}
              className="flex-1 min-w-0 text-left flex items-center justify-between gap-3 hover:opacity-85 transition"
            >
              <span className="flex items-center gap-2 min-w-0 truncate tabular-nums">
                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="truncate">
                  <span className="font-semibold">年费窗口：</span>
                  {urgentFeeItems
                    .slice(0, 2)
                    .map((item) =>
                      item.daysFromToday === 0
                        ? `${item.card.name} ($${item.card.annualFee}) 今日满周年`
                        : item.daysFromToday < 0
                        ? `${item.card.name} ($${item.card.annualFee}) 已满周年 ${Math.abs(
                            item.daysFromToday
                          )} 天`
                        : `${item.daysFromToday} 天后 ${item.card.name} ($${item.card.annualFee})`
                    )
                    .join(' · ')}
                  {urgentFeeItems.length > 2 ? ` 等 ${urgentFeeItems.length} 项` : ''}
                </span>
              </span>
              <span className="shrink-0 font-medium text-amber-700">查看降级 ↓</span>
            </button>
            <button
              type="button"
              onClick={handleDismissFeeBanner}
              aria-label="关闭年费提醒"
              title="今日关闭此提醒"
              className="shrink-0 p-1 rounded-md text-amber-700/60 hover:text-amber-900 hover:bg-amber-100/70 transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:min-h-[540px]">
          {/* LEFT COLUMN: Card Wallet (Matches Right Column Top & Bottom Edges Flush on Desktop) */}
          <div className="lg:col-span-5 lg:relative">
            <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:absolute lg:inset-0">
              <div className="shrink-0 flex items-center justify-between mb-2.5">
              <h2 className="text-sm font-semibold text-slate-900">
                {store.activePlayer} 卡包
                <span className="ml-1.5 text-xs font-normal text-slate-400 tabular-nums">
                  ({profile.cards.length})
                </span>
              </h2>
              <div className="flex items-center gap-1.5">
                {profile.cards.length >= 3 && (
                  <button
                    type="button"
                    onClick={() => setAddFormManualOpen((v) => !v)}
                    className={`h-7 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 transition ${
                      addFormManualOpen
                        ? 'border-slate-300 bg-slate-100 text-slate-700'
                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    {addFormManualOpen ? (
                      <>
                        <X className="w-3 h-3" />
                        收起
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        添加
                      </>
                    )}
                  </button>
                )}
                {profile.cards.length > 0 && (
                  <div ref={walletMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setWalletMenuOpen((v) => !v)}
                      aria-label="卡包更多操作"
                      title="更多操作"
                      className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                    {walletMenuOpen && (
                      <div className="absolute right-0 z-20 mt-1 w-36 rounded-lg border border-slate-200 bg-white shadow-md py-1 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setWalletMenuOpen(false);
                            if (confirm(`确定清空 ${store.activePlayer} 当前所有卡片吗？`)) {
                              updateProfile({ cards: [] });
                              setWalletFilter('all');
                            }
                          }}
                          className="w-full px-3 py-1.5 text-left text-rose-600 hover:bg-rose-50"
                        >
                          清空当前卡包
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Inline Quick-Add Form (Auto-open for new/empty wallets, toggleable when >= 3 cards) */}
            {isAddFormOpen && (
              <form
                onSubmit={handleAddCard}
                className="shrink-0 space-y-2 pb-3 mb-2.5 border-b border-slate-100"
              >
                <div ref={searchBoxRef} className="relative">
                  <input
                    type="text"
                    value={query}
                    onFocus={() => setDropdownOpen(true)}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setPickedCatalog(null);
                      setDropdownOpen(true);
                    }}
                    placeholder="搜简称或输入卡名（如 CSR / 水钻 / 大聪明 / 商白 / CIC）"
                    className="w-full h-8 rounded-lg border border-slate-200 px-2.5 text-xs focus:outline-none focus:border-slate-400"
                  />
                  {dropdownOpen && suggestions.length > 0 && (
                    <div className="absolute z-20 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-md max-h-60 overflow-y-auto py-1">
                      {suggestions.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelectCatalog(item)}
                          className="w-full px-3 py-1.5 text-left hover:bg-slate-50 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate font-medium text-slate-800">{item.name}</span>
                          <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">
                            {item.kind === 'business' ? '商卡' : '个人'} · ${item.annualFee}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={openedDate}
                    onChange={(e) => setOpenedDate(e.target.value)}
                    className="h-8 w-[124px] shrink-0 rounded-lg border border-slate-200 px-1.5 text-xs text-slate-700 tabular-nums focus:outline-none focus:border-slate-400"
                  />

                  <select
                    value={kind}
                    onChange={(e) => setKind(e.target.value as CardKind)}
                    className="h-8 shrink-0 rounded-lg border border-slate-200 bg-white px-1.5 text-xs text-slate-700 focus:outline-none focus:border-slate-400"
                  >
                    <option value="personal">个人</option>
                    <option value="business">商卡</option>
                    <option value="au">副卡</option>
                  </select>

                  <div className="flex items-center h-8 shrink-0 rounded-lg border border-slate-200 px-1.5 text-xs text-slate-500 w-[72px]">
                    <span className="mr-0.5">$</span>
                    <input
                      type="number"
                      min={0}
                      value={annualFee}
                      onChange={(e) => setAnnualFee(e.target.value)}
                      placeholder="年费"
                      title="年费 (美元)"
                      className="w-full text-slate-800 tabular-nums focus:outline-none"
                    />
                  </div>

                  {inferredCustomIssuer === 'Amex' && !pickedCatalog && (
                    <select
                      value={amexSlot}
                      onChange={(e) => setAmexSlot(e.target.value as AmexSlotType)}
                      className="h-8 shrink-0 rounded-lg border border-slate-200 bg-white px-1.5 text-xs text-slate-700"
                    >
                      <option value="credit">信用卡</option>
                      <option value="charge">Charge</option>
                    </select>
                  )}

                  <button
                    type="submit"
                    disabled={!query.trim()}
                    className="ml-auto h-8 px-2.5 shrink-0 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加
                  </button>
                </div>
              </form>
            )}

            {/* Filter Capsules (Only when >= 5 cards to stay ultra-clean) */}
            {sortedCards.length >= 5 && (
              <div className="shrink-0 pb-2 border-b border-slate-100 flex items-center gap-1 flex-wrap">
                {(
                  [
                    { id: 'all' as const, label: '全部', count: walletCounts.all, show: true },
                    {
                      id: 'in524' as const,
                      label: '占 5/24',
                      count: walletCounts.in524,
                      show: true,
                    },
                    { id: 'active' as const, label: '在用', count: walletCounts.active, show: true },
                    {
                      id: 'business' as const,
                      label: '商卡',
                      count: walletCounts.business,
                      show: walletCounts.business > 0 || walletFilter === 'business',
                    },
                    {
                      id: 'closed' as const,
                      label: '已关',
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
                        className={`px-2 py-0.5 rounded-md text-[11px] tabular-nums transition ${
                          active
                            ? 'bg-slate-900 text-white font-medium'
                            : 'text-slate-500 hover:bg-slate-100'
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
              <div className="py-10 text-center">
                <p className="text-xs text-slate-400 mb-3">
                  添加你的信用卡，自动测算 5/24、家族互斥、各州锁局与退年费窗口
                </p>
                <button
                  type="button"
                  onClick={() => updateProfile({ cards: buildSampleCards(today) })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700"
                >
                  <Sparkles className="w-3.5 h-3.5 text-slate-500" />
                  载入示例卡包看效果
                </button>
              </div>
            ) : filteredCards.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                当前筛选下无卡片 ·{' '}
                <button
                  type="button"
                  onClick={() => setWalletFilter('all')}
                  className="text-slate-700 underline hover:text-slate-900"
                >
                  查看全部
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 mt-1 flex-1 min-h-0 overflow-y-auto max-h-[480px] lg:max-h-none">
                {filteredCards.map((card) => {
                  const in524 = isCardIn524(card, today, profile.excludeAuFrom524, useEx);
                  const { exDrop, safeDrop } = get524DropDates(card.openedDate);
                  const dropStr = formatYmd(useEx ? exDrop : safeDrop).slice(0, 7);
                  const isEditing = editingId === card.id;

                  return (
                    <li
                      key={card.id}
                      className={`group py-2.5 ${card.closed ? 'opacity-55' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                                ISSUER_BADGE_COLORS[card.issuer]
                              }`}
                            >
                              {ISSUER_LABELS[card.issuer]}
                            </span>
                            <span
                              title={card.name}
                              className={`min-w-0 truncate text-xs font-medium ${
                                card.closed ? 'line-through text-slate-500' : 'text-slate-900'
                              }`}
                            >
                              {card.name}
                            </span>
                            {card.closed && (
                              <span className="shrink-0 px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-500">
                                已关
                              </span>
                            )}
                          </div>

                          {!isEditing && (
                            <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400 tabular-nums flex-wrap">
                              <span>
                                {card.openedDate}
                                {card.closed && card.closedDate ? ` → ${card.closedDate}` : ''}
                              </span>
                              {card.annualFee > 0 && !card.closed && (
                                <span>· ${card.annualFee}/年</span>
                              )}
                              {card.kind === 'business' && !card.reportsToPersonal && (
                                <span className="text-slate-500">· 商卡不占 5/24</span>
                              )}
                              {card.kind === 'business' && card.reportsToPersonal && (
                                <span className="text-amber-600">· 商卡上个人信报</span>
                              )}
                              {card.kind === 'au' && <span className="text-amber-600">· 副卡</span>}
                              {in524 && (
                                <span className="text-blue-600">· 占 5/24 ({dropStr} 出)</span>
                              )}
                            </div>
                          )}
                        </div>

                        {!isEditing && (
                          <div className="flex items-center gap-1 shrink-0">
                            {/* Mobile subtle edit trigger */}
                            <button
                              type="button"
                              onClick={() => startEditCard(card)}
                              className="sm:hidden p-1 text-slate-300 hover:text-slate-600"
                              title="编辑或更改状态"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>

                            {/* Desktop hover-only actions: zero resting noise on active cards */}
                            <div className="hidden sm:flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                              <button
                                type="button"
                                onClick={() => startEditCard(card)}
                                className="p-1 text-slate-400 hover:text-slate-700"
                                title="修改日期或年费"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleClosed(card.id)}
                                className="px-1.5 py-0.5 rounded border border-slate-200 text-[11px] text-slate-500 hover:bg-slate-50 bg-white"
                                title="已关卡仍计入 24 个月内 5/24，但释放卡槽与年费提醒"
                              >
                                {card.closed ? '恢复在用' : '标为已关'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteCard(card.id)}
                                className="p-1 text-slate-400 hover:text-rose-500"
                                title="删除"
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
                            className="h-7 rounded border border-slate-200 px-1.5 text-xs tabular-nums"
                          />
                          <select
                            value={editKind}
                            onChange={(e) => setEditKind(e.target.value as CardKind)}
                            className="h-7 rounded border border-slate-200 bg-white px-1.5 text-xs"
                          >
                            <option value="personal">个人</option>
                            <option value="business">商卡</option>
                            <option value="au">副卡</option>
                          </select>
                          <div className="flex items-center h-7 rounded border border-slate-200 px-1.5 text-xs w-20">
                            <span className="text-slate-400 mr-0.5">$</span>
                            <input
                              type="number"
                              min={0}
                              value={editFee}
                              onChange={(e) => setEditFee(e.target.value)}
                              className="w-full tabular-nums focus:outline-none"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              handleToggleClosed(card.id);
                              setEditingId(null);
                            }}
                            className="h-7 px-2 rounded border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs"
                          >
                            {card.closed ? '恢复在用' : '标已关'}
                          </button>
                          <button
                            type="button"
                            onClick={() => saveEditCard(card)}
                            className="h-7 px-2 rounded bg-slate-900 text-white text-xs inline-flex items-center gap-0.5"
                          >
                            <Check className="w-3 h-3" />
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCard(card.id)}
                            className="h-7 px-1.5 rounded border border-slate-200 text-rose-500 hover:bg-rose-50 text-xs inline-flex items-center"
                            title="删除卡片"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="h-7 px-1.5 rounded border border-slate-200 text-slate-500 text-xs inline-flex items-center"
                          >
                            <X className="w-3 h-3" />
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

          {/* RIGHT COLUMN: 2 Clean Diagnostic Cards */}
          <div className="lg:col-span-7 flex flex-col gap-5">
            {/* CARD 1: All-Issuer Velocity Rules + Optional Target Card Pre-flight */}
            <section className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-semibold text-slate-900">各行申卡红线</h2>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {evaluation.rules.map((rule) => {
                  const st = STATUS_STYLES[rule.status];
                  const isSelected = BIG_FIVE_ISSUERS.has(rule.issuer)
                    ? selectedBureauIssuer === rule.issuer
                    : !BIG_FIVE_ISSUERS.has(selectedBureauIssuer);
                  return (
                    <button
                      key={rule.issuer}
                      type="button"
                      onClick={() => handleSelectRuleTile(rule.issuer)}
                      className={`text-left rounded-lg border p-3 transition ${
                        isSelected
                          ? 'border-slate-900 bg-slate-50/70'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span className="text-xs font-medium text-slate-600">{rule.label}</span>
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${st.badge}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                          {st.text}
                        </span>
                      </div>
                      <div className="text-base font-semibold text-slate-900 tabular-nums">
                        {rule.headline}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 truncate">
                        {rule.subline}
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedRuleSummary && (
                <div className="mt-3 pt-3 border-t border-slate-100">
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedRuleSummary.metrics.map((m) => {
                      const chipTone =
                        m.status === 'blocked'
                          ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                          : m.status === 'warn'
                          ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                          : 'bg-slate-50 border-slate-200/80 text-slate-800';
                      return (
                        <div
                          key={m.label}
                          className={`px-2.5 py-1 rounded-lg border text-xs tabular-nums inline-flex items-center gap-1.5 ${chipTone}`}
                        >
                          <span className="text-slate-500">{m.label}</span>
                          <span className="font-semibold">{m.value}</span>
                        </div>
                      );
                    })}

                    {selectedRuleSummary.issuer === 'BoA' && (
                      <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={profile.hasBoaRelationship}
                          onChange={(e) => updateProfile({ hasBoaRelationship: e.target.checked })}
                          className="rounded border-slate-300"
                        />
                        <span>有 BoA 厚砖/PR (7/12)</span>
                      </label>
                    )}

                    {selectedRuleSummary.issuer === 'Chase' &&
                      (evaluation.auIn524 > 0 || profile.excludeAuFrom524) && (
                        <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={profile.excludeAuFrom524}
                            onChange={(e) => updateProfile({ excludeAuFrom524: e.target.checked })}
                            className="rounded border-slate-300"
                          />
                          <span>Recon 剔除副卡</span>
                        </label>
                      )}
                  </div>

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
                              : 'text-slate-500'
                          }`}
                        >
                          · {al.text}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Compact Single-Line Target Card Pre-flight Selector (Scoped to Selected Issuer) */}
              <div className="mt-3 pt-3 border-t border-slate-100">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-500 shrink-0">
                    {issuerFilterMode === 'single'
                      ? `模拟申 ${ISSUER_LABELS[selectedBureauIssuer]}：`
                      : '模拟申其他行：'}
                  </span>
                  <select
                    aria-label="模拟申新卡排雷"
                    value={targetCardId}
                    onChange={(e) => handleTargetCardChange(e.target.value)}
                    className="flex-1 min-w-0 h-8 rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 text-xs text-slate-700 focus:outline-none focus:border-slate-400"
                  >
                    <option value="">
                      {issuerFilterMode === 'single'
                        ? `选择 ${ISSUER_LABELS[selectedBureauIssuer]} 目标卡（共 ${groupedTargetOptions.totalCount} 张 · 测互斥与隐藏规则）…`
                        : '选择 U.S. Bank / WF / Barclays / Bilt / Discover 目标卡…'}
                    </option>
                    {groupedTargetOptions.groups.map((grp) => (
                      <optgroup key={grp.label} label={grp.label}>
                        {grp.cards.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} (${c.annualFee})
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {targetCardId && (
                    <button
                      type="button"
                      onClick={() => setTargetCardId('')}
                      className="text-xs text-slate-400 hover:text-slate-600 px-1"
                    >
                      清除
                    </button>
                  )}
                </div>

                {targetCheck && (
                  <div
                    className={`mt-2.5 rounded-lg border p-2.5 text-xs space-y-1 ${
                      targetCheck.verdict === 'blocked'
                        ? 'bg-rose-50/60 border-rose-200 text-rose-900'
                        : targetCheck.verdict === 'warn'
                        ? 'bg-amber-50/60 border-amber-200 text-amber-900'
                        : 'bg-emerald-50/60 border-emerald-200 text-emerald-900'
                    }`}
                  >
                    <div className="font-medium flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          STATUS_STYLES[targetCheck.verdict].dot
                        }`}
                      />
                      <span>
                        {targetCheck.target.name}：{targetCheck.headline}
                      </span>
                    </div>
                    {targetCheck.messages.map((m, idx) => (
                      <div key={idx} className="text-slate-700 leading-relaxed pl-3">
                        · {m.text}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* CARD 2: State Credit Bureau & Freeze Reference */}
            <section className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
                <h2 className="text-sm font-semibold text-slate-900">
                  {profile.state} 州信用局与锁局参考
                </h2>
                <div className="flex items-center gap-1 flex-wrap">
                  {BUREAU_ISSUERS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => handleSelectBureauPill(b.id)}
                      className={`px-2 py-0.5 rounded-md text-xs transition ${
                        selectedBureauIssuer === b.id
                          ? 'bg-slate-900 text-white font-medium'
                          : 'text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap text-xs mb-2">
                <span className="text-slate-500">主力 Pull：</span>
                {bureauAdvice.primary.map((b) => (
                  <span
                    key={b}
                    className="px-2 py-0.5 rounded bg-slate-900 text-white font-medium"
                  >
                    {b}
                  </span>
                ))}
                {bureauAdvice.secondary.length > 0 && (
                  <>
                    <span className="text-slate-400 ml-1">偶见：</span>
                    {bureauAdvice.secondary.map((b) => (
                      <span
                        key={b}
                        className="px-2 py-0.5 rounded border border-slate-200 text-slate-600"
                      >
                        {b}
                      </span>
                    ))}
                  </>
                )}
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">{bureauAdvice.tip}</p>
              <p className="mt-1.5 pt-1.5 border-t border-slate-100 text-xs text-slate-500 leading-relaxed tabular-nums">
                {bureauAdvice.recon}
              </p>
            </section>
          </div>
        </div>

        {/* FULL-WIDTH BOTTOM BAR: Annual Fee & Downgrade Anti-Clawback Timeline */}
        <section
          ref={feeSectionRef}
          className={`mt-5 bg-white border rounded-xl p-4 transition-shadow ${
            feeHighlight ? 'border-amber-300 ring-2 ring-amber-200' : 'border-slate-200'
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold text-slate-900">年费与免年费降级日历</h2>
              {totalActiveAnnualFee > 0 && (
                <span className="text-xs text-slate-400 tabular-nums">
                  在用合计 ${totalActiveAnnualFee}/年 · 共 {feeTimeline.length} 张年费卡
                </span>
              )}
            </div>
            {feeTimeline.length > 0 && (
              <button
                type="button"
                onClick={handleExportIcs}
                className="h-7 px-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1"
              >
                <Calendar className="w-3.5 h-3.5 text-slate-500" />
                导出 .ics 日历
              </button>
            )}
          </div>

          {feeTimeline.length === 0 ? (
            <p className="text-xs text-slate-400 py-2">暂无在用年费卡</p>
          ) : (
            <>
              <div className="divide-y divide-slate-100">
                {visibleFeeItems.map((item) => {
                  const inRefundWindow = item.daysFromToday <= 0;
                  const upcomingSoon = item.daysFromToday > 0 && item.daysFromToday <= 45;

                  return (
                    <div key={item.card.id} className="py-2.5 first:pt-0 last:pb-0">
                      <div className="grid grid-cols-1 md:grid-cols-12 md:items-center gap-1.5 md:gap-4">
                        {/* Col 1-4: Issuer + Card Name + Fee */}
                        <div className="md:col-span-4 flex items-center gap-1.5 min-w-0">
                          <span
                            className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                              ISSUER_BADGE_COLORS[item.card.issuer]
                            }`}
                          >
                            {ISSUER_LABELS[item.card.issuer]}
                          </span>
                          <span
                            title={item.card.name}
                            className="text-xs font-medium text-slate-900 truncate min-w-0"
                          >
                            {item.card.name}
                          </span>
                          <span className="text-xs text-slate-400 tabular-nums shrink-0">
                            ${item.card.annualFee}
                          </span>
                        </div>

                        {/* Col 5-9: 365-day Safe Date & Free Downgrade Path */}
                        <div className="md:col-span-6 text-[11px] text-slate-500 tabular-nums min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                            <span className="shrink-0">满365天：{item.anniversaryDate}</span>
                            <span className="truncate" title={item.card.downgradeTo}>
                              · 降级：{item.card.downgradeTo}
                            </span>
                          </div>
                          {inRefundWindow && (
                            <div className="mt-0.5 text-[11px] text-amber-700">
                              退费规则：{item.refundRuleNote}
                            </div>
                          )}
                        </div>

                        {/* Col 10-12: Countdown Status Pill */}
                        <div className="md:col-span-2 flex md:justify-end">
                          <span
                            className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${
                              inRefundWindow
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : upcomingSoon
                                ? 'bg-blue-50 text-blue-700'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {inRefundWindow
                              ? item.daysFromToday === 0
                                ? '今日满周年 · 退费期'
                                : `满周年 ${Math.abs(item.daysFromToday)} 天 · 退费期`
                              : `${item.daysFromToday} 天后满周年`}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {(hiddenFeeCount > 0 || (showAllFees && feeTimeline.length > 4)) && (
                <div className="mt-3 pt-2.5 border-t border-slate-100 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setShowAllFees((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 transition"
                  >
                    {showAllFees ? (
                      <>
                        收起远期年费卡（仅看近 90 天）
                        <ChevronUp className="w-3.5 h-3.5" />
                      </>
                    ) : (
                      <>
                        展开其余 {hiddenFeeCount} 张远期年费卡（90 天后）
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
    </div>
  );
};
