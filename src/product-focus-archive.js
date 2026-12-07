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
  const now = Date.now();
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : makeId('focus'),
    title: title.slice(0, 160),
    topic: String(input.topic ?? '').trim().slice(0, 240),
    startIndex,
    endIndex,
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
  topic = '',
  startIndex = null,
  endIndex = null,
  model = '',
  maxTokens = 0,
  stripRpg = true,
  extraExcludedTags = [],
} = {}) {
  const cleanedLines = (messages ?? []).map(m => {
    const raw = String(m?.text ?? m?.mes ?? '');
    const body = stripRpg ? stripNonStoryRpgBlocks(raw, { extraExcludedTags }) : raw.trim();
    const who = m?.speaker || (m?.role === 'user' ? '玩家' : '剧情');
    return `【${who}｜第${m?.index ?? '?'}楼】\n${body}`;
  });
  const userContent = [
    topic ? `本次重点精记主题：${topic}` : '本次重点精记主题：请完整精记所选区间的核心重要剧情、关键对话与伏笔。',
    Number.isInteger(startIndex) && Number.isInteger(endIndex) ? `所选范围：第 ${startIndex} 至 ${endIndex} 楼` : '',
    '正文如下：',
    cleanedLines.join('\n\n---\n\n'),
  ].filter(Boolean).join('\n\n');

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

export function parseFocusSummaryResponse(rawText, { startIndex = null, endIndex = null, topic = '', pinned = false, model = '' } = {}) {
  const parsed = parseMemo2Yaml(rawText);
  const src = parsed.focusArchive ?? parsed.microSummaries?.[0] ?? parsed.macroSummary;
  if (!src) throw new Error('重点精记返回中未包含可解析的“重点精记”内容');
  return normalizeFocusArchive({
    title: src.title || topic || '重点精记',
    topic,
    startIndex,
    endIndex,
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
