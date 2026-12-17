import type { IssuerId, IssuerRuleSummary, Language, RuleStatus } from '../types';

/**
 * Renders a privacy-safe "排雷结果" summary card (PNG) entirely on-device with Canvas 2D.
 * Contains ONLY the 6 issuer tile summaries (status / headline / subline) + date + site watermark —
 * never card names, account numbers or open dates list.
 */

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const STATUS_COLORS: Record<RuleStatus, { bg: string; border: string; text: string; dot: string }> = {
  ok: { bg: '#ECFDF5', border: '#A7F3D0', text: '#047857', dot: '#10B981' },
  warn: { bg: '#FFFBEB', border: '#FDE68A', text: '#B45309', dot: '#F59E0B' },
  blocked: { bg: '#FFF1F2', border: '#FECDD3', text: '#BE123C', dot: '#F43F5E' },
};

export const SHARE_SITE_URL = 'cardpilot.uscard.workers.dev';

export interface ShareCardInput {
  rules: IssuerRuleSummary[];
  lang: Language;
  /** YYYY-MM-DD the evaluation is based on */
  dateYmd: string;
  isSimDate: boolean;
  statusText: Record<RuleStatus, string>;
  /** Optional rendered issuer logo images (from the live tile SVGs) */
  logos?: Partial<Record<IssuerId, HTMLImageElement>>;
}

const UNIT_TOKEN_RE = /^(?:[\u4e00-\u9fff]+|[A-Za-z]{2,}|\(\d+m\))$/;
const UNIT_SPLIT_RE = /([\u4e00-\u9fff]+|[A-Za-z]{2,}|\(\d+m\))/;

/** Same "metric + unit" split as the on-screen tiles: "卡槽 4/5" → { metric: "4/5", unit: "卡槽" } */
export function splitMetricUnit(text: string): { metric: string; unit: string; plain: boolean } {
  if (!/\d\s*\/\s*\d/.test(text)) return { metric: text, unit: '', plain: true };
  const parts = text
    .split(UNIT_SPLIT_RE)
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    metric: parts.filter((p) => !UNIT_TOKEN_RE.test(p)).join(' '),
    unit: parts
      .filter((p) => UNIT_TOKEN_RE.test(p))
      .map((p) => (/^[A-Z][a-z]+$/.test(p) ? p.toLowerCase() : p))
      .join(' '),
    plain: false,
  };
}

/** Segmented quota bar: one segment per allowed card (limit 0 → single "should be empty" segment) */
export function getGaugeSegments(used: number, limit: number): { total: number; filled: number } {
  const total = Math.min(Math.max(limit, 1), 10);
  const filled = limit <= 0 ? (used > 0 ? 1 : 0) : Math.min(used, total);
  return { total, filled };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + '…';
}

/** Serialize a live inline <svg> (issuer mark) into an Image usable by Canvas */
export function svgElementToImage(svg: SVGElement, size = 36): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    try {
      const clone = svg.cloneNode(true) as SVGElement;
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(size));
      clone.setAttribute('height', String(size));
      clone.removeAttribute('class');
      const xml = new XMLSerializer().serializeToString(clone);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
    } catch {
      resolve(null);
    }
  });
}

export function renderShareCardCanvas(input: ShareCardInput): HTMLCanvasElement {
  const { rules, lang, dateYmd, isSimDate, statusText, logos } = input;
  const en = lang === 'en';
  const SCALE = 2;
  const W = 720;
  const PAD = 28;
  const GAP = 12;
  const COLS = 3;
  const TILE_H = 126;
  const rows = Math.ceil(rules.length / COLS);
  const HEADER_H = 52;
  const FOOTER_H = 34;
  const H = PAD + HEADER_H + rows * TILE_H + (rows - 1) * GAP + 18 + FOOTER_H + PAD - 20;

  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'alphabetic';

  // Background
  ctx.fillStyle = '#FAFAFA';
  ctx.fillRect(0, 0, W, H);

  // Header
  ctx.fillStyle = '#09090B';
  ctx.font = `700 20px ${FONT_STACK}`;
  ctx.fillText('Card Pilot', PAD, PAD + 20);
  const titleW = ctx.measureText('Card Pilot').width;
  ctx.fillStyle = '#71717A';
  ctx.font = `500 14px ${FONT_STACK}`;
  ctx.fillText(en ? '· Velocity Check' : '· 申卡排雷结果', PAD + titleW + 8, PAD + 19);

  const dateLabel = isSimDate ? (en ? `Sim date ${dateYmd}` : `模拟日 ${dateYmd}`) : dateYmd;
  ctx.font = `500 13px ${FONT_STACK}`;
  ctx.fillStyle = '#71717A';
  const dW = ctx.measureText(dateLabel).width;
  ctx.fillText(dateLabel, W - PAD - dW, PAD + 18);

  // Tiles
  const tileW = (W - PAD * 2 - GAP * (COLS - 1)) / COLS;
  rules.forEach((rule, idx) => {
    const col = idx % COLS;
    const row = Math.floor(idx / COLS);
    const x = PAD + col * (tileW + GAP);
    const y = PAD + HEADER_H + row * (TILE_H + GAP);

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.04)';
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1;
    roundRect(ctx, x, y, tileW, TILE_H, 10);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();
    roundRect(ctx, x + 0.5, y + 0.5, tileW - 1, TILE_H - 1, 10);
    ctx.strokeStyle = 'rgba(228,228,231,0.95)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const innerX = x + 14;
    let labelX = innerX;
    const logo = logos?.[rule.issuer];
    if (logo) {
      ctx.save();
      roundRect(ctx, innerX, y + 13, 18, 18, 4.5);
      ctx.clip();
      ctx.drawImage(logo, innerX, y + 13, 18, 18);
      ctx.restore();
      labelX += 24;
    }

    // Status pill (right)
    const sc = STATUS_COLORS[rule.status];
    const pillText = rule.badgeText ?? statusText[rule.status];
    ctx.font = `600 11px ${FONT_STACK}`;
    const pillW = ctx.measureText(pillText).width + 26;
    const pillX = x + tileW - 14 - pillW;
    const pillY = y + 12;
    roundRect(ctx, pillX, pillY, pillW, 20, 10);
    ctx.fillStyle = sc.bg;
    ctx.fill();
    ctx.strokeStyle = sc.border;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(pillX + 10, pillY + 10, 3, 0, Math.PI * 2);
    ctx.fillStyle = sc.dot;
    ctx.fill();
    ctx.fillStyle = sc.text;
    ctx.fillText(pillText, pillX + 17, pillY + 14);

    // Issuer label
    ctx.font = `500 13px ${FONT_STACK}`;
    ctx.fillStyle = '#3F3F46';
    ctx.fillText(fitText(ctx, rule.label, pillX - labelX - 6), labelX, y + 27);

    // Body: gauge (caption · used / cap · segmented bar) or plain headline (e.g. shutdown phrase)
    const g = rule.gauge;
    if (g) {
      ctx.font = `400 12px ${FONT_STACK}`;
      ctx.fillStyle = '#71717A';
      ctx.fillText(fitText(ctx, g.caption, tileW - 28), innerX, y + 52);

      const numY = y + 78;
      ctx.font = `600 22px ${FONT_STACK}`;
      ctx.fillStyle = '#09090B';
      const usedStr = String(g.used);
      ctx.fillText(usedStr, innerX, numY);
      const uW = ctx.measureText(usedStr).width;
      ctx.font = `500 14px ${FONT_STACK}`;
      ctx.fillStyle = '#71717A';
      ctx.fillText(`/ ${g.limitWord} ${g.limit}`, innerX + uW + 6, numY);

      const { total, filled } = getGaugeSegments(g.used, g.limit);
      const barY = y + 88;
      const barW = tileW - 28;
      const segGap = 3;
      const segW = (barW - segGap * (total - 1)) / total;
      const fill = rule.status === 'blocked' ? '#F43F5E' : rule.status === 'warn' ? '#F59E0B' : '#27272A';
      for (let s = 0; s < total; s++) {
        roundRect(ctx, innerX + s * (segW + segGap), barY, segW, 4, 2);
        ctx.fillStyle = s < filled ? fill : '#E4E4E7';
        ctx.fill();
      }

      ctx.font = `400 12px ${FONT_STACK}`;
      ctx.fillStyle = '#71717A';
      ctx.fillText(fitText(ctx, rule.subline, tileW - 28), innerX, y + 112);
      return;
    }

    // Headline: metric + unit
    const { metric, unit, plain } = splitMetricUnit(rule.headline);
    const baseY = y + 72;
    ctx.fillStyle = '#09090B';
    if (plain) {
      ctx.font = `600 18px ${FONT_STACK}`;
      ctx.fillText(fitText(ctx, metric, tileW - 28), innerX, baseY);
    } else {
      ctx.font = `600 22px ${FONT_STACK}`;
      ctx.fillText(metric, innerX, baseY);
      if (unit) {
        const mW = ctx.measureText(metric).width;
        ctx.font = `500 15px ${FONT_STACK}`;
        ctx.fillStyle = '#71717A';
        ctx.fillText(unit, innerX + mW + 5, baseY);
      }
    }

    // Subline
    ctx.font = `400 12px ${FONT_STACK}`;
    ctx.fillStyle = '#71717A';
    ctx.fillText(fitText(ctx, rule.subline, tileW - 28), innerX, y + 100);
  });

  // Footer
  const footY = PAD + HEADER_H + rows * TILE_H + (rows - 1) * GAP + 30;
  ctx.font = `600 13px ${FONT_STACK}`;
  ctx.fillStyle = '#18181B';
  ctx.fillText(SHARE_SITE_URL, PAD, footY);
  ctx.font = `400 12px ${FONT_STACK}`;
  ctx.fillStyle = '#A1A1AA';
  const note = en
    ? 'Computed on-device · no card names or account numbers'
    : '纯本地计算 · 不含卡名与卡号';
  const nW = ctx.measureText(note).width;
  ctx.fillText(note, W - PAD - nW, footY);

  return canvas;
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}
