/**
 * Memo 2.1 Dual-Mode Event Quick-Reference Table (`事件速查表 / 大事记目录`).
 *
 * Zero extra API calls — projected directly from existing Memo 2.0 & legacy 1.x cards:
 *  1. Internal & Player UI Mode (`大事记速查` + Summary State Snapshot):
 *     Preserves exact floor mapping (`401–405 楼 ↔ 时间 ↔ 参与人 ↔ 一句话事由`).
 *  2. Chat LLM Injection Mode (`远期大事速查` in Recall YAML):
 *     Covers Cold history (`< warmCutoff`) only, deduplicates items already
 *     expanded in `重点精记` / `远期关联记忆` this turn, auto-folds oldest
 *     non-starred batches at 2,000–3,000 floors within `directoryBudgetUnits`
 *     (default 1,200 units / ≤ 45 lines), and strips ALL floor numbers.
 */

import { estimateUnits } from './utils.js';
import { sourceFloors, narrativeText, recordTitle } from './product-narrative.js';
import { synthesizeLegacyMacroWindows } from './memo2-schema.js';
import { stripProvenanceFloors } from './memo2-yaml.js';
import { foldName } from './persona-identity.js';
import { resolveStarredFloors, isCardStarred } from './product-starred-floors.js';

export const DIRECTORY_OVERRIDES_STORE_KEY = 'directory-overrides-v1';

export function normalizeDirectoryOverrides(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, val] of Object.entries(raw)) {
    if (!id || !val || typeof val !== 'object') continue;
    const summary = typeof val.summary === 'string' ? val.summary.trim().slice(0, 140) : '';
    const pinned = Boolean(val.pinned);
    const hidden = Boolean(val.hidden);
    if (!summary && !pinned && !hidden) continue;
    out[id] = {
      ...(summary ? { summary } : {}),
      ...(pinned ? { pinned: true } : {}),
      ...(hidden ? { hidden: true } : {}),
      updatedAt: Number.isFinite(val.updatedAt) ? val.updatedAt : Date.now(),
    };
  }
  return out;
}

const spanMemo = new WeakMap();
function cardFloorSpan(card) {
  if (card && typeof card === 'object') {
    const hit = spanMemo.get(card);
    if (hit) return hit;
  }
  const floors = sourceFloors(card).filter(Number.isInteger);
  let res = [-1, -1];
  if (floors.length) res = [Math.min(...floors), Math.max(...floors)];
  else if (Array.isArray(card?.floorRange) && card.floorRange.length >= 2) {
    const lo = Number(card.floorRange[0]), hi = Number(card.floorRange[1]);
    if (Number.isInteger(lo) && Number.isInteger(hi)) res = [Math.min(lo, hi), Math.max(lo, hi)];
  } else if (Number.isInteger(card?.floorIndex)) {
    res = [card.floorIndex, card.floorIndex];
  }
  if (card && typeof card === 'object') spanMemo.set(card, res);
  return res;
}

function formatFloorLabel(lo, hi) {
  if (lo < 0 || hi < 0) return '未标楼层';
  return lo === hi ? `第 ${lo} 楼` : `第 ${lo}–${hi} 楼`;
}

function cardTime(card) {
  const t = card?.temporal ?? card?.time;
  if (!t) return '';
  if (typeof t === 'string') return t.trim().slice(0, 48);
  return narrativeText(t.occurredAt ?? t.actualAt ?? t.plannedFor ?? t).trim().slice(0, 48);
}

function firstCleanSentence(text, maxLen = 72) {
  const raw = String(text ?? '')
    .replace(/【[^】]{1,24}】/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!raw) return '';
  if (raw.length <= maxLen) return raw;
  const cut = raw.slice(0, maxLen + 4);
  const punc = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('，'));
  if (punc >= Math.floor(maxLen * 0.45)) return cut.slice(0, punc).trim();
  return `${raw.slice(0, maxLen).trimEnd()}…`;
}

function eventOneLiner(card, overrideSummary = '') {
  if (overrideSummary) return overrideSummary;
  const title = String(recordTitle(card) ?? '').replace(/\s+/gu, ' ').trim();
  const body = firstCleanSentence(card?.recallSummary || card?.description || '', 68);
  if (title && title.length >= 10 && title.length <= 72) return title;
  if (title && body && !body.startsWith(title)) {
    const joined = `${title}：${body}`;
    return joined.length <= 76 ? joined : `${joined.slice(0, 75).trimEnd()}…`;
  }
  return body || title || '剧情记录';
}

const directoryLru = new Map();

/**
 * Build the complete chronological Event Quick-Reference Directory from cards.
 * Zero LLM calls; O(1) LRU-cached across unchanged revisions.
 */
export function buildEventDirectory(cards = [], {
  starredFloors = [],
  overrides = {},
  liveChat = null,
} = {}) {
  const arr = (Array.isArray(cards) ? cards : []).filter(c => c && !['retracted', 'superseded'].includes(c.lifecycleState));
  const normOverrides = normalizeDirectoryOverrides(overrides);
  const { floorSet: starredFloorSet, list: resolvedStars } = resolveStarredFloors(starredFloors, liveChat);

  const starSig = resolvedStars.map(s => `${s.floorIndex}:${s.focusedArchiveId ?? ''}`).join(',');
  const ovSig = Object.entries(normOverrides).map(([k, v]) => `${k}:${v.pinned ? 1 : 0}${v.hidden ? 1 : 0}${v.summary ?? ''}`).join('|');
  const cacheKey = `${arr.length}|${arr[0]?.id ?? ''}|${arr.at(-1)?.id ?? ''}|${starSig}|${ovSig}`;
  if (directoryLru.has(cacheKey)) return directoryLru.get(cacheKey);

  const focusCards = arr.filter(c => c.isFocusArchive);
  const microEvents = arr.filter(c => c.category === 'events' && !c.isFocusArchive);
  const nativeMacros = arr.filter(c => c.category === 'summaryView' && c.summaryTier === 'macro');

  const rows = [];

  // 1. Focus Archives (`重点精记`)
  for (const fc of focusCards) {
    const [lo, hi] = cardFloorSpan(fc);
    const ov = normOverrides[fc.id] ?? {};
    const hitStars = resolvedStars.filter(s => lo >= 0 && s.floorIndex >= lo && s.floorIndex <= hi).map(s => s.floorIndex);
    rows.push({
      id: fc.id,
      kind: 'focus',
      startFloor: lo,
      endFloor: hi,
      floorLabel: formatFloorLabel(lo, hi),
      time: cardTime(fc),
      participants: (fc.participants ?? []).slice(0, 5),
      summary: eventOneLiner(fc, ov.summary),
      starred: true,
      pinned: Boolean(fc.pinned || ov.pinned),
      hidden: Boolean(ov.hidden),
      coveredCardIds: [fc.id],
      starredFloorsInRow: hitStars,
    });
  }

  // 2. Starred Micro-Events (`★`重點事件 — includes post-hoc starred older floors!)
  const standaloneStarredEventIds = new Set();
  for (const ev of microEvents) {
    if (!isCardStarred(ev, starredFloorSet)) continue;
    standaloneStarredEventIds.add(ev.id);
    const [lo, hi] = cardFloorSpan(ev);
    const ov = normOverrides[ev.id] ?? {};
    const evFloors = sourceFloors(ev);
    const hitStars = evFloors.filter(f => starredFloorSet.has(f));
    rows.push({
      id: ev.id,
      kind: 'starred',
      startFloor: lo,
      endFloor: hi,
      floorLabel: formatFloorLabel(lo, hi),
      time: cardTime(ev),
      participants: (ev.participants ?? []).slice(0, 5),
      summary: eventOneLiner(ev, ov.summary),
      starred: true,
      pinned: Boolean(ov.pinned),
      hidden: Boolean(ov.hidden),
      coveredCardIds: [ev.id],
      starredFloorsInRow: hitStars,
    });
  }

  // 3. Batch-level Quick-Reference Rows (1 concise line per batch across entire archive)
  const assignedMicroIds = new Set();
  for (const macro of nativeMacros) {
    const [lo, hi] = cardFloorSpan(macro);
    const children = microEvents.filter(m => {
      const [mLo, mHi] = cardFloorSpan(m);
      return (macro.eventRefs?.includes(m.id)) || (lo >= 0 && mHi >= lo && mLo <= hi);
    }).sort((a, b) => cardFloorSpan(a)[0] - cardFloorSpan(b)[0]);
    for (const ch of children) assignedMicroIds.add(ch.id);

    const ov = normOverrides[macro.id] ?? {};
    const headlines = children
      .map(ch => String(recordTitle(ch) ?? '').trim())
      .filter(Boolean)
      .slice(0, 3);
    const autoSummary = headlines.length
      ? firstCleanSentence(headlines.join('；'), 76)
      : firstCleanSentence(macro.text ?? macro.description ?? '', 72);
    const hitStars = resolvedStars.filter(s => lo >= 0 && s.floorIndex >= lo && s.floorIndex <= hi).map(s => s.floorIndex);
    // Skip redundant batch row if its ONLY child event is already emitted as a standalone `starred` row
    const allChildrenAlreadyStarredRows = children.length > 0 && children.every(ch => standaloneStarredEventIds.has(ch.id));
    rows.push({
      id: macro.id,
      kind: 'batch',
      startFloor: lo,
      endFloor: hi,
      floorLabel: formatFloorLabel(lo, hi),
      time: cardTime(macro),
      participants: (macro.participants ?? []).slice(0, 5),
      summary: ov.summary || autoSummary || '阶段剧情推进',
      starred: hitStars.length > 0 || children.some(ch => ch.starred === true),
      pinned: Boolean(ov.pinned),
      hidden: Boolean(ov.hidden),
      redundantWithStarRow: allChildrenAlreadyStarredRows && !ov.summary && !ov.pinned,
      coveredCardIds: [macro.id, ...children.map(c => c.id)],
      starredFloorsInRow: hitStars,
    });
  }

  // 4. Legacy 1.x fallback: group remaining events without native macro into 20-floor arcs
  const remainingLegacy = microEvents.filter(m => !assignedMicroIds.has(m.id));
  if (remainingLegacy.length) {
    const floors = remainingLegacy.flatMap(sourceFloors).filter(Number.isInteger);
    if (floors.length) {
      const arcs = synthesizeLegacyMacroWindows(remainingLegacy, {
        startFloor: Math.min(...floors),
        endFloor: Math.max(...floors),
        windowSize: 20,
      });
      for (const arc of arcs) {
        const [lo, hi] = arc.floorRange;
        const ov = normOverrides[arc.id] ?? {};
        const arcCards = remainingLegacy.filter(m => {
          const [, mHi] = cardFloorSpan(m);
          return mHi >= lo && mHi <= hi;
        });
        const headlines = arcCards
          .sort((a, b) => (b.importanceLevel ?? 3) - (a.importanceLevel ?? 3))
          .slice(0, 2)
          .sort((a, b) => cardFloorSpan(a)[0] - cardFloorSpan(b)[0])
          .map(c => eventOneLiner(c))
          .join('；');
        const hitStars = resolvedStars.filter(s => s.floorIndex >= lo && s.floorIndex <= hi).map(s => s.floorIndex);
        rows.push({
          id: arc.id,
          kind: 'batch',
          synthetic: true,
          startFloor: lo,
          endFloor: hi,
          floorLabel: formatFloorLabel(lo, hi),
          time: arc.time || '',
          participants: (arc.participants ?? []).slice(0, 5),
          summary: ov.summary || firstCleanSentence(headlines || arc.summary, 76) || '阶段剧情记录',
          starred: hitStars.length > 0,
          pinned: Boolean(ov.pinned),
          hidden: Boolean(ov.hidden),
          redundantWithStarRow: false,
          coveredCardIds: arc.cardIds ?? [],
          starredFloorsInRow: hitStars,
        });
      }
    }
  }

  const kindRank = { focus: 0, starred: 1, batch: 2 };
  rows.sort((a, b) =>
    (a.startFloor - b.startFloor) ||
    (a.endFloor - b.endFloor) ||
    ((kindRank[a.kind] ?? 9) - (kindRank[b.kind] ?? 9))
  );

  directoryLru.set(cacheKey, rows);
  if (directoryLru.size > 4) directoryLru.delete(directoryLru.keys().next().value);
  return rows;
}

function formatColdDirectoryLine(row) {
  const prefix = (row.pinned || row.kind === 'focus' || row.starred) ? '★ ' : '';
  const cleanTime = stripProvenanceFloors(row.time || '');
  const actors = (row.participants ?? [])
    .map(p => stripProvenanceFloors(String(p ?? '').trim()))
    .filter(Boolean)
    .slice(0, 4);
  const cleanSummary = stripProvenanceFloors(row.summary || '');
  if (!cleanSummary) return '';
  const timePart = cleanTime ? `[${cleanTime}] ` : '';
  const actorPart = actors.length ? `${actors.join('、')}：` : '';
  const body = cleanSummary.startsWith(actors[0] ?? '\0') ? cleanSummary : `${actorPart}${cleanSummary}`;
  return stripProvenanceFloors(`${prefix}${timePart}${body}`).trim();
}

/**
 * Select & auto-fold Cold (`< warmCutoff`) quick-reference lines for Chat Recall YAML.
 *  - Zero floor numbers!
 *  - Skips any entry already expanded in `重点精记` or `远期关联记忆` this turn!
 *  - Auto-folds oldest ordinary batches when archive grows to 2,000–3,000+ floors!
 */
export function selectColdDirectoryForRecall(directoryRows = [], {
  warmCutoff = 0,
  excludedCardIds = new Set(),
  budgetUnits = 1200,
  maxLines = 45,
} = {}) {
  if (!Array.isArray(directoryRows) || !directoryRows.length || warmCutoff <= 0 || budgetUnits <= 0) {
    return { lines: [], usedUnits: 0, rowCount: 0, foldedEraCount: 0 };
  }

  const eligible = directoryRows.filter(row => {
    if (!row || row.hidden || row.redundantWithStarRow) return false;
    // Strictly Cold history (>100 rounds ago) — never duplicate Hot/Warm!
    if (row.endFloor < 0 || row.endFloor >= warmCutoff) return false;
    // Skip if already expanded in full in `重点精记` or `远期关联记忆` this turn!
    if (excludedCardIds.has(row.id)) return false;
    if (Array.isArray(row.coveredCardIds) && row.coveredCardIds.length > 0 &&
        row.coveredCardIds.every(id => excludedCardIds.has(id))) {
      return false;
    }
    return true;
  });

  if (!eligible.length) return { lines: [], usedUnits: 0, rowCount: 0, foldedEraCount: 0 };

  const priorityRows = eligible.filter(r => r.pinned || r.kind === 'focus' || r.kind === 'starred');
  const ordinaryRows = eligible.filter(r => !(r.pinned || r.kind === 'focus' || r.kind === 'starred'));

  // Cap priority rows to newest/pinned 24 if user starred hundreds of cold floors
  const keptPriority = priorityRows.length <= 24
    ? priorityRows
    : [
      ...priorityRows.filter(r => r.pinned),
      ...priorityRows.filter(r => !r.pinned).slice(-Math.max(4, 24 - priorityRows.filter(r => r.pinned).length)),
    ];

  const remainingSlots = Math.max(8, maxLines - keptPriority.length);
  let selectedEntries = [];
  let foldedEraCount = 0;

  if (ordinaryRows.length <= remainingSlots) {
    selectedEntries = [...keptPriority, ...ordinaryRows];
  } else {
    // 2,000–3,000+ floor anti-bloat: keep latest ~16 cold batches at 1-per-batch,
    // and fold older cold batches into condensed era summary rows!
    const recentDirectCount = Math.min(16, Math.floor(remainingSlots * 0.55));
    const recentDirect = ordinaryRows.slice(-recentDirectCount);
    const olderPool = ordinaryRows.slice(0, ordinaryRows.length - recentDirectCount);
    const eraSlots = Math.max(2, remainingSlots - recentDirect.length);
    const groupSize = Math.max(2, Math.ceil(olderPool.length / eraSlots));

    const foldedEras = [];
    for (let i = 0; i < olderPool.length; i += groupSize) {
      const chunk = olderPool.slice(i, i + groupSize);
      if (chunk.length === 1) {
        foldedEras.push(chunk[0]);
        continue;
      }
      foldedEraCount++;
      const firstT = chunk.find(c => c.time)?.time ?? '';
      const lastT = [...chunk].reverse().find(c => c.time)?.time ?? '';
      const timeSpan = firstT && lastT && firstT !== lastT ? `${firstT}–${lastT}` : (firstT || lastT);
      const actors = [...new Set(chunk.flatMap(c => c.participants ?? []))].slice(0, 4);
      const keyPoints = [chunk[0].summary, chunk.at(-1).summary]
        .filter(Boolean)
        .filter((v, idx, a) => a.indexOf(v) === idx)
        .map(s => firstCleanSentence(s, 34))
        .join('；');
      foldedEras.push({
        id: `era-${chunk[0].id}-${chunk.at(-1).id}`,
        kind: 'era',
        startFloor: chunk[0].startFloor,
        endFloor: chunk.at(-1).endFloor,
        time: timeSpan,
        participants: actors,
        summary: keyPoints,
        starred: false,
        pinned: false,
      });
    }
    selectedEntries = [...keptPriority, ...foldedEras, ...recentDirect];
  }

  selectedEntries.sort((a, b) => a.startFloor - b.startFloor || a.endFloor - b.endFloor);

  // Pack within budgetUnits (prefer keeping priority + newest entries if budget is tight)
  const formatted = selectedEntries
    .map(row => ({
      row,
      line: formatColdDirectoryLine(row),
      isPriority: Boolean(row.pinned || row.kind === 'focus' || row.starred),
    }))
    .filter(x => x.line.length > 0);

  // Prioritize priority rows + most recent cold entries if budgetUnits < total
  const headerUnits = 16;
  let usedUnits = headerUnits;
  const acceptedSet = new Set();

  for (const item of formatted) {
    if (!item.isPriority) continue;
    const u = estimateUnits(item.line) + 3;
    if (usedUnits + u > budgetUnits && acceptedSet.size >= 3) break;
    acceptedSet.add(item);
    usedUnits += u;
  }
  for (let i = formatted.length - 1; i >= 0; i--) {
    const item = formatted[i];
    if (acceptedSet.has(item)) continue;
    if (acceptedSet.size >= maxLines) break;
    const u = estimateUnits(item.line) + 3;
    if (usedUnits + u > budgetUnits) continue;
    acceptedSet.add(item);
    usedUnits += u;
  }

  // Restore chronological order & deduplicate identical lines
  const seenLines = new Set();
  const finalLines = [];
  for (const item of formatted) {
    if (!acceptedSet.has(item)) continue;
    if (seenLines.has(item.line)) continue;
    seenLines.add(item.line);
    finalLines.push(item.line);
  }

  return {
    lines: finalLines,
    usedUnits: finalLines.length ? usedUnits : 0,
    rowCount: finalLines.length,
    foldedEraCount,
  };
}

/**
 * Select top ≤ 15 relevant historical directory rows (WITH internal floor labels)
 * for `buildSummaryStateSnapshot` so routine summary recognizes callbacks to old events.
 */
export function selectDirectoryForSummarySnapshot(directoryRows = [], mentionedPeopleSet = new Set(), {
  maxFloorExclusive = Infinity,
  limit = 14,
} = {}) {
  if (!Array.isArray(directoryRows) || !directoryRows.length) return [];
  const candidates = directoryRows
    .filter(r => r && !r.hidden && !r.redundantWithStarRow && r.endFloor >= 0 && r.endFloor < maxFloorExclusive)
    .map(row => {
      const actorHits = (row.participants ?? []).filter(p => mentionedPeopleSet.has(foldName(p))).length;
      const score = (row.pinned || row.kind === 'focus' ? 5 : 0) + (row.starred ? 4 : 0) + actorHits * 3;
      return { row, actorHits, score };
    })
    .filter(x => x.score > 0 || !mentionedPeopleSet.size)
    .sort((a, b) => b.score - a.score || b.row.endFloor - a.row.endFloor)
    .slice(0, limit)
    .sort((a, b) => a.row.startFloor - b.row.startFloor);

  return candidates.map(({ row }) => {
    const floorTag = row.startFloor === row.endFloor
      ? `${row.startFloor}楼`
      : `${row.startFloor}-${row.endFloor}楼`;
    const starTag = (row.pinned || row.kind === 'focus' || row.starred) ? '★' : '';
    const timeTag = row.time ? `${row.time}｜` : '';
    const actorTag = row.participants?.length ? `${row.participants.slice(0, 3).join('、')}：` : '';
    const body = row.summary.startsWith(row.participants?.[0] ?? '\0') ? row.summary : `${actorTag}${row.summary}`;
    return `[${starTag}${floorTag}] ${timeTag}${body}`;
  });
}
