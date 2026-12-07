/**
 * Memo 2.0 fixed-field schema, lossless DraftBundle mapping,
 * and read-time projection for legacy Memo 1.x archives.
 */

import { sha256, clone } from './utils.js';
import { activeModules, moduleField, checkValue } from './product-custom-modules.js';
import { parseFloorSpan, parseInlineList } from './memo2-yaml.js';
import { sourceFloors, narrativeText, recordTitle } from './product-narrative.js';
import { factKey, factValue } from './product-person-profiles.js';
import { foldName } from './persona-identity.js';

export const DIY_UPDATE_MODES = Object.freeze(['overwrite', 'evolve', 'append']);
export const DIY_SCOPES = Object.freeze(['character', 'global']);
export const DIY_RECALL_MODES = Object.freeze(['always', 'search']);

export const DIY_UPDATE_MODE_LABELS = Object.freeze({
  overwrite: '覆盖式',
  evolve: '演进式',
  append: '追加式',
});

const THREAD_STATE_MAP = new Map([
  ['新增', 'accepted'],
  ['建立', 'accepted'],
  ['进行中', 'in_progress'],
  ['推进', 'in_progress'],
  ['延续', 'in_progress'],
  ['完结', 'completed'],
  ['完成', 'completed'],
  ['已兑现', 'completed'],
  ['已解决', 'completed'],
  ['取消', 'canceled'],
  ['作废', 'canceled'],
  ['放弃', 'canceled'],
  ['accepted', 'accepted'],
  ['in_progress', 'in_progress'],
  ['completed', 'completed'],
  ['canceled', 'canceled'],
  ['declined', 'declined'],
]);

export function threadStateLabel(state) {
  return ({
    accepted: '新增/进行中',
    proposed: '待确认',
    in_progress: '推进中',
    completed: '已完结',
    canceled: '已取消',
    declined: '已拒绝',
  })[state] ?? '进行中';
}

export function isTerminalThreadState(state) {
  return ['completed', 'canceled', 'declined'].includes(String(state ?? '').toLowerCase());
}

function stableRecordId(prefix, seed) {
  return `${prefix}-${sha256(seed).slice(0, 16)}`;
}

function matchSourceRefs(floorSpec, sourceMessages) {
  const list = Array.isArray(sourceMessages) ? sourceMessages : [];
  if (!list.length) return [];
  const requested = parseFloorSpan(floorSpec);
  const byIndex = new Map(list.map(m => [m.index, m]));
  let matched = requested.map(n => byIndex.get(n)).filter(Boolean);
  if (!matched.length && requested.length) {
    const lo = requested[0], hi = requested.at(-1);
    matched = list.filter(m => m.index >= lo && m.index <= hi);
  }
  if (!matched.length) matched = list;
  return matched.map(m => ({
    sourceId: m.id,
    version: m.version,
    hash: m.hash,
    contentHash: m.contentHash,
    ...(m.fragmentId ? { fragmentId: m.fragmentId } : {}),
  }));
}

function matchDiyDefinition(item, definitions) {
  const summaryMods = activeModules(definitions ?? []).filter(m => m.mode === 'summary');
  if (!summaryMods.length) return null;
  const modHint = foldName(item.module ?? '');
  const fieldHint = foldName(item.field ?? '');
  for (const mod of summaryMods) {
    const modMatches = !modHint || foldName(mod.name) === modHint || foldName(mod.id) === modHint;
    if (!modMatches) continue;
    for (const f of mod.fields ?? []) {
      if (foldName(f.label) === fieldHint || foldName(f.id) === fieldHint || moduleField(mod.id, f.id) === item.field) {
        return { mod, field: f };
      }
    }
  }
  // Secondary pass: unique field label match across all enabled summary modules
  if (fieldHint) {
    const hits = [];
    for (const mod of summaryMods) {
      for (const f of mod.fields ?? []) {
        if (foldName(f.label) === fieldHint || foldName(f.id) === fieldHint) hits.push({ mod, field: f });
      }
    }
    if (hits.length === 1) return hits[0];
  }
  return null;
}

function coerceDiyValue(raw, type) {
  if (type === 'number') {
    const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(/[,，\s]/g, ''));
    if (Number.isFinite(n)) return n;
    return null;
  }
  if (type === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    const s = String(raw ?? '').trim().toLowerCase();
    if (['true', '是', '有', '开启', '已达成'].includes(s)) return true;
    if (['false', '否', '无', '关闭', '未达成'].includes(s)) return false;
    return null;
  }
  const text = String(raw ?? '').trim();
  return text || null;
}

function normalizeLocation(loc) {
  if (Array.isArray(loc)) return loc.map(s => String(s ?? '').trim()).filter(Boolean).join('、');
  return String(loc ?? '').trim();
}

/**
 * Convert parsed Memo 2.0 YAML into a valid standard DraftBundle compatible
 * with MemoryRepository, validateDraftBundle, batch management & archives.
 */
export function memo2ToDraftBundle(parsed, { sourceMessages = [], bridgeMessages = [], customModules = [], starredFloors = [] } = {}) {
  if (parsed?._format === 'legacy_json' && parsed.rawBundle) {
    return clone(parsed.rawBundle);
  }

  const starredFloorSet = new Set();
  const starredIdSet = new Set();
  for (const s of Array.isArray(starredFloors) ? starredFloors : []) {
    if (Number.isInteger(s?.floorIndex) && s.floorIndex >= 0) starredFloorSet.add(s.floorIndex);
    if (typeof s?.sourceId === 'string' && s.sourceId.trim()) starredIdSet.add(s.sourceId.trim());
  }
  for (const m of sourceMessages ?? []) {
    if (m?.id && starredIdSet.has(String(m.id)) && Number.isInteger(m.index)) starredFloorSet.add(m.index);
  }

  const allSourceRefs = matchSourceRefs([], sourceMessages);
  const bridgeRefs = (bridgeMessages ?? []).map(m => ({
    sourceId: m.id,
    version: m.version,
    hash: m.hash,
    contentHash: m.contentHash,
    ...(m.fragmentId ? { fragmentId: m.fragmentId } : {}),
  }));
  const floors = sourceMessages.map(m => m.index).filter(Number.isInteger);
  const minFloor = floors.length ? Math.min(...floors) : 0;
  const maxFloor = floors.length ? Math.max(...floors) : 0;

  const events = [];
  const summaryView = [];
  const relationshipChanges = [];
  const commitmentChanges = [];
  const entityFactChanges = [];
  const awarenessChanges = [];

  // 1. 小总结 -> events (summaryTier: 'micro')
  for (const [idx, micro] of (parsed?.microSummaries ?? []).entries()) {
    const body = String(micro.body ?? '').trim();
    const title = String(micro.title ?? '').trim() || body.slice(0, 28);
    if (!body && !title) continue;
    const refs = matchSourceRefs(micro.floors, sourceMessages);
    const refFloors = refs.map(r => {
      const m = sourceMessages.find(s => s.id === r.sourceId);
      return m?.index;
    }).filter(Number.isInteger);
    const participants = parseInlineList(micro.participants);
    const searchCues = parseInlineList(micro.searchCues);
    const knownBy = parseInlineList(micro.knownBy);
    const infoGap = String(micro.infoGap ?? '').trim();
    const location = normalizeLocation(micro.location);
    const time = String(micro.time ?? '').trim();
    const id = stableRecordId('m2-micro', [minFloor, maxFloor, idx, title, refs.map(r => r.sourceId)]);
    const hasStar = refFloors.some(f => starredFloorSet.has(f));
    events.push({
      id,
      memo2Version: 2,
      summaryTier: 'micro',
      ...(hasStar ? { starred: true } : {}),
      title,
      description: body || title,
      recallSummary: body.length > 180 ? `${body.slice(0, 180).trimEnd()}…` : (body || title),
      participants,
      location: location || undefined,
      temporal: time ? { occurredAt: time } : undefined,
      tags: searchCues,
      searchCues,
      knownBy: knownBy.length ? knownBy : (participants.length ? [...participants] : []),
      ...(infoGap ? { infoGap } : {}),
      floorRange: refFloors.length ? [Math.min(...refFloors), Math.max(...refFloors)] : [minFloor, maxFloor],
      state: 'completed',
      epistemicStatus: 'observed',
      perspective: 'third_person',
      importance: hasStar ? 10 : 7,
      sourceRefs: refs,
    });
  }

  // 2. 大总结 -> summaryView (summaryTier: 'macro', anchored to whole batch)
  const macro = parsed?.macroSummary;
  const macroText = String(macro?.summary ?? '').trim() ||
    events.map(e => `${e.title}：${e.recallSummary}`).join('\n').trim();
  const macroParticipants = parseInlineList(macro?.participants).length
    ? parseInlineList(macro?.participants)
    : [...new Set(events.flatMap(e => e.participants ?? []))];
  const macroLocation = normalizeLocation(macro?.location) ||
    [...new Set(events.map(e => e.location).filter(Boolean))].slice(0, 4).join('、');
  const macroTime = String(macro?.time ?? '').trim() ||
    events.map(e => e.temporal?.occurredAt).find(Boolean) || '';
  const newAliases = parsed?.newAliases && typeof parsed.newAliases === 'object' ? parsed.newAliases : {};

  if (macroText) {
    summaryView.push({
      id: stableRecordId('m2-macro', [minFloor, maxFloor, macroText.slice(0, 80)]),
      memo2Version: 2,
      summaryTier: 'macro',
      floorIndex: maxFloor,
      floorRange: [minFloor, maxFloor],
      title: macroTime ? `阶段大总结 · ${macroTime}` : '阶段大总结',
      text: macroText,
      description: macroText,
      participants: macroParticipants,
      location: macroLocation || undefined,
      temporal: macroTime ? { occurredAt: macroTime } : undefined,
      eventRefs: events.map(e => e.id),
      searchCues: parseInlineList(macro?.searchCues),
      ...(Object.keys(newAliases).length ? { newAliases } : {}),
      importance: 8,
      sourceRefs: allSourceRefs,
    });
  }

  // 3. 关系演变 -> relationshipChanges (append-only evolution milestones with knownBy)
  for (const [idx, rel] of (parsed?.relationshipShifts ?? []).entries()) {
    const pair = parseInlineList(rel.pair);
    const change = String(rel.change ?? '').trim();
    const stage = String(rel.stage ?? '').trim();
    if (pair.length < 2 || (!change && !stage)) continue;
    const refs = matchSourceRefs(rel.floors, sourceMessages);
    const knownBy = parseInlineList(rel.knownBy);
    const time = String(rel.time ?? '').trim();
    relationshipChanges.push({
      id: stableRecordId('m2-rel', [minFloor, maxFloor, idx, pair, stage, change.slice(0, 60)]),
      memo2Version: 2,
      evolutionChain: true,
      from: pair[0],
      to: pair[1],
      stage: stage || '关系阶段推进',
      description: change || stage,
      knownBy: knownBy.length ? knownBy : [...pair],
      temporal: time ? { occurredAt: time } : undefined,
      evidenceKind: 'shared_experience',
      epistemicStatus: 'observed',
      importance: 8,
      sourceRefs: refs,
    });
  }

  // 4. 长期伏笔 -> commitmentChanges
  for (const [idx, thread] of (parsed?.longThreads ?? []).entries()) {
    const title = String(thread.title ?? '').trim();
    const content = String(thread.content ?? '').trim();
    if (!title && !content) continue;
    const state = THREAD_STATE_MAP.get(String(thread.status ?? '新增').trim()) ?? 'accepted';
    const participants = parseInlineList(thread.participants);
    const knownBy = parseInlineList(thread.knownBy);
    const refs = matchSourceRefs(thread.floors, sourceMessages);
    const time = String(thread.time ?? '').trim();
    commitmentChanges.push({
      id: stableRecordId('m2-thread', [minFloor, maxFloor, idx, title, state]),
      memo2Version: 2,
      title: title || content.slice(0, 28),
      threadTitle: title || content.slice(0, 28),
      content: content || title,
      participants,
      state,
      knownBy: knownBy.length ? knownBy : [...participants],
      temporal: time ? { occurredAt: time } : undefined,
      epistemicStatus: 'observed',
      importance: isTerminalThreadState(state) ? 6 : 8,
      sourceRefs: refs,
    });
  }

  // 5. DIY 固定字段 -> entityFactChanges (only authorized active summary modules)
  for (const [idx, diy] of (parsed?.diyUpdates ?? []).entries()) {
    const matched = matchDiyDefinition(diy, customModules);
    if (!matched) continue;
    const { mod, field } = matched;
    const coerced = coerceDiyValue(diy.value, field.type);
    if (coerced === null) continue;
    try { checkValue(coerced, field.type); } catch { continue; }
    const refs = matchSourceRefs(diy.floors, sourceMessages);
    const updateMode = field.updateMode ?? mod.updateMode ?? 'overwrite';
    const diyScope = mod.scope ?? 'character';
    const diyRecallMode = mod.recallMode ?? (mod.inject ? 'always' : 'search');
    const entity = diyScope === 'global' ? '全局' : (String(diy.subject ?? '').trim() || mod.subject || '全局');
    const knownBy = parseInlineList(diy.knownBy);
    entityFactChanges.push({
      id: stableRecordId('m2-diy', [minFloor, maxFloor, idx, mod.id, field.id, entity, String(coerced).slice(0, 40)]),
      memo2Version: 2,
      entity,
      field: moduleField(mod.id, field.id),
      fieldLabel: field.label,
      to: coerced,
      updateMode,
      diyScope,
      diyRecallMode,
      ...(knownBy.length ? { knownBy } : {}),
      epistemicStatus: 'observed',
      importance: 7,
      sourceRefs: refs,
    });
  }

  return {
    events,
    awarenessChanges,
    entityFactChanges,
    relationshipChanges,
    personaChanges: [],
    commitmentChanges,
    performanceHints: [],
    summaryView,
    conflicts: [],
    coverage: {
      sourceRefs: allSourceRefs,
      bridgeRefs,
      processed: sourceMessages.map(m => m.id),
      excluded: [],
      unprocessed: [],
    },
  };
}

/**
 * Extract concise knownBy actor list for any Memo 2.0 OR legacy 1.x record.
 */
export function extractKnownBy(record) {
  if (Array.isArray(record?.knownBy) && record.knownBy.length) {
    return [...new Set(record.knownBy.map(s => String(s ?? '').trim()).filter(Boolean))];
  }
  const fromAwareness = (record?.awareness ?? [])
    .filter(a => !['explicitly_unaware', 'mistaken'].includes(a?.status ?? a?.knowledgeStatus))
    .map(a => a?.person ?? a?.subject)
    .filter(Boolean);
  if (fromAwareness.length) return [...new Set(fromAwareness.map(s => String(s).trim()))];
  if (record?.category === 'relationshipChanges') {
    return [...new Set([record.from ?? record.subject, record.to ?? record.object].filter(Boolean))];
  }
  return [...new Set((record?.participants ?? []).map(s => String(s ?? '').trim()).filter(Boolean))];
}

/**
 * Extract explicit infoGap / unawareness notes from Memo 2.0 or legacy awareness.
 */
export function extractInfoGap(record) {
  if (typeof record?.infoGap === 'string' && record.infoGap.trim()) return record.infoGap.trim();
  const gaps = (record?.awareness ?? [])
    .filter(a => ['explicitly_unaware', 'mistaken'].includes(a?.status ?? a?.knowledgeStatus))
    .map(a => {
      const who = a.person ?? a.subject ?? '他人';
      const detail = narrativeText(a.knowledge ?? a.fact ?? a.content);
      const tag = (a.status ?? a.knowledgeStatus) === 'mistaken' ? '误以为' : '不知情';
      return detail ? `${who}（${tag}）：${detail}` : `${who}不知情`;
    });
  return gaps.slice(0, 2).join('；');
}

// Universal RPG/MVU numeric counter fields in legacy 1.x archives that bloat recall unless explicitly queried
const LEGACY_NOISY_FACT_RE = /(?:当日销量|单日销量|当日收入|单日收入|收支明细|现金流水|零花钱|情绪值|好感度数值|经验值|\bxp\b|生命值|\bhp\b|\bmp\b|灵力值|法力值|内力值|体力值|精力值|饱食度|理智值|\bsan\b|进度条|当前点数|剩余点数|积分余额|金币余额|账户余额明细|战利品清单|背包明细|属性面板|骰点|检定值)/iu;

const LEGACY_FIELD_SYNONYMS = [
  [/^(?:当前)?(?:修炼|修行|修为|境界)?(?:境界|等级|修为|实力|段位|状态)(?:修为|状态)?$/u, '当前境界'],
  [/^(?:身份|职业|社会身份|当前身份|所属势力|明面学籍身份)$/u, '身份与归属'],
  [/^(?:功法|核心功法|主修功法|修炼功法|武学)$/u, '核心功法'],
  [/^(?:居所|住址|当前住处|常驻地点|所在地)$/u, '常驻地点'],
  [/^(?:身体状况|伤势|健康状态)$/u, '身体状态'],
];

const RPG_PAREN_GAUGE_RE = /[（(][^（）()]{0,120}(?:经验\s*\d+|生命\s*\d+\/\d+|灵力\s*\d+\/\d+|\bHP\s*\d+|\bMP\s*\d+|\bxp\s*\d+)[^（）()]*[）)]/giu;

export function canonicalLegacyFieldLabel(label) {
  const clean = String(label ?? '').trim();
  for (const [re, canon] of LEGACY_FIELD_SYNONYMS) {
    if (re.test(clean)) return canon;
  }
  return clean;
}

/**
 * Clean & fold legacy 1.x entityFactChanges so 249 chaotic fields compress cleanly
 * into stable core facts without dropping user-queried details.
 */
export function cleanLegacyCharacterFacts(factCards, { query = '', limit = 6 } = {}) {
  const byCanonical = new Map();
  const qLower = String(query ?? '').toLocaleLowerCase();
  for (const card of factCards ?? []) {
    if (card.customModuleId) continue;
    const rawLabel = String(card.fieldLabel ?? factKey(card) ?? '').trim();
    if (!rawLabel) continue;
    const rawVal = narrativeText(factValue(card)).replace(RPG_PAREN_GAUGE_RE, '').trim();
    if (!rawVal || /^(?:null|undefined|unknown|未知|无)$/i.test(rawVal)) continue;
    // Skip RPG numeric counters unless explicitly asked
    const queried = rawLabel.length >= 2 && qLower.includes(rawLabel.toLocaleLowerCase());
    if (!queried && (LEGACY_NOISY_FACT_RE.test(rawLabel) || LEGACY_NOISY_FACT_RE.test(rawVal))) continue;
    const canon = canonicalLegacyFieldLabel(rawLabel);
    const floor = Math.max(-1, ...sourceFloors(card));
    const prev = byCanonical.get(canon);
    if (!prev || floor >= prev.floor) {
      byCanonical.set(canon, {
        label: canon,
        value: rawVal.length > 180 ? `${rawVal.slice(0, 180).trimEnd()}…` : rawVal,
        floor,
        queried,
        importance: card.importanceLevel ?? 3,
      });
    }
  }
  return [...byCanonical.values()]
    .sort((a, b) => Number(b.queried) - Number(a.queried) || b.importance - a.importance || b.floor - a.floor)
    .slice(0, limit);
}

/**
 * Group legacy 1.x events into synthetic warm-tier macro summaries when a
 * floor window lacks native Memo 2.0 `大总结` cards.
 */
export function synthesizeLegacyMacroWindows(cards, { startFloor, endFloor, windowSize = 20 } = {}) {
  const floorCache = new WeakMap();
  const floorsOf = c => {
    let fl = floorCache.get(c);
    if (!fl) {
      fl = sourceFloors(c);
      floorCache.set(c, fl);
    }
    return fl;
  };
  const eligible = (cards ?? []).filter(c => {
    if (c.category !== 'events' || c.isFocusArchive) return false;
    const floors = floorsOf(c);
    if (!floors.length) return false;
    const maxF = Math.max(...floors);
    return maxF >= startFloor && maxF <= endFloor;
  });
  if (!eligible.length) return [];

  const buckets = new Map();
  for (const card of eligible) {
    const maxF = Math.max(...floorsOf(card));
    const bucketKey = Math.floor(maxF / Math.max(5, windowSize));
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push(card);
  }

  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, group]) => {
      const sorted = [...group].sort((a, b) => {
        const fa = Math.min(...floorsOf(a)), fb = Math.min(...floorsOf(b));
        return fa - fb;
      });
      // Keep top-importance or chronological key events to form a rich, lossless batch arc
      const picked = sorted.length <= 5
        ? sorted
        : [...sorted]
          .sort((a, b) => (b.importanceLevel ?? 3) - (a.importanceLevel ?? 3) || (b.description?.length ?? 0) - (a.description?.length ?? 0))
          .slice(0, 5)
          .sort((a, b) => Math.min(...floorsOf(a)) - Math.min(...floorsOf(b)));
      const participants = [...new Set(picked.flatMap(e => e.participants ?? []))].slice(0, 10);
      const locations = [...new Set(picked.map(e => String(e.location ?? '').trim()).filter(Boolean))].slice(0, 4);
      const times = [...new Set(picked.map(e => narrativeText(e.temporal?.occurredAt ?? e.temporal)).filter(Boolean))];
      const timeRange = times.length >= 2 ? `${times[0]} 至 ${times.at(-1)}` : (times[0] || '');
      const summary = picked.map(e => {
        const title = recordTitle(e);
        const body = String(e.recallSummary || e.description || '').trim();
        const clipped = body.length > 170 ? `${body.slice(0, 170).trimEnd()}…` : body;
        return title && !clipped.startsWith(title) ? `【${title}】${clipped}` : clipped;
      }).join('\n');
      const allFloors = picked.flatMap(floorsOf);
      return {
        id: `legacy-macro-${Math.min(...allFloors)}-${Math.max(...allFloors)}`,
        synthetic: true,
        floorRange: [Math.min(...allFloors), Math.max(...allFloors)],
        time: timeRange,
        location: locations.join('、'),
        participants,
        summary,
        cardIds: picked.map(e => e.id),
      };
    });
}
