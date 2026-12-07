/**
 * Independent `重点精记` (Focused Deep Archive) module.
 * Uses a dedicated strong API profile (`focusSummary`) to capture high-fidelity
 * lossless event archives with highest recall priority and pinning.
 */

import { makeId, clone } from './utils.js';
import { parseMemo2Yaml, parseInlineList } from './memo2-yaml.js';
import { MEMO2_FOCUS_SYSTEM_PROMPT, stripNonStoryRpgBlocks } from './memo2-summary.js';

export const FOCUS_ARCHIVE_STORE_KEY = 'focus-archives-v1';

export function normalizeFocusArchive(input = {}) {
  const title = String(input.title ?? '').trim() || '未命名重点精记';
  const body = String(input.body ?? input.description ?? '').trim();
  const startIndex = Number.isInteger(input.startIndex) ? input.startIndex : null;
  const endIndex = Number.isInteger(input.endIndex) ? input.endIndex : startIndex;
  const participants = parseInlineList(input.participants);
  const searchCues = parseInlineList(input.searchCues ?? input.tags);
  const knownBy = parseInlineList(input.knownBy);
  const keyDialogues = (Array.isArray(input.keyDialogues) ? input.keyDialogues : [])
    .map(q => typeof q === 'string' ? q.trim() : `${q?.speaker ? `${q.speaker}：` : ''}${q?.text ?? ''}`.trim())
    .filter(Boolean);
  const starredFloors = Array.isArray(input.starredFloors)
    ? [...new Set(input.starredFloors.map(Number).filter(n => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b)
    : [];
  const now = Date.now();
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : makeId('focus'),
    title: title.slice(0, 160),
    topic: String(input.topic ?? '').trim().slice(0, 240),
    startIndex,
    endIndex,
    starredFloors,
    time: String(input.time ?? '').trim().slice(0, 120),
    location: String(input.location ?? '').trim().slice(0, 160),
    participants,
    searchCues,
    body,
    keyDialogues,
    knownBy: knownBy.length ? knownBy : [...participants],
    infoGap: String(input.infoGap ?? '').trim(),
    aftermath: String(input.aftermath ?? '').trim(),
    pinned: Boolean(input.pinned),
    model: String(input.model ?? '').trim(),
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now,
    updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : now,
  };
}

/**
 * Project saved `重点精记` records into standard memory cards so they join
 * recall, search, and UI seamlessly with top priority.
 */
export function projectFocusArchiveCards(archives = []) {
  return (Array.isArray(archives) ? archives : []).map(raw => {
    const item = normalizeFocusArchive(raw);
    const floors = [];
    if (Number.isInteger(item.startIndex) && Number.isInteger(item.endIndex) && item.endIndex >= item.startIndex) {
      const span = Math.min(item.endIndex, item.startIndex + 200);
      for (let f = item.startIndex; f <= span; f++) floors.push(f);
    }
    const dialogueText = item.keyDialogues.length ? `\n关键原话：\n${item.keyDialogues.map(q => `- ${q}`).join('\n')}` : '';
    const aftermathText = item.aftermath ? `\n后续影响：${item.aftermath}` : '';
    const fullDesc = `${item.body}${dialogueText}${aftermathText}`.trim();
    const searchText = [
      item.title,
      item.topic,
      item.time,
      item.location,
      item.participants.join(' '),
      item.searchCues.join(' '),
      fullDesc,
      item.infoGap,
    ].filter(Boolean).join('\n');
    return {
      id: item.id,
      category: 'events',
      memo2Version: 2,
      isFocusArchive: true,
      priorityTier: 'focus',
      pinned: item.pinned,
      title: item.title,
      topic: item.topic,
      description: item.body,
      recallSummary: item.body,
      text: searchText,
      searchText,
      localSearchText: searchText,
      participants: clone(item.participants),
      location: item.location || undefined,
      temporal: item.time ? { occurredAt: item.time } : undefined,
      tags: clone(item.searchCues),
      searchCues: clone(item.searchCues),
      knownBy: clone(item.knownBy),
      infoGap: item.infoGap,
      aftermath: item.aftermath,
      focusDialogues: clone(item.keyDialogues),
      sourceFloors: floors,
      floorRange: floors.length ? [floors[0], floors.at(-1)] : null,
      importance: 10,
      importanceLevel: 5,
      model: item.model,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  });
}

export function buildFocusSummaryRequest({
  messages = [],
  starredFloorItems = [],
  rangeRoutineSummaries = [],
  recalledMemoryYaml = '',
  topic = '',
  startIndex = null,
  endIndex = null,
  model = '',
  maxTokens = 0,
  stripRpg = true,
  extraExcludedTags = [],
} = {}) {
  const hasStarItems = Array.isArray(starredFloorItems) && starredFloorItems.length > 0;
  const primaryBlocks = hasStarItems
    ? starredFloorItems.map(item => {
      const raw = String(item?.text ?? '');
      const body = item?.alreadyCleaned ? raw.trim() : (stripRpg ? stripNonStoryRpgBlocks(raw, { extraExcludedTags }) : raw.trim());
      const who = item?.speaker || (item?.role === 'user' ? '玩家' : '剧情');
      const note = item?.note ? `\n（★玩家重点备注：${item.note}）` : '';
      const bridge = item?.contextBefore ? `【前1楼语境衔接】${item.contextBefore}\n` : '';
      return `${bridge}【★重点楼层｜第${item.floorIndex}楼｜${who}】${note}\n${body}`;
    })
    : (messages ?? []).map(m => {
      const raw = String(m?.text ?? m?.mes ?? '');
      const body = stripRpg ? stripNonStoryRpgBlocks(raw, { extraExcludedTags }) : raw.trim();
      const who = m?.speaker || (m?.role === 'user' ? '玩家' : '剧情');
      return `【${who}｜第${m?.index ?? '?'}楼】\n${body}`;
    });

  const routineBlocks = (Array.isArray(rangeRoutineSummaries) ? rangeRoutineSummaries : [])
    .map(row => {
      const tag = row.kind === 'macro' ? '批次大总结' : row.kind === 'anchor' ? '前序批次锚点' : '常规小总结';
      const head = [tag, row.floorLabel, row.time, row.location].filter(Boolean).join('｜');
      const actors = Array.isArray(row.participants) && row.participants.length ? `\n参与人：${row.participants.join('、')}` : '';
      const titleLine = row.title && !String(row.summary ?? '').startsWith(row.title) ? `\n标题：${row.title}` : '';
      return `[${head}]${actors}${titleLine}\n${String(row.summary ?? '').trim()}`;
    })
    .filter(Boolean);

  const starFloorsLabel = hasStarItems
    ? `本次包含 ★ 重点标记楼层：第 ${starredFloorItems.map(x => x.floorIndex).join('、')} 楼`
    : '';

  const sections = [
    topic
      ? `本次重点精记主题：${topic}`
      : '本次重点精记主题：请围绕所选区间的 ★ 重点楼层（及上下文脉络），完整精记核心转折剧情、关键原话、知情范围与伏笔影响。',
    Number.isInteger(startIndex) && Number.isInteger(endIndex) ? `所选范围：第 ${startIndex} 至 ${endIndex} 楼` : '',
    starFloorsLabel,
  ].filter(Boolean);

  if (typeof recalledMemoryYaml === 'string' && recalledMemoryYaml.trim()) {
    sections.push(`## 一、Memo 记忆库关联历史档案（内部召回的前情事件、人物关系演变与长期伏笔，供连贯对照）\n${recalledMemoryYaml.trim()}`);
  }
  if (routineBlocks.length) {
    sections.push(`## 二、本区间既有常规总结脉络（补齐 ★ 重点楼层之间的过渡背景）\n${routineBlocks.join('\n\n')}`);
  }
  sections.push(`## 三、本次需要高保真精记的${hasStarItems ? ' ★ 重点楼层' : ''}正文\n${primaryBlocks.join('\n\n---\n\n')}`);

  const userContent = sections.join('\n\n');

  return {
    ...(model ? { model } : {}),
    ...(Number.isInteger(maxTokens) && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
    stream: false,
    messages: [
      { role: 'system', content: MEMO2_FOCUS_SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  };
}

export function parseFocusSummaryResponse(rawText, { startIndex = null, endIndex = null, starredFloors = [], topic = '', pinned = false, model = '' } = {}) {
  const parsed = parseMemo2Yaml(rawText);
  const src = parsed.focusArchive ?? parsed.microSummaries?.[0] ?? parsed.macroSummary;
  if (!src) throw new Error('重点精记返回中未包含可解析的“重点精记”内容');
  return normalizeFocusArchive({
    title: src.title || topic || '重点精记',
    topic,
    startIndex,
    endIndex,
    starredFloors,
    time: src.time || '',
    location: Array.isArray(src.location) ? src.location.join('、') : (src.location || ''),
    participants: src.participants ?? [],
    searchCues: src.searchCues ?? [],
    body: src.body || src.summary || '',
    keyDialogues: src.keyDialogues ?? [],
    knownBy: src.knownBy ?? src.participants ?? [],
    infoGap: src.infoGap || '',
    aftermath: src.aftermath || '',
    pinned,
    model,
  });
}
