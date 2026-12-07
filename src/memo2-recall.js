/**
 * Memo 2.0 Three-Tier Hot/Warm/Cold YAML Recall Engine
 * with Multi-Signal Weighted Hybrid Retrieval:
 *  - Anchor-safe Hot (~25 rounds) + Warm (~25-100 rounds) generous continuity
 *  - Active Relationships (with knownBy evolution chains), Active Long Threads & DIY
 *  - Cold (>100 rounds) Owner-Concept Co-occurrence Graph + Concept Clusters
 *    + Field-Tier Weights + IDF High-Freq Character Damping + Vector/Rerank Fusion
 *  - Top-priority `重点精记` (Focus Archive)
 *  - Zero floor/batch numbers in emitted YAML
 */

import { tokenizeChinese, retrieveMemories } from './retrieval.js';
import { estimateUnits } from './utils.js';
import { buildDictionary, dictionaryQuery } from './product-dictionary.js';
import { sourceFloors, narrativeText, recordTitle } from './product-narrative.js';
import { extractSceneSignals, classifyPersonIntent } from './product-recall-packing.js';
import { characterRecordSubjects, factValue } from './product-person-profiles.js';
import { foldName } from './persona-identity.js';
import { memoryHistoryIntent } from './memory-current-state.js';
import { parseModuleField, activeModules } from './product-custom-modules.js';
import { renderRecallYaml, stripProvenanceFloors } from './memo2-yaml.js';
import {
  cleanLegacyCharacterFacts,
  extractKnownBy,
  extractInfoGap,
  isTerminalThreadState,
  synthesizeLegacyMacroWindows,
  threadStateLabel,
} from './memo2-schema.js';
import { stripNonStoryRpgBlocks } from './memo2-summary.js';

/**
 * General-purpose Chinese conceptual synonym clusters for non-exact semantic
 * expansion (works offline across any RPG / novel setting without hardcoding).
 */
const CONCEPT_CLUSTERS = Object.freeze([
  ['功法', '心法', '秘籍', '正传', '剑法', '剑术', '武学', '术法', '剑意', '口诀', '修行', '修炼', '传授', '内功', '灵气', '参同契', '招式', '法门', '吐纳', '功诀', '锻体', '灵识'],
  ['武器', '法器', '兵器', '短刀', '长剑', '佩剑', '名刀', '太刀', '枪械', '匕首', '符箓', '法宝', '装备', '护具'],
  ['丹药', '药剂', '灵石', '灵药', '草药', '伤势', '疗伤', '治疗', '解毒', '中毒', '恢复', '灵泉', '补药'],
  ['通讯', '短信', '电话', '手机', '电报', '联络', '联系', '消息', '传讯', '发信', '留言', '邮件', '号码'],
  ['钱财', '资金', '账款', '欠款', '经费', '悬赏', '赏金', '赎金', '支票', '报酬', '酬劳', '财产', '赃款', '费用'],
  ['秘密', '真相', '隐瞒', '骗局', '伪装', '卧底', '身世', '真名', '来历', '暗线', '内情', '底细', '身份'],
  ['约定', '承诺', '契约', '委托', '交易', '合作', '同盟', '条件', '要求', '誓言', '赌约', '计划', '安排'],
  ['家族', '宗门', '家主', '族人', '本邸', '家规', '除籍', '门派', '世家', '继承', '家传', '执事', '拜帖'],
  ['学校', '教室', '班主任', '转学', '旁听证', '考试', '武道馆', '社团', '道场', '同学', '学姐', '学妹'],
  ['葬礼', '安葬', '墓地', '坟墓', '禅院', '寺庙', '祭拜', '遗物', '父母', '遗体', '骨灰'],
  ['绑架', '刺杀', '袭击', '埋伏', '劫匪', '绑匪', '暗杀', '通缉', '围剿', '追杀', '冲突', '交手', '对峙'],
  ['情报', '档案', '详档', '调查', '密报', '线索', '探查', '监视', '追踪', '据点', '线人'],
  ['感情', '告白', '婚约', '亲密', '坦白', '吃醋', '约会', '同居', '关系', '信任', '依赖', '疏远'],
  ['福地', '遗迹', '秘境', '灵脉', '觉醒', '异动', '封印', '禁地', '阵法', '结界'],
]);

const TERM_TO_CLUSTERS = new Map();
for (const [idx, cluster] of CONCEPT_CLUSTERS.entries()) {
  for (const term of cluster) {
    if (!TERM_TO_CLUSTERS.has(term)) TERM_TO_CLUSTERS.set(term, []);
    TERM_TO_CLUSTERS.get(term).push(idx);
  }
}

const BOOK_TITLE_RE = /《([^《》]{2,24})》/gu;
const POSSESSIVE_CONCEPT_RE = /([\u4e00-\u9fff]{2,8})(?:家|氏|门|派|族)?(?:的|之|里|那边的?)([\u4e00-\u9fff]{2,8})/gu;

const STOP_QUERY_WORDS = new Set([
  '什么', '怎么', '怎样', '如何', '为什么', '为何', '现在', '刚才', '刚刚', '一下', '这个', '那个', '这些', '那些',
  '我们', '你们', '他们', '她们', '自己', '这里', '那里', '事情', '问题', '情况', '东西', '地方', '时候',
  '继续', '然后', '接着', '已经', '还是', '就是', '不是', '可以', '应该', '知道', '觉得', '看到', '听到',
  '回来', '回去', '过来', '过去', '之后', '之前', '以后', '以前', '开始', '结束', '说话', '说道', '起来', '下来',
  '出来', '进去', '一起', '没有', '不要', '不能', '可能', '那么', '这么', '所以', '因为', '但是', '不过',
  '如果', '虽然', '而且', '或者', '还有', '只是', '一直', '原来', '其实', '真的', '确实', '终于', '对了', '别让',
]);

// Lightweight cache for archive-wide Entity-Concept Association Graph
const graphCache = new WeakMap();

/**
 * Automatically build an archive-level Entity <-> Concept / Proper-Title graph
 * from existing memory cards with zero story-specific hardcoding.
 */
export function buildEntityConceptGraph(cards, lexicon) {
  if (Array.isArray(cards) && graphCache.has(cards)) return graphCache.get(cards);
  const ownerToTitles = new Map();
  const ownerToCues = new Map();
  const ownerAliases = new Map();
  const titleToClusters = new Map();

  // Map clan/surname roots & full names from dictionary
  for (const entry of lexicon?.entries ?? []) {
    if (entry.disabled) continue;
    const canon = foldName(entry.name);
    const roots = new Set([canon]);
    for (const a of entry.aliases ?? []) if (a.length >= 2) roots.add(foldName(a));
    // Add 2-char clan/surname root for 3-4 char East Asian names (e.g. 霜月纱季 -> 霜月, 霜月家)
    if (/^[\u4e00-\u9fff]{3,4}$/u.test(entry.name)) {
      const prefix2 = foldName(entry.name.slice(0, 2));
      roots.add(prefix2);
      roots.add(`${prefix2}家`);
    }
    for (const root of roots) {
      if (!ownerAliases.has(root)) ownerAliases.set(root, new Set());
      ownerAliases.get(root).add(canon);
      for (const a of entry.aliases ?? []) if (a.length >= 2) ownerAliases.get(root).add(foldName(a));
    }
  }

  const addToMap = (map, key, val) => {
    if (!key || !val) return;
    let bucket = map.get(key);
    if (!bucket) { bucket = new Map(); map.set(key, bucket); }
    bucket.set(val, (bucket.get(val) ?? 0) + 1);
  };

  for (const card of cards ?? []) {
    if (!card || card.category === 'awarenessChanges') continue;
    const blob = `${card.title ?? ''} ${card.description ?? ''} ${(card.searchCues ?? card.tags ?? []).join(' ')}`;
    if (!blob.trim()) continue;
    const titles = [];
    for (const m of blob.matchAll(BOOK_TITLE_RE)) {
      const t = foldName(m[1].trim());
      if (t.length >= 2) titles.push(t);
    }
    const cues = [...(card.searchCues ?? []), ...(card.tags ?? [])]
      .map(s => foldName(String(s ?? '').trim()))
      .filter(s => s.length >= 2 && s.length <= 20);
    if (!titles.length && !cues.length) continue;

    // Tag each discovered 《Title》 with the concept clusters present in its card context
    if (titles.length) {
      const cardFold = foldName(blob);
      const cardClusters = new Set();
      for (const [term, cids] of TERM_TO_CLUSTERS.entries()) {
        if (cardFold.includes(term)) for (const cid of cids) cardClusters.add(cid);
      }
      if (cardClusters.size) {
        for (const title of titles) {
          let set = titleToClusters.get(title);
          if (!set) { set = new Set(); titleToClusters.set(title, set); }
          for (const cid of cardClusters) set.add(cid);
        }
      }
    }

    // Associate discovered titles & cues with participants and 2-char clan prefixes in the card
    const actors = new Set([
      ...(card.participants ?? []),
      card.entity, card.subject, card.from, card.to,
    ].filter(Boolean).map(s => foldName(String(s).trim())));
    for (const actor of [...actors]) {
      if (/^[\u4e00-\u9fff]{3,4}$/u.test(actor)) actors.add(actor.slice(0, 2));
      if (actor.endsWith('家') && actor.length >= 3) actors.add(actor.slice(0, -1));
    }
    // Also detect explicit clan mentions "XX家" in text
    for (const m of blob.matchAll(/([\u4e00-\u9fff]{2,3})家/gu)) {
      const root = foldName(m[1]);
      actors.add(root);
      actors.add(`${root}家`);
    }

    for (const actor of actors) {
      for (const title of titles) addToMap(ownerToTitles, actor, title);
      for (const cue of cues) {
        if (cue !== actor) addToMap(ownerToCues, actor, cue);
      }
    }
  }

  const graph = { ownerToTitles, ownerToCues, ownerAliases, titleToClusters };
  if (Array.isArray(cards)) graphCache.set(cards, graph);
  return graph;
}

/**
 * Expand a user query into structured multi-signal facets:
 * - ownerAnchors: specific people/clans/factions mentioned
 * - conceptTerms: expanded concept cluster terms
 * - associatedTitles: proper titles (《...》) linked in the archive to owner + concept
 * - ownerConceptPairs: explicit (owner, conceptCluster) pairs like ("霜月", 功法簇)
 * - rareQueryTerms: substantive 2+ char terms from the query
 */
export function expandConceptualQuery(query, lexicon, graph) {
  const cleanQuery = stripNonStoryRpgBlocks(String(query ?? ''), { stripBilingual: true });
  const folded = foldName(cleanQuery);
  const ownerAnchors = new Set();
  const conceptClusterIds = new Set();
  const conceptTerms = new Set();
  const ownerConceptPairs = [];
  const associatedTitles = new Set();

  // 1. Detect concept terms directly present in query
  for (const [term, clusterIds] of TERM_TO_CLUSTERS.entries()) {
    if (folded.includes(term)) {
      for (const cid of clusterIds) {
        conceptClusterIds.add(cid);
        for (const syn of CONCEPT_CLUSTERS[cid]) conceptTerms.add(syn);
      }
    }
  }

  // 2. Detect possessive / clan-owner phrases: "霜月家的功法", "月见里家的拜帖", "小森的情报"
  for (const m of cleanQuery.matchAll(POSSESSIVE_CONCEPT_RE)) {
    const rawOwner = foldName(m[1].replace(/家$/u, ''));
    const rawConcept = foldName(m[2].replace(/(?:是怎么.*|是什么.*|如何.*|怎样.*|在哪.*|有哪.*|到底.*|究竟.*|吗|呢|呀|啊)$/u, ''));
    if (rawOwner.length < 2 || !rawConcept || STOP_QUERY_WORDS.has(rawOwner)) continue;
    ownerAnchors.add(rawOwner);
    const expandedOwners = new Set([rawOwner, `${rawOwner}家`]);
    for (const canon of graph.ownerAliases.get(rawOwner) ?? []) expandedOwners.add(canon);

    const matchedCids = new Set();
    for (const [term, cids] of TERM_TO_CLUSTERS.entries()) {
      if (rawConcept.includes(term) || term.includes(rawConcept)) {
        for (const cid of cids) matchedCids.add(cid);
      }
    }
    const pairTerms = new Set([rawConcept]);
    for (const cid of matchedCids) {
      conceptClusterIds.add(cid);
      for (const syn of CONCEPT_CLUSTERS[cid]) {
        conceptTerms.add(syn);
        pairTerms.add(syn);
      }
    }
    ownerConceptPairs.push({
      rawOwner,
      owners: [...expandedOwners],
      rawConcept,
      conceptTerms: [...pairTerms],
    });
  }

  // 3. Also harvest dictionary-matched owners and look up their archive-associated titles
  const dictHit = dictionaryQuery(cleanQuery, lexicon, { expandTopics: false });
  for (const term of dictHit.terms ?? []) {
    const root = foldName(term.name);
    ownerAnchors.add(root);
    if (/^[\u4e00-\u9fff]{3,4}$/u.test(root)) ownerAnchors.add(root.slice(0, 2));
  }
  for (const m of cleanQuery.matchAll(/([\u4e00-\u9fff]{2,3})家/gu)) {
    ownerAnchors.add(foldName(m[1]));
  }

  // Link owner anchors to archive-discovered proper titles (e.g. 霜月 -> 霜天一气·宗家正传)
  // Rank titles by direct owner-root overlap + direct concept-term overlap so exact
  // domain titles (《霜天一气·宗家正传》) outrank incidental same-day titles (《早春赋》).
  const pairOwnerRoots = new Set(ownerConceptPairs.flatMap(p => [p.rawOwner, ...p.owners]));
  const targetOwners = pairOwnerRoots.size ? [...pairOwnerRoots] : [...ownerAnchors];
  const scoredTitles = new Map();
  for (const owner of targetOwners) {
    const titleCounts = graph.ownerToTitles.get(owner);
    if (!titleCounts) continue;
    for (const [title, count] of titleCounts.entries()) {
      if (count < 1) continue;
      const sharesRootChar = owner.length >= 2 && [...owner.slice(0, 2)].some(ch => title.includes(ch));
      const matchesConcept = [...conceptTerms].some(ct => title.includes(ct));
      const titleClusters = graph.titleToClusters?.get(title);
      const sharesCluster = titleClusters && [...conceptClusterIds].some(cid => titleClusters.has(cid));
      if (!sharesRootChar && !matchesConcept && !(sharesCluster && pairOwnerRoots.has(owner))) continue;
      const weight = (sharesRootChar ? 4.5 : 0) + (matchesConcept ? 3.5 : 0) + (sharesCluster ? 1.0 : 0) + Math.min(2, count * 0.4);
      if (weight > (scoredTitles.get(title) ?? 0)) scoredTitles.set(title, weight);
    }
  }
  const rankedTitles = [...scoredTitles.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  for (const [title] of rankedTitles) associatedTitles.add(title);

  // 4. Substantive query tokens (2+ chars, excluding stop words)
  const rareQueryTerms = [...new Set(
    tokenizeChinese(cleanQuery).filter(t => [...t].length >= 2 && !STOP_QUERY_WORDS.has(t))
  )];

  return {
    cleanQuery,
    ownerAnchors: [...ownerAnchors],
    conceptTerms: [...conceptTerms],
    associatedTitles: [...associatedTitles],
    ownerConceptPairs,
    rareQueryTerms,
    dictHit,
  };
}

function cardMaxFloor(card) {
  const floors = sourceFloors(card);
  if (floors.length) return Math.max(...floors);
  if (Array.isArray(card?.floorRange) && card.floorRange.length) return Math.max(...card.floorRange.filter(Number.isInteger));
  return Number.isInteger(card?.floorIndex) ? card.floorIndex : -1;
}

function cardMinFloor(card) {
  const floors = sourceFloors(card);
  if (floors.length) return Math.min(...floors);
  if (Array.isArray(card?.floorRange) && card.floorRange.length) return Math.min(...card.floorRange.filter(Number.isInteger));
  return Number.isInteger(card?.floorIndex) ? card.floorIndex : -1;
}

function cardTimeText(card) {
  const t = card?.temporal ?? card?.time;
  if (!t) return '';
  if (typeof t === 'string') return t.trim();
  return narrativeText(t.occurredAt ?? t.actualAt ?? t.plannedFor ?? t.assertedAt ?? t).trim();
}

function buildRelationshipChains(cards, activePeopleSet, canonical) {
  const relCards = (cards ?? []).filter(c => c.category === 'relationshipChanges' && !['retracted', 'superseded'].includes(c.lifecycleState));
  const groups = new Map();
  for (const r of relCards) {
    const aRaw = String(r.from ?? r.subject ?? '').trim();
    const bRaw = String(r.to ?? r.object ?? '').trim();
    if (!aRaw || !bRaw) continue;
    const a = canonical(aRaw), b = canonical(bRaw);
    const pairKey = [foldName(a), foldName(b)].sort().join('|');
    if (!groups.has(pairKey)) groups.set(pairKey, { pair: [a, b], pairKeys: [foldName(a), foldName(b)], rows: [] });
    groups.get(pairKey).rows.push(r);
  }

  const out = [];
  for (const g of groups.values()) {
    const relevance = g.pairKeys.filter(k => activePeopleSet.has(k)).length;
    if (relevance === 0) continue;
    const ordered = g.rows.sort((x, y) => cardMaxFloor(x) - cardMaxFloor(y));
    const latestRow = ordered.at(-1);
    // Compact milestone chain A -> B -> C (anti-bloat at 3,000 floors)
    const milestones = ordered.length > 5
      ? [ordered[0], ...ordered.slice(-4)]
      : ordered;
    const chainParts = [];
    for (const row of milestones) {
      const label = String(row.stage ?? '').trim() ||
        String(row.description ?? '').replace(/^[^：:]+[：:]\s*/u, '').slice(0, 48).trim();
      if (label && chainParts.at(-1) !== label) chainParts.push(label);
    }
    const latestDesc = String(latestRow.description ?? '').trim();
    const knownBy = [...new Set(ordered.slice(-2).flatMap(extractKnownBy))];
    out.push({
      pair: g.pair,
      chain: chainParts.length > 1 ? chainParts.join(' → ') : '',
      latest: latestDesc.length > 260 ? `${latestDesc.slice(0, 260).trimEnd()}…` : latestDesc,
      knownBy: knownBy.length ? knownBy : [...g.pair],
      relevance,
      lastFloor: cardMaxFloor(latestRow),
      cardIds: ordered.map(r => r.id),
      latestCard: latestRow,
    });
  }

  return out.sort((a, b) => b.relevance - a.relevance || b.lastFloor - a.lastFloor);
}

function buildActiveThreads(cards, activePeopleSet, queryTerms, canonical) {
  const rows = (cards ?? []).filter(c => c.category === 'commitmentChanges' && !['retracted', 'superseded'].includes(c.lifecycleState));
  const byTitle = new Map();
  for (const c of rows) {
    const title = String(c.threadTitle || c.title || recordTitle(c) || String(c.content ?? '').slice(0, 28)).trim();
    const key = foldName(title);
    if (!key) continue;
    const floor = cardMaxFloor(c);
    const prev = byTitle.get(key);
    if (!prev || floor >= prev.floor) {
      byTitle.set(key, { record: c, title, floor });
    }
  }

  const active = [];
  for (const { record, title, floor } of byTitle.values()) {
    if (isTerminalThreadState(record.state)) continue;
    const participants = (record.participants ?? []).map(p => canonical(p));
    const personHits = participants.filter(p => activePeopleSet.has(foldName(p))).length;
    const blob = foldName(`${title} ${record.content ?? record.description ?? ''}`);
    const topicHits = queryTerms.filter(t => blob.includes(t)).length;
    active.push({
      id: record.id,
      title,
      status: threadStateLabel(record.state),
      participants,
      content: String(record.content ?? record.description ?? '').slice(0, 220),
      knownBy: extractKnownBy(record),
      score: personHits * 4 + topicHits * 3 + (record.memo2Version === 2 ? 2 : 0),
      floor,
      record,
    });
  }

  return active.sort((a, b) => b.score - a.score || b.floor - a.floor);
}

function buildDiyRecallItems(cards, customModules, activePeopleSet, queryTerms, canonical) {
  const mods = activeModules(customModules ?? []).filter(m => m.inject || m.recallMode === 'always' || m.recallMode === 'search');
  if (!mods.length) return [];
  const modMap = new Map(mods.map(m => [m.id, m]));
  const grouped = new Map();

  for (const card of cards ?? []) {
    const parsed = parseModuleField(card.fieldKey ?? card.field ?? card.key ?? '');
    if (!parsed) continue;
    const mod = modMap.get(parsed.moduleId);
    const fieldDef = mod?.fields?.find(f => f.id === parsed.fieldId);
    if (!mod || !fieldDef) continue;
    const subject = mod.scope === 'global' ? '全局' : canonical(String(card.entity ?? mod.subject ?? '全局').trim());
    const key = `${mod.id}|${fieldDef.id}|${foldName(subject)}`;
    if (!grouped.has(key)) grouped.set(key, { mod, fieldDef, subject, rows: [] });
    grouped.get(key).rows.push(card);
  }

  const out = [];
  for (const g of grouped.values()) {
    const recallMode = g.mod.recallMode ?? (g.mod.inject ? 'always' : 'search');
    const isGlobal = g.mod.scope === 'global' || g.subject === '全局';
    const personActive = isGlobal || activePeopleSet.has(foldName(g.subject));
    const ordered = g.rows.sort((a, b) => cardMaxFloor(a) - cardMaxFloor(b));
    const updateMode = g.fieldDef.updateMode ?? g.mod.updateMode ?? 'overwrite';
    const values = ordered.map(r => narrativeText(factValue(r)).trim()).filter(Boolean);
    if (!values.length) continue;

    let renderedVal;
    if (updateMode === 'evolve') {
      const compact = values.length > 5 ? [values[0], ...values.slice(-4)] : values;
      renderedVal = compact.join(' → ');
    } else if (updateMode === 'append') {
      renderedVal = values.slice(-4).join('；');
    } else {
      renderedVal = values.at(-1);
    }

    const blob = foldName(`${g.mod.name} ${g.fieldDef.label} ${g.subject} ${renderedVal}`);
    const queryHit = queryTerms.some(t => blob.includes(t));
    if (recallMode === 'always' && !personActive && !queryHit) continue;
    if (recallMode === 'search' && !queryHit) continue;

    out.push({
      id: ordered.at(-1).id,
      subject: g.subject,
      label: `${g.mod.name}·${g.fieldDef.label}`,
      value: renderedVal.slice(0, 260),
      knownBy: extractKnownBy(ordered.at(-1)),
      priority: (queryHit ? 4 : 0) + (personActive ? 2 : 0),
      record: ordered.at(-1),
    });
  }

  return out.sort((a, b) => b.priority - a.priority);
}

/**
 * Multi-signal weighted scoring for Cold (>100 rounds) and Focus Archive cards.
 * Combines:
 *  1. Owner+Concept Co-occurrence & Auto-discovered Associated Titles ("霜月家的功法" -> 霜天一气正传)
 *  2. Field-Tier Weights (searchCues 2.4x > title 1.8x > location/entities 1.5x > body 1.0x)
 *  3. IDF High-Frequency Character Damping (prevents 300-floor protagonist explosion)
 *  4. Focus Archive Priority Boost (2.2x)
 *  5. Optional Semantic Vector + Rerank Hybrid Fusion
 */
async function scoreColdAndFocusCandidates({
  coldCards,
  focusCards,
  expansion,
  lexicon,
  index,
  vectorAdapter,
  reranker,
  settings,
  historyIntent,
  casualPeople = new Set(),
  signal,
}) {
  const allSearchable = [...focusCards, ...coldCards];
  if (!allSearchable.length) return { focusHits: [], coldHits: [], trace: { vector: { status: 'disabled' }, rerank: { status: 'disabled' } } };

  // Build document frequency table across cold corpus for IDF & high-frequency person damping
  const corpusSize = Math.max(1, coldCards.length);
  const personDf = new Map();
  const termDf = new Map();
  const personEntries = (lexicon?.entries ?? []).filter(e => !e.disabled && e.kind === '人物');
  const personNameSet = new Set(personEntries.flatMap(e => [e.name, ...(e.aliases ?? [])]).map(foldName).filter(n => n.length >= 2));
  const casualTermSet = new Set();
  for (const e of personEntries) {
    if (casualPeople.has(foldName(e.name))) {
      casualTermSet.add(foldName(e.name));
      for (const a of e.aliases ?? []) if (a.length >= 2) casualTermSet.add(foldName(a));
    }
  }

  for (const card of coldCards) {
    const actors = new Set((card.participants ?? []).map(foldName));
    for (const a of actors) personDf.set(a, (personDf.get(a) ?? 0) + 1);
    const blob = foldName(`${card.title ?? ''} ${(card.searchCues ?? card.tags ?? []).join(' ')} ${card.location ?? ''} ${card.description ?? ''}`);
    for (const t of expansion.rareQueryTerms) {
      if (blob.includes(t)) termDf.set(t, (termDf.get(t) ?? 0) + 1);
    }
  }

  const isHighFreqPerson = term => {
    if (casualTermSet.has(term)) return true;
    if (!personNameSet.has(term)) return false;
    const df = personDf.get(term) ?? 0;
    return df / corpusSize > 0.12 || df >= 15;
  };

  // Non-person substantive terms from query
  const topicTerms = expansion.rareQueryTerms.filter(t => !personNameSet.has(t));
  const queryHasExplicitTopic = topicTerms.length > 0 || expansion.ownerConceptPairs.length > 0 || expansion.conceptTerms.length > 0;

  // Optional online vector / rerank fusion via existing retrieveMemories when available
  const vectorScores = new Map();
  const rerankScores = new Map();
  let vectorTrace = { status: vectorAdapter ? 'skipped' : 'disabled' };
  let rerankTrace = { status: reranker ? 'skipped' : 'disabled' };

  if ((vectorAdapter || reranker) && index) {
    try {
      const searchableIds = new Set(allSearchable.map(c => c.id));
      const onlineQuery = [
        expansion.cleanQuery,
        ...expansion.associatedTitles,
        ...expansion.conceptTerms.slice(0, 8),
      ].filter(Boolean).join(' ');
      const res = await retrieveMemories({
        index,
        query: onlineQuery,
        limit: Math.max(24, settings.retrievalCandidateLimit ?? 28),
        vectorAdapter,
        reranker,
        signal,
        filter: c => searchableIds.has(c.id),
        totalTimeoutMs: settings.retrievalTimeoutMs,
        vectorTimeoutMs: settings.vectorTimeoutMs,
        vectorOptions: {
          rankConstant: settings.fusionRankConstant ?? 60,
          localWeight: settings.fusionLocalWeight ?? 1,
          vectorWeight: settings.vectorWeight ?? 1,
        },
        rerankOptions: {
          timeoutMs: settings.rerankTimeoutMs ?? 4000,
          maxCandidates: settings.rerankMaxCandidates ?? 24,
        },
      });
      vectorTrace = res.trace?.vector ?? vectorTrace;
      rerankTrace = res.trace?.rerank ?? rerankTrace;
      for (const c of res.candidates ?? []) {
        if (Number.isFinite(c.vectorScore)) vectorScores.set(c.id, c.vectorScore);
        if (Number.isFinite(c.rerankScore)) rerankScores.set(c.id, c.rerankScore);
      }
    } catch {
      // Keep rich local multi-signal results if online stage degrades
    }
  }

  const scored = [];
  for (const card of allSearchable) {
    const isFocus = Boolean(card.isFocusArchive);
    const cuesText = foldName([...(card.searchCues ?? []), ...(card.tags ?? [])].join(' '));
    const titleText = foldName(card.title ?? '');
    const locText = foldName(String(card.location ?? ''));
    const bodyText = foldName(`${card.description ?? ''} ${card.recallSummary ?? ''} ${card.aftermath ?? ''}`);
    const actorList = (card.participants ?? []).map(foldName);
    const fullText = `${titleText} ${cuesText} ${locText} ${bodyText} ${actorList.join(' ')}`;

    let score = 0;
    let hasSubstantiveSignal = false;
    const reasons = [];

    // Signal 1: Explicit Owner + Concept Co-occurrence ("霜月家的功法" -> 霜天一气正传)
    for (const pair of expansion.ownerConceptPairs) {
      const hitsOwner = pair.owners.some(o => fullText.includes(o));
      const hitsConcept = pair.conceptTerms.some(ct => fullText.includes(ct));
      const hitsAssociatedTitle = expansion.associatedTitles.some(t => fullText.includes(t));
      if (hitsOwner && (hitsConcept || hitsAssociatedTitle)) {
        score += 4.2;
        hasSubstantiveSignal = true;
        reasons.push(`归属概念共现:${pair.rawOwner}+${pair.rawConcept}`);
      } else if (hitsAssociatedTitle && hitsConcept) {
        score += 3.8;
        hasSubstantiveSignal = true;
        reasons.push(`关联专名+概念`);
      }
    }

    // Signal 2: Auto-discovered Archive Associated Proper Titles (e.g., 霜天一气·宗家正传)
    for (const [tIdx, title] of expansion.associatedTitles.entries()) {
      const rankBoost = tIdx === 0 ? 1.45 : tIdx === 1 ? 1.2 : 0.9;
      if (cuesText.includes(title) || titleText.includes(title)) {
        score += 4.2 * rankBoost;
        hasSubstantiveSignal = true;
        reasons.push(`关联专名:${title}`);
      } else if (bodyText.includes(title)) {
        score += 3.0 * rankBoost;
        hasSubstantiveSignal = true;
        reasons.push(`正文关联专名:${title}`);
      }
    }

    // Signal 3: Field-Tier Weighted Query Term Hits with IDF Rarity + High-Freq Person Damping
    let rareTermHits = 0;
    let dampedPersonHits = 0;
    for (const term of expansion.rareQueryTerms) {
      const inCue = cuesText.includes(term);
      const inTitle = titleText.includes(term);
      const inLoc = locText.includes(term);
      const inBody = bodyText.includes(term);
      if (!inCue && !inTitle && !inLoc && !inBody) continue;

      if (isHighFreqPerson(term)) {
        // High-frequency protagonist/partner name alone CANNOT explode 300 floors of history!
        score += 0.25;
        dampedPersonHits++;
        continue;
      }

      const df = termDf.get(term) ?? 1;
      const idf = Math.log(1 + (corpusSize - df + 0.5) / (df + 0.5));
      const idfFactor = Math.min(2.8, Math.max(0.5, idf * 0.65));
      let tierMult = 1.0;
      if (inCue) tierMult = 2.4;
      else if (inTitle) tierMult = 1.8;
      else if (inLoc) tierMult = 1.5;

      const isRarePerson = personNameSet.has(term);
      const personFactor = isRarePerson ? 0.85 : 1.0;
      score += tierMult * idfFactor * personFactor;
      rareTermHits++;
      if (!isRarePerson || historyIntent || !queryHasExplicitTopic) {
        hasSubstantiveSignal = true;
      }
    }

    // Signal 4: General Concept Synonym Cluster hits (only additive when accompanied by anchor or cue hit)
    if (expansion.conceptTerms.length) {
      let conceptCueHits = 0;
      let conceptBodyHits = 0;
      for (const ct of expansion.conceptTerms) {
        if (cuesText.includes(ct) || titleText.includes(ct)) conceptCueHits++;
        else if (bodyText.includes(ct)) conceptBodyHits++;
      }
      if (conceptCueHits > 0) {
        score += Math.min(2.6, conceptCueHits * 0.9);
        if (expansion.ownerAnchors.some(o => fullText.includes(o))) hasSubstantiveSignal = true;
      } else if (conceptBodyHits > 0 && expansion.ownerAnchors.some(o => fullText.includes(o))) {
        score += Math.min(1.6, conceptBodyHits * 0.45);
        hasSubstantiveSignal = true;
      }
    }

    // Signal 5: Semantic Vector + Cross-Encoder Rerank Fusion
    const vec = vectorScores.get(card.id);
    const rr = rerankScores.get(card.id);
    if (Number.isFinite(vec) && vec >= 0.32) {
      score += vec * 5.0;
      if (vec >= 0.38) hasSubstantiveSignal = true;
    }
    if (Number.isFinite(rr) && rr >= 0.25) {
      score += rr * 6.5;
      if (rr >= 0.35) hasSubstantiveSignal = true;
    }

    // Signal 6: Focus Archive priority boost & pinned guarantee
    if (isFocus) {
      if (card.pinned) {
        score = Math.max(score * 2.2, 100);
        hasSubstantiveSignal = true;
      } else if (score > 0) {
        score *= 2.2;
      }
    }

    // Prefer rich micro summaries slightly over macro overviews in cold lookup
    if (!isFocus && card.summaryTier === 'micro') score *= 1.15;

    // Gate: block pure high-frequency protagonist-only hits (anti-300-floor explosion!)
    const hasHighValueSignal = expansion.ownerConceptPairs.length > 0 || expansion.associatedTitles.length > 0 || historyIntent;
    const minThreshold = isFocus ? 1.5 : (hasHighValueSignal ? 2.0 : 2.9);
    if (!isFocus && !hasSubstantiveSignal && dampedPersonHits > 0 && rareTermHits === 0) continue;
    if (!card.pinned && score < minThreshold) continue;

    scored.push({
      card,
      score,
      localScore: score,
      vectorScore: vec ?? null,
      rerankScore: rr ?? null,
      reasons,
      isFocus,
    });
  }

  scored.sort((a, b) => Number(Boolean(b.card.pinned)) - Number(Boolean(a.card.pinned)) || b.score - a.score || cardMaxFloor(b.card) - cardMaxFloor(a.card));

  const focusHits = scored.filter(s => s.isFocus).slice(0, 4);

  // Per-person diversity cap on cold hits to prevent one character flooding all slots
  const coldHits = [];
  const personCounts = new Map();
  const maxColdItems = Math.max(4, Math.min(12, settings.coldRecallLimit ?? 8));
  for (const item of scored) {
    if (item.isFocus) continue;
    if (coldHits.length >= maxColdItems) break;
    const primaryActor = foldName((item.card.participants ?? [])[0] ?? '');
    if (!historyIntent && primaryActor && isHighFreqPerson(primaryActor)) {
      const used = personCounts.get(primaryActor) ?? 0;
      if (used >= 3 && item.score < 5.5) continue;
      personCounts.set(primaryActor, used + 1);
    }
    coldHits.push(item);
  }

  return { focusHits, coldHits, trace: { vector: vectorTrace, rerank: rerankTrace } };
}

/**
 * Full Memo 2.0 Three-Tier YAML Recall Entrypoint.
 * Returns the exact result contract expected by `application/recall.js` & UI.
 */
export async function recallMemoryMemo2(cards, query, settings, {
  vectorAdapter = null,
  reranker = null,
  signal,
  index = null,
  dictionary = null,
  focusQuery = query,
  sceneContext = '',
  dossierPeople = [],
  customModules = [],
  sceneTime = '',
} = {}) {
  const startedAt = globalThis.performance?.now?.() ?? Date.now();
  const activeCards = (cards ?? []).filter(c => c && !['retracted', 'superseded'].includes(c.lifecycleState));
  const lexicon = dictionary ?? buildDictionary(activeCards, { aliases: settings.aliases, automatic: settings.dictionaryEnabled !== false });

  // Build canonical name resolver
  const canonMap = new Map();
  for (const e of lexicon.entries ?? []) {
    if (e.disabled) continue;
    const amb = new Set((e.ambiguous ?? []).map(foldName));
    for (const n of [e.name, ...(e.aliases ?? [])]) {
      const k = foldName(n);
      if (!amb.has(k)) canonMap.set(k, e.name);
    }
  }
  const canonical = name => canonMap.get(foldName(name)) ?? name;

  // Clean RPG noise from sceneContext & query before extracting on-stage actors
  const cleanedScene = stripNonStoryRpgBlocks(sceneContext, { stripBilingual: true });
  const cleanedFocusQuery = stripNonStoryRpgBlocks(focusQuery, { stripBilingual: true });
  const sceneSignals = extractSceneSignals(cleanedScene, lexicon, dossierPeople, cleanedFocusQuery);
  const historyIntent = memoryHistoryIntent(cleanedFocusQuery);

  // Build Entity-Concept Graph & Conceptual Query Expansion
  const graph = buildEntityConceptGraph(activeCards, lexicon);
  const expansion = expandConceptualQuery(cleanedFocusQuery, lexicon, graph);

  // Pronoun / short follow-up carry-over: if the user's message has no explicit entity/title
  // ("他当年是怎么参透的？"), carry over explicitly discussed people & 《titles》 from prior scene.
  const hasPronounRef = /[他她它那这]|刚才|当年|上次|之前|后来/u.test(cleanedFocusQuery);
  if (cleanedScene && hasPronounRef && !(expansion.dictHit.terms?.length) && !expansion.associatedTitles.length) {
    for (const p of sceneSignals.discussedPeople ?? []) {
      const k = foldName(canonical(p));
      if (k.length >= 2 && !expansion.rareQueryTerms.includes(k)) expansion.rareQueryTerms.push(k);
    }
    for (const m of cleanedScene.matchAll(BOOK_TITLE_RE)) {
      const t = foldName(m[1].trim());
      if (t.length >= 2 && !expansion.associatedTitles.includes(t)) expansion.associatedTitles.push(t);
    }
  }

  // Determine on-stage / active people (present + directly mentioned in focus query)
  const activePeople = new Set();
  const presentPeople = new Set();
  const casualPeople = new Set();
  for (const p of sceneSignals.presentPeople ?? []) {
    const c = foldName(canonical(p));
    activePeople.add(c);
    presentPeople.add(c);
  }
  for (const p of [...(sceneSignals.discussedPeople ?? []), ...dossierPeople]) {
    activePeople.add(foldName(canonical(p)));
  }
  for (const term of expansion.dictHit.terms ?? []) {
    const entry = (lexicon.entries ?? []).find(e => !e.disabled && e.name === term.name);
    if (entry?.kind === '人物') {
      const role = classifyPersonIntent(entry.name, entry.aliases ?? [], cleanedFocusQuery, presentPeople);
      if (role !== 'casual' || presentPeople.size === 0) activePeople.add(foldName(entry.name));
      else casualPeople.add(foldName(entry.name));
    }
  }

  // Anchor Hot/Warm/Cold boundaries to latestSummarizedFloor (fixes F942 vs F860 gap!)
  const storyCards = activeCards.filter(c => !c.isFocusArchive && ['events', 'summaryView'].includes(c.category));
  const allStoryFloors = storyCards.flatMap(sourceFloors).filter(Number.isInteger);
  const latestSummarizedFloor = allStoryFloors.length ? Math.max(...allStoryFloors) : 0;
  const hotSpan = Math.max(10, Number(settings.hotWindowFloors) || 50);   // ~25 rounds
  const warmSpan = Math.max(hotSpan + 20, Number(settings.warmWindowFloors) || 200); // ~100 rounds
  const hotCutoff = Math.max(0, latestSummarizedFloor - hotSpan + 1);
  const warmCutoff = Math.max(0, latestSummarizedFloor - warmSpan + 1);

  // Generous per-tier budgets (decoupled from old persisted 7500!)
  const focusBudget = Math.max(500, Number(settings.focusBudgetUnits) || 2500);
  const recentBudget = Math.max(2000, Number(settings.recentBudgetUnits) || 6000);
  const activeStateBudget = Math.max(1000, Number(settings.activeStateBudgetUnits) || 3000);
  const coldBudget = Math.max(1000, Number(settings.coldRecallBudgetUnits) || 3500);

  // Partition cards into Focus, Hot, Warm, Cold
  const focusCards = activeCards.filter(c => c.isFocusArchive);
  const nativeMacros = activeCards.filter(c => c.category === 'summaryView' && c.summaryTier === 'macro');
  const microEvents = activeCards.filter(c => c.category === 'events' && !c.isFocusArchive);

  // --- TIER 1A: HOT (Recent ~25 rounds, full rich `小总结`) ---
  const hotCandidates = microEvents
    .filter(c => cardMaxFloor(c) >= hotCutoff)
    .sort((a, b) => cardMinFloor(a) - cardMinFloor(b));

  // --- TIER 1B: WARM (~25-100 rounds, full rich `大总结` or synthesized legacy batch arcs) ---
  let warmCandidates = nativeMacros
    .filter(c => {
      const maxF = cardMaxFloor(c);
      return maxF >= warmCutoff && maxF < hotCutoff;
    })
    .sort((a, b) => cardMinFloor(a) - cardMinFloor(b))
    .map(c => ({
      id: c.id,
      card: c,
      time: cardTimeText(c),
      location: String(c.location ?? '').trim(),
      participants: c.participants ?? [],
      summary: String(c.text ?? c.description ?? '').trim(),
    }));

  // Legacy archive seamless fallback: synthesize warm batch arcs if native macro summaries don't cover Warm window
  if (!warmCandidates.length && latestSummarizedFloor > 0 && hotCutoff > warmCutoff) {
    const legacyMacros = synthesizeLegacyMacroWindows(microEvents, {
      startFloor: warmCutoff,
      endFloor: hotCutoff - 1,
      windowSize: 20,
    });
    warmCandidates = legacyMacros.map(m => ({
      id: m.id,
      card: null,
      cardIds: m.cardIds,
      time: m.time,
      location: m.location,
      participants: m.participants,
      summary: m.summary,
    }));
  }

  // Pack Hot + Warm inside generous recentBudget (Hot takes priority, Warm fills remaining)
  const chosenHot = [];
  const chosenWarm = [];
  const hotIds = new Set();
  const warmIds = new Set();
  let recentUsed = 0;

  // Prefer newest Hot items first if Hot exceeds 65% of recentBudget, then restore chronological order
  const hotCap = Math.floor(recentBudget * 0.62);
  const hotPickedReversed = [];
  for (let i = hotCandidates.length - 1; i >= 0; i--) {
    const c = hotCandidates[i];
    const body = String(c.description || c.recallSummary || '').trim();
    const item = {
      id: c.id,
      card: c,
      title: recordTitle(c),
      time: cardTimeText(c),
      location: String(c.location ?? '').trim(),
      participants: c.participants ?? [],
      body: body.length > 650 ? `${body.slice(0, 650).trimEnd()}…` : body,
      knownBy: extractKnownBy(c),
      infoGap: extractInfoGap(c),
    };
    const u = estimateUnits(`${item.title}\n${item.body}\n${item.infoGap}`) + 30;
    if (recentUsed + u > hotCap && hotPickedReversed.length >= 2) break;
    hotPickedReversed.push(item);
    hotIds.add(c.id);
    recentUsed += u;
  }
  chosenHot.push(...hotPickedReversed.reverse());

  // Fill Warm from newest to oldest within remaining recentBudget, then restore chronological order
  const warmPickedReversed = [];
  for (let i = warmCandidates.length - 1; i >= 0; i--) {
    const w = warmCandidates[i];
    const u = estimateUnits(`${w.time}\n${w.summary}`) + 30;
    if (recentUsed + u > recentBudget && warmPickedReversed.length >= 1) break;
    warmPickedReversed.push(w);
    if (w.card) warmIds.add(w.card.id);
    for (const cid of w.cardIds ?? []) warmIds.add(cid);
    recentUsed += u;
  }
  chosenWarm.push(...warmPickedReversed.reverse());

  // --- TIER 2: ACTIVE RELATIONSHIPS (with knownBy!), THREADS, DIY & CLEAN CORE FACTS ---
  const allRelChains = buildRelationshipChains(activeCards, activePeople, canonical);
  const allActiveThreads = buildActiveThreads(activeCards, activePeople, expansion.rareQueryTerms, canonical);
  const allDiyItems = buildDiyRecallItems(activeCards, customModules, activePeople, expansion.rareQueryTerms, canonical);

  // Clean legacy core facts for active people (auto-folds 249 chaotic legacy fields!)
  const factCardsByPerson = new Map();
  const casualDeferredDecisions = [];
  for (const c of activeCards) {
    if (c.category !== 'entityFactChanges' || c.customModuleId) continue;
    for (const subj of characterRecordSubjects(c)) {
      const canon = canonical(subj);
      const key = foldName(canon);
      if (!activePeople.has(key)) {
        if (casualPeople.has(key) && casualDeferredDecisions.length < 8) {
          casualDeferredDecisions.push({
            id: c.id,
            title: recordTitle(c),
            category: 'entityFactChanges',
            reason: '人物预算暂缓',
            status: 'budget',
            detail: 'casual_mention_cap',
          });
        }
        continue;
      }
      if (!factCardsByPerson.has(canon)) factCardsByPerson.set(canon, []);
      factCardsByPerson.get(canon).push(c);
    }
  }
  const allCharFacts = [];
  for (const [subject, fCards] of factCardsByPerson.entries()) {
    const cleaned = cleanLegacyCharacterFacts(fCards, { query: cleanedFocusQuery, limit: 5 });
    if (cleaned.length) allCharFacts.push({ subject, facts: cleaned, isPresent: presentPeople.has(foldName(subject)) });
  }
  allCharFacts.sort((a, b) => Number(b.isPresent) - Number(a.isPresent));

  const chosenRels = [];
  const chosenThreads = [];
  const chosenDiy = [];
  const chosenFacts = [];
  let activeUsed = 0;

  for (const rel of allRelChains.slice(0, 8)) {
    const u = estimateUnits(`${rel.pair.join(' ')} ${rel.chain} ${rel.latest}`) + 25;
    if (activeUsed + u > activeStateBudget * 0.48 && chosenRels.length >= 2) break;
    chosenRels.push(rel);
    activeUsed += u;
  }
  for (const diy of allDiyItems.slice(0, 10)) {
    const u = estimateUnits(`${diy.subject} ${diy.label} ${diy.value}`) + 20;
    if (activeUsed + u > activeStateBudget * 0.68 && chosenDiy.length >= 2) break;
    chosenDiy.push(diy);
    activeUsed += u;
  }
  for (const th of allActiveThreads.slice(0, 10)) {
    const u = estimateUnits(`${th.title} ${th.content}`) + 25;
    if (activeUsed + u > activeStateBudget * 0.88 && chosenThreads.length >= 2) break;
    chosenThreads.push(th);
    activeUsed += u;
  }
  for (const cf of allCharFacts.slice(0, 5)) {
    const u = estimateUnits(cf.facts.map(f => `${f.label}:${f.value}`).join('\n')) + 20;
    if (activeUsed + u > activeStateBudget) break;
    chosenFacts.push(cf);
    activeUsed += u;
  }

  // Collect standalone anti-spoiler epistemic redlines (explicitly_unaware / mistaken)
  // for active on-stage characters so legacy 1.x guard awareness never drops.
  const epistemicGuards = [];
  const seenGuardKeys = new Set();
  for (const c of activeCards) {
    if (c.category !== 'awarenessChanges') continue;
    const status = String(c.status ?? c.knowledgeStatus ?? '').toLowerCase();
    if (!['explicitly_unaware', 'mistaken'].includes(status)) continue;
    const who = canonical(String(c.person ?? c.subject ?? '').trim());
    if (!who || !activePeople.has(foldName(who))) continue;
    const fact = narrativeText(c.knowledge ?? c.fact ?? c.content ?? c.description).trim();
    if (!fact) continue;
    const dedupe = `${foldName(who)}|${status}|${foldName(fact)}`;
    if (seenGuardKeys.has(dedupe)) continue;
    seenGuardKeys.add(dedupe);
    const tag = status === 'mistaken' ? '误以为' : '明确不知情';
    epistemicGuards.push({
      id: c.id,
      card: c,
      text: `${who}（${tag}）：${fact.slice(0, 160)}`,
      floor: cardMaxFloor(c),
      importance: c.importanceLevel ?? 3,
    });
  }
  epistemicGuards.sort((a, b) => b.importance - a.importance || b.floor - a.floor);
  const chosenGuards = epistemicGuards.slice(0, 6);

  // --- TIER 3 & PRIORITY 0: COLD MULTI-SIGNAL WEIGHTED RECALL + FOCUS ARCHIVES ---
  const coldPool = [
    ...microEvents.filter(c => cardMaxFloor(c) < warmCutoff && !hotIds.has(c.id) && !warmIds.has(c.id)),
    ...nativeMacros.filter(c => cardMaxFloor(c) < warmCutoff && !warmIds.has(c.id)),
    // Also allow searching archived/completed threads if queried directly
    ...activeCards.filter(c => c.category === 'commitmentChanges' && isTerminalThreadState(c.state) && cardMaxFloor(c) < warmCutoff),
    // Also allow searching legacy standalone awareness records ONLY when explicitly topic-matched and not already covered by Hot/Warm events
    ...activeCards.filter(c =>
      c.category === 'awarenessChanges' &&
      c.standaloneRecall !== false &&
      (!c.eventRef || (!hotIds.has(c.eventRef) && !warmIds.has(c.eventRef))) &&
      !['explicitly_unaware', 'mistaken'].includes(String(c.status ?? c.knowledgeStatus ?? '').toLowerCase())
    ),
  ];

  const { focusHits, coldHits, trace: onlineTrace } = await scoreColdAndFocusCandidates({
    coldCards: coldPool,
    focusCards,
    expansion,
    lexicon,
    index,
    vectorAdapter,
    reranker,
    settings,
    historyIntent,
    casualPeople,
    signal,
  });

  const chosenFocus = [];
  let focusUsed = 0;
  for (const hit of focusHits) {
    const c = hit.card;
    const item = {
      id: c.id,
      card: c,
      title: c.title,
      time: cardTimeText(c),
      location: String(c.location ?? '').trim(),
      participants: c.participants ?? [],
      body: c.description ?? '',
      keyDialogues: c.focusDialogues ?? [],
      knownBy: extractKnownBy(c),
      infoGap: extractInfoGap(c),
      aftermath: c.aftermath ?? '',
    };
    const u = estimateUnits(`${item.title}\n${item.body}\n${item.keyDialogues.join('\n')}\n${item.aftermath}`) + 40;
    if (focusUsed + u > focusBudget && chosenFocus.length >= 1) break;
    chosenFocus.push(item);
    focusUsed += u;
  }

  const chosenCold = [];
  let coldUsed = 0;
  for (const hit of coldHits) {
    const c = hit.card;
    const rawBody = String(c.description ?? c.text ?? c.content ?? c.recallSummary ?? '').trim();
    const item = {
      id: c.id,
      card: c,
      title: recordTitle(c),
      time: cardTimeText(c),
      location: String(c.location ?? '').trim(),
      participants: c.participants ?? [],
      body: rawBody.length > 620 ? `${rawBody.slice(0, 620).trimEnd()}…` : rawBody,
      knownBy: extractKnownBy(c),
      infoGap: extractInfoGap(c),
      score: hit.score,
      reasons: hit.reasons,
    };
    const u = estimateUnits(`${item.title}\n${item.body}\n${item.infoGap}`) + 30;
    if (coldUsed + u > coldBudget && chosenCold.length >= 2) break;
    chosenCold.push(item);
    coldUsed += u;
  }

  // --- RENDER FINAL CLEAN YAML (ZERO FLOOR NUMBERS!) ---
  const yamlText = renderRecallYaml({
    sceneTime,
    ambiguities: expansion.dictHit.ambiguities ?? [],
    focusArchives: chosenFocus,
    hotMicros: chosenHot,
    warmMacros: chosenWarm,
    relationships: chosenRels,
    diyItems: chosenDiy,
    characterFacts: chosenFacts,
    epistemicGuards: chosenGuards,
    activeThreads: chosenThreads,
    coldItems: chosenCold,
  });

  const usedUnits = estimateUnits(yamlText);
  const packedCards = [
    ...chosenFocus.map(x => x.card),
    ...chosenHot.map(x => x.card),
    ...chosenWarm.map(x => x.card).filter(Boolean),
    ...chosenRels.map(x => x.latestCard).filter(Boolean),
    ...chosenDiy.map(x => x.record).filter(Boolean),
    ...chosenThreads.map(x => x.record).filter(Boolean),
    ...chosenCold.map(x => x.card).filter(Boolean),
  ];

  const decisions = [
    ...chosenFocus.map(x => ({ id: x.id, title: x.title, category: 'focusArchive', reason: x.card.pinned ? '重点精记(置顶)' : '重点精记命中', status: 'selected' })),
    ...chosenHot.map(x => ({ id: x.id, title: x.title, category: 'events', reason: '近期细节(热层)', status: 'selected' })),
    ...chosenWarm.map(x => ({ id: x.id, title: x.time || '阶段概况', category: 'summaryView', reason: '近期概况(温层)', status: 'selected' })),
    ...chosenRels.map(x => ({ id: x.latestCard?.id ?? x.pair.join('-'), title: `${x.pair.join(' ↔ ')} 关系演变`, category: 'relationshipChanges', reason: '在场人物关系演变', status: 'selected' })),
    ...chosenThreads.map(x => ({ id: x.id, title: x.title, category: 'commitmentChanges', reason: '进行中长期伏笔', status: 'selected' })),
    ...chosenCold.map(x => ({ id: x.id, title: x.title, category: x.card.category, reason: x.reasons.length ? x.reasons.join('、') : '远期多信号加权召回', scores: { final: Number(x.score.toFixed(2)) }, status: 'selected' })),
    ...casualDeferredDecisions,
  ];

  const elapsedMs = Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - startedAt);

  return {
    mode: 'memo2_yaml',
    query: cleanedFocusQuery,
    text: yamlText,
    timeFocusText: '',
    cards: packedCards,
    usedUnits,
    candidateCount: coldPool.length + focusCards.length + hotCandidates.length + warmCandidates.length,
    degraded: onlineTrace.vector?.status === 'fallback' || onlineTrace.rerank?.status === 'fallback',
    decisions,
    trace: {
      mode: 'memo2_yaml',
      decisions,
      packing: {
        decisions,
        memorySelected: packedCards.length,
        duplicates: 0,
      },
      dictionary: { matched: expansion.dictHit.terms ?? [] },
      vector: onlineTrace.vector,
      rerank: onlineTrace.rerank,
      anchorFloor: latestSummarizedFloor,
      windows: { hotCutoff, warmCutoff, latestSummarizedFloor },
      counts: {
        focus: chosenFocus.length,
        hot: chosenHot.length,
        warm: chosenWarm.length,
        relationships: chosenRels.length,
        diy: chosenDiy.length,
        threads: chosenThreads.length,
        facts: chosenFacts.length,
        cold: chosenCold.length,
      },
      conceptualExpansion: {
        owners: expansion.ownerAnchors,
        associatedTitles: expansion.associatedTitles,
        ownerConceptPairs: expansion.ownerConceptPairs.map(p => `${p.rawOwner}+${p.rawConcept}`),
      },
      budget: {
        totalBudgetUnits: focusBudget + recentBudget + activeStateBudget + coldBudget,
        usedUnits,
        focusUsed,
        recentUsed,
        activeUsed,
        coldUsed,
      },
      timings: {
        recallMs: elapsedMs,
        localMs: elapsedMs,
        vectorMs: 0,
        rerankMs: 0,
      },
    },
  };
}
