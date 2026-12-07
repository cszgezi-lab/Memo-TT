/**
 * Memo 2.0 single-shot fast summary prompts, empirical RPG non-story tag
 * stripping (preserving <story_scene> and <parallel_line>), compact state
 * snapshot feedback builder, and post-parallel reconciliation.
 *
 * Prompt wording intentionally uses calm, clear, objective specifications
 * without preachy boilerplate.
 */

import { activeModules } from './product-custom-modules.js';
import { renderSummaryStateSnapshot, parseInlineList } from './memo2-yaml.js';
import { DIY_UPDATE_MODE_LABELS, isTerminalThreadState, extractKnownBy } from './memo2-schema.js';
import { sourceFloors, narrativeText, recordTitle } from './product-narrative.js';
import { foldName } from './persona-identity.js';
import { factKey, factValue } from './product-person-profiles.js';
import { parseModuleField } from './product-custom-modules.js';
import { buildEventDirectory, selectDirectoryForSummarySnapshot } from './memo2-directory.js';

/**
 * Pure meta/HUD/planning/thinking/variable-patch tags stripped by default when
 * `autoStripRpgBlocks` is enabled. Story containers (<story_scene>, <content>,
 * <qj_story>, <parallel_line>) are preserved and unwrapped cleanly.
 */
export const DEFAULT_RPG_STRIP_TAGS = Object.freeze([
  'UpdateVariable',
  'JSONPatch',
  'status_bar',
  'mainline_status',
  'dw_rpg_recap',
  'pending_threads',
  'time_format',
  'kyoko_note',
  'kyoko1_note',
  'kyoko_director',
  'check_report',
  'action_choices',
  'wave_plan',
  'qj_think',
  'think',
  'thinking',
  'thought',
  'reasoning',
  'writing_prohibitions',
  'writing_cliches',
  'dice_system',
  'system_dice_pool',
  'cultivation_forecast',
  'combat_options',
  'breakthrough_check',
  'dw_battle_summary',
  'dw_battle_actor',
  'dw_battle_actor_unknown',
  'scene_lookahead',
  'original_node_synopsis',
  'wave_weather',
  'status',
  'ooc',
]);

const STRIP_TAG_RE = new RegExp(
  `<(${DEFAULT_RPG_STRIP_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>`,
  'giu',
);
const BILINGUAL_REPEAT_RE = /<(ja|en|jp|ko|wave_original)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/giu;
const UNWRAP_STORY_TAGS_RE = /<\/?(?:story_scene|content|qj_story|wave_translation)(?:\s[^>]*)?>/giu;
const PARALLEL_OPEN_RE = /<parallel_line(?:\s[^>]*)?>/giu;
const PARALLEL_CLOSE_RE = /<\/parallel_line\s*>/giu;

/**
 * Strip non-story RPG HUD, thinking, director notes, MVU variable patches, and
 * redundant bilingual duplicates while keeping main prose & <parallel_line>.
 */
export function stripNonStoryRpgBlocks(text, { stripBilingual = true, extraExcludedTags = [] } = {}) {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';
  let out = raw.replace(STRIP_TAG_RE, '\n');

  if (Array.isArray(extraExcludedTags) && extraExcludedTags.length) {
    const cleanTags = extraExcludedTags
      .map(t => String(t ?? '').trim())
      .filter(t => /^[a-zA-Z_][\w:-]{0,40}$/.test(t));
    if (cleanTags.length) {
      const extraRe = new RegExp(`<(${cleanTags.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>`, 'giu');
      out = out.replace(extraRe, '\n');
    }
  }

  // Strip unclosed trailing <think> / <UpdateVariable> / <status_bar> blocks if present
  out = out.replace(/<(?:think|thinking|qj_think|UpdateVariable|JSONPatch|status_bar|kyoko_note|kyoko1_note|wave_plan)(?:\s[^>]*)?>[\s\S]*$/iu, '');

  // Preserve <parallel_line> with a clear heading so the summary keeps off-stage subplots
  out = out.replace(PARALLEL_OPEN_RE, '\n【平行线剧情】\n').replace(PARALLEL_CLOSE_RE, '\n');
  out = out.replace(UNWRAP_STORY_TAGS_RE, '\n');

  if (stripBilingual) {
    const withoutBilingual = out.replace(BILINGUAL_REPEAT_RE, '\n');
    const cjkChars = (withoutBilingual.match(/[\u4e00-\u9fff]/g) ?? []).length;
    // Only strip bilingual tags when Chinese narrative body is genuinely present
    if (cjkChars >= 40) out = withoutBilingual;
  }

  out = out
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n')
    .trim();

  // Safety fallback: if stripping somehow emptied a non-empty short user message, keep original trimmed text
  return out || raw.trim();
}

export const MEMO2_SUMMARY_SYSTEM_PROMPT = `你是中文剧情记忆整理员。请根据提供的本批聊天正文与既有状态快照，一次性输出一份结构清晰的中文 YAML 记忆文档。

输出结构包含 6 个固定区块：
1. 大总结（1 段，约 500–900 字）：完整概括本批剧情的起承转合、关键事件、因果推进与阶段结果，保留连贯叙事质感。
   字段：时间、地点、参与人、概况。
2. 小总结（约每 5 楼或按自然场景切换分段，每条约 300–600 字）：详细记录连续事件的起因、过程、关键细节与结果。
   字段：标题、楼层（仅用于内部定位，如 401-405）、时间、地点、参与人、检索线索、经过、知情、信息差（选填）。
   检索线索写法：写 4–8 个该事件的专有名词、核心物品/技术/法术/组织/地点名及上位概念词（例如同时写“某家族秘术”与具体名称，或同时写“某公司核心协议”与具体代号），方便后续按归属或概念检索；不把高频常驻主角名作为唯一检索线索。
   知情写法：列出实际知晓该事件的人物名单（若属公开场合写 [公开]）；存在隐瞒、伪装或认知偏差时，在“信息差”中简要写明谁不知情或误以为什么。
3. 关系演变（仅记录跨阶段的明显转变，忽略日常寒暄或琐碎互动；本批无明显转变时留空 []）：
   字段：双方、楼层、时间、阶段、变化、知情。
   对照状态快照中的既有脉络记录新阶段，延续演变历史，不覆盖原有里程碑。
4. 长期伏笔（跨章节的重要约定、秘密、长期目标、未解悬念；对照状态快照判断已有伏笔是否推进、完结或取消；无变化时留空 []）：
   字段：标题（更新旧伏笔时沿用原清晰标题）、状态（新增 / 推进 / 完结 / 取消）、楼层、时间、相关人、内容、知情。
5. 新别称（本批首次明确出现的人物昵称、简称或化名，格式为 正式名: [别称]；无新别称时写 {}）。
6. DIY（仅在状态快照列出了启用的 DIY 固定字段且本批正文有明确变化时填写；无变化写 []）：
   字段：区块、对象、字段、更新方式、值、知情、楼层。

写作约定：
- 全文使用简体中文自然叙述，客观忠实于正文，区分事实与推测、计划与完成。
- 琐碎流水账数值（例如单日小额开销、临时血量、常规战斗骰点、单次小摊销量）留给外部状态系统，不写入记忆档案。
- 直接输出 YAML 内容，可外包 \`\`\`yaml 代码块，不附带额外寒暄。

示例格式（仅为字段结构示例，具体内容按当前故事实际正文填写）：
\`\`\`yaml
大总结:
  时间: 故事内的起止时间（无明确日期可写阶段描述）
  地点: [主要场景地点A, 主要场景地点B]
  参与人: [角色甲, 角色乙]
  概况: |
    （500–900字完整概括本批剧情的起承转合、关键事件与阶段结果）

小总结:
  - 标题: 角色甲向角色乙移交关键物证并达成约定
    楼层: 101-105
    时间: 当日深夜
    地点: 旧城档案室
    参与人: [角色甲, 角色乙]
    检索线索: [关键物证, 档案移交, 保密约定, 涉事组织名, 具体物品或协议专名]
    经过: |
      （300–600字完整经过：写清起因、由谁发起、谁接手、关键条件与结果）
    知情: [角色甲, 角色乙]
    信息差: 角色丙尚不知晓物证已转移。

关系演变:
  - 双方: [角色甲, 角色乙]
    楼层: 101-105
    时间: 当日深夜
    阶段: 秘密合作与初步互信
    变化: 角色乙冒风险交出核心物证，两人从彼此试探转入隐秘同盟。
    知情: [角色甲, 角色乙]

长期伏笔:
  - 标题: 涉事组织下周核查失窃档案
    状态: 新增
    楼层: 105
    时间: 当日深夜
    相关人: [角色甲, 角色乙]
    内容: 对方将于下周清点档案室，两人需在此之前补齐替代记录并隐藏交接痕迹。
    知情: [角色甲, 角色乙]

新别称:
  角色全名: [简称或昵称]

DIY: []
\`\`\``;

export const MEMO2_FOCUS_SYSTEM_PROMPT = `你是中文剧情重点精记整理员。用户指定了一段剧情区间并标记了其中的重点楼层（或特定主题），系统同时附带了该区间的既有常规总结脉络与记忆库召回的关联历史档案。请结合前情脉络，高保真提取本次重点剧情的完整记忆档案，输出中文 YAML。

输出区块为“重点精记”，包含以下固定字段：
- 标题：清晰概括该重点事件。
- 时间：事件发生的故事时间。
- 地点：事件发生地点。
- 参与人：[人名列表]
- 检索线索：[6–10 个专有名词、核心物品/功法/技术/地名与上位概念词，方便后续按概念或归属联想召回]
- 完整经过：以 ★ 重点楼层正文为核心，结合区间常规总结与历史记忆脉络，详尽、无损地还原事件起因、博弈过程、关键转折、行动细节、条件与落地结果，保留高密度细节。
- 关键原话：从 ★ 重点楼层原文中摘录 2–6 句能直接体现人物立场、承诺、秘密或情感转折的台词（标注说话人）。
- 知情：[知晓该事件的人物名单，公开事件写 [公开]]
- 信息差：明确记录谁不知情、被隐瞒了什么或产生了什么误解（无则留空）。
- 后续影响：该事件对人物关系、既有长期伏笔或后续主线格局造成的直接影响。

写作约定：
- 忠实于所提供的正文与关联记忆档案，区分事实与推测、提议与落地。
- 直接输出 YAML 内容，不附带额外寒暄。`;

/**
 * Format batch source messages for Memo 2.0 routine summary, clearly highlighting
 * any `★` starred floors so the model gives them fuller cause-effect & dialogue coverage
 * with zero extra API calls (and anti-bloat cap if >5 floors in one batch are starred).
 */
export function formatMemo2BatchSourceMessages(visibleSources = [], starredFloors = []) {
  const starByFloor = new Map();
  const starBySourceId = new Map();
  for (const s of Array.isArray(starredFloors) ? starredFloors : []) {
    if (!s) continue;
    if (Number.isInteger(s.floorIndex) && s.floorIndex >= 0) starByFloor.set(s.floorIndex, s);
    if (typeof s.sourceId === 'string' && s.sourceId.trim()) starBySourceId.set(s.sourceId.trim(), s);
  }

  const matchedStarFloors = [];
  const blocks = [];
  for (const m of visibleSources ?? []) {
    const who = m.speaker || m.name || (m.role === 'user' || m.isUser ? '玩家' : '剧情');
    const star = starByFloor.get(m.index) ?? (m.id ? starBySourceId.get(String(m.id)) : null);
    if (star && Number.isInteger(m.index)) matchedStarFloors.push(m.index);
    const starBadge = star ? '｜★重点标记楼层' : '';
    const noteLine = star?.note ? `（重点备注：${star.note}）\n` : '';
    blocks.push(`【第${m.index}楼${starBadge}｜${who}】\n${noteLine}${m.text ?? ''}`);
  }

  let starGuidance = '';
  if (matchedStarFloors.length > 0 && matchedStarFloors.length <= 5) {
    starGuidance = `本批重点标记楼层：第 ${matchedStarFloors.join('、')} 楼（玩家点亮了 ★ 标记。整理小总结时，请围绕上述重点楼层保留更完整的起因、关键原话要旨、行动条件与结果）。`;
  } else if (matchedStarFloors.length > 5) {
    starGuidance = `本批重点标记楼层较多（共 ${matchedStarFloors.length} 楼）：请保持正常分段节奏，优先详写其中发生实质剧情转折、承诺交接或秘密揭露的核心细节。`;
  }

  return {
    sourceText: blocks.join('\n\n---\n\n'),
    starGuidance,
    matchedStarFloors,
  };
}

/**
 * Build a compact Current State Snapshot YAML (~1,200-2,500 chars) fed to the
 * routine summary model so it can close threads, evolve relationships, and
 * accurately update DIY fields even at 2,000-3,000 floors.
 */
export function buildSummaryStateSnapshot(records = {}, sourceMessages = [], customModules = [], dictionary = null, { starredFloors = [] } = {}) {
  const sourceBlob = (sourceMessages ?? []).map(m => String(m?.text ?? '')).join('\n');
  const batchFloors = (sourceMessages ?? []).map(m => m?.index).filter(Number.isInteger);
  const minBatchFloor = batchFloors.length ? Math.min(...batchFloors) : Infinity;
  const mentionedPeople = new Set();
  for (const entry of dictionary?.entries ?? []) {
    if (entry.disabled || entry.kind !== '人物') continue;
    const names = [entry.name, ...(entry.aliases ?? [])].filter(n => n && n.length >= 2);
    if (names.some(n => sourceBlob.includes(n))) mentionedPeople.add(foldName(entry.name));
  }
  // If dictionary wasn't passed, also infer mentioned character names from existing records
  if (!mentionedPeople.size) {
    const knownActors = new Set([
      ...(records.events ?? []).flatMap(e => e?.participants ?? []),
      ...(records.relationshipChanges ?? []).flatMap(r => [r?.from ?? r?.subject, r?.to ?? r?.object]),
    ].filter(n => typeof n === 'string' && n.trim().length >= 2));
    for (const actor of knownActors) {
      if (sourceBlob.includes(actor.trim())) mentionedPeople.add(foldName(actor.trim()));
    }
  }

  // 1. Last 2 macro summaries (or latest 2 events fallback) as brief continuity anchors
  const summaryViews = Array.isArray(records.summaryView) ? records.summaryView : [];
  const macros = summaryViews
    .filter(r => r && r.summaryTier === 'macro')
    .sort((a, b) => Math.max(-1, ...sourceFloors(b)) - Math.max(-1, ...sourceFloors(a)))
    .slice(0, 2)
    .reverse()
    .map(m => ({
      time: narrativeText(m.temporal?.occurredAt ?? m.temporal) || '',
      summary: String(m.text ?? m.description ?? '').slice(0, 220),
    }));

  // 2. Active (non-terminal) long threads only — completed/canceled exit snapshot!
  const commitments = Array.isArray(records.commitmentChanges) ? records.commitmentChanges : [];
  const threadLatest = new Map();
  for (const c of commitments) {
    if (!c || ['retracted', 'superseded'].includes(c.lifecycleState)) continue;
    const key = foldName(c.threadTitle || c.title || String(c.content ?? '').slice(0, 24));
    if (!key) continue;
    const floor = Math.max(-1, ...sourceFloors(c));
    const prev = threadLatest.get(key);
    if (!prev || floor >= prev.floor) threadLatest.set(key, { record: c, floor });
  }
  const activeThreads = [...threadLatest.values()]
    .filter(({ record }) => !isTerminalThreadState(record.state))
    .sort((a, b) => {
      const aHit = (a.record.participants ?? []).some(p => mentionedPeople.has(foldName(p))) ? 1 : 0;
      const bHit = (b.record.participants ?? []).some(p => mentionedPeople.has(foldName(p))) ? 1 : 0;
      return bHit - aHit || b.floor - a.floor;
    })
    .slice(0, 20)
    .map(({ record }) => ({
      title: record.threadTitle || record.title || recordTitle(record),
      status: record.state === 'in_progress' ? '推进中' : '进行中',
      participants: record.participants ?? [],
      content: String(record.content ?? record.description ?? '').slice(0, 140),
    }));

  // 3. Involved characters' compact relationship evolution chains (anti-bloat at 3,000 floors)
  const rels = Array.isArray(records.relationshipChanges) ? records.relationshipChanges : [];
  const relGroups = new Map();
  for (const r of rels) {
    if (!r || ['retracted', 'superseded'].includes(r.lifecycleState)) continue;
    const a = String(r.from ?? r.subject ?? '').trim();
    const b = String(r.to ?? r.object ?? '').trim();
    if (!a || !b) continue;
    const pairKey = [foldName(a), foldName(b)].sort().join('|');
    if (!relGroups.has(pairKey)) relGroups.set(pairKey, { pair: [a, b], rows: [] });
    relGroups.get(pairKey).rows.push({
      floor: Math.max(-1, ...sourceFloors(r)),
      stage: String(r.stage ?? '').trim(),
      desc: String(r.description ?? '').trim(),
    });
  }
  const relationships = [...relGroups.values()]
    .filter(g => !mentionedPeople.size || g.pair.some(p => mentionedPeople.has(foldName(p))))
    .map(g => {
      const ordered = g.rows.sort((x, y) => x.floor - y.floor);
      const compact = ordered.length > 4
        ? [ordered[0], ...ordered.slice(-3)]
        : ordered;
      const chain = compact
        .map(row => row.stage || row.desc.slice(0, 40))
        .filter(Boolean)
        .join(' → ');
      return { pair: g.pair, chain, lastFloor: ordered.at(-1)?.floor ?? -1 };
    })
    .sort((a, b) => b.lastFloor - a.lastFloor)
    .slice(0, 12)
    .map(({ pair, chain }) => ({ pair, chain }));

  // 4. Active summary-mode DIY definitions & their latest/evolved states
  const summaryMods = activeModules(customModules ?? []).filter(m => m.mode === 'summary');
  const diyDefinitions = summaryMods.map(m => ({
    moduleName: m.name,
    scope: m.scope ?? 'character',
    subject: m.subject ?? '',
    description: m.description ?? '',
    updateModeLabel: DIY_UPDATE_MODE_LABELS[m.updateMode ?? 'overwrite'] ?? '覆盖式',
    fields: m.fields ?? [],
  }));

  const diyStates = [];
  if (summaryMods.length) {
    const facts = Array.isArray(records.entityFactChanges) ? records.entityFactChanges : [];
    const grouped = new Map();
    for (const f of facts) {
      const parsed = parseModuleField(f?.field ?? f?.key ?? '');
      if (!parsed) continue;
      const mod = summaryMods.find(m => m.id === parsed.moduleId);
      const fieldDef = mod?.fields?.find(x => x.id === parsed.fieldId);
      if (!mod || !fieldDef) continue;
      const subject = String(f.entity ?? mod.subject ?? '全局').trim();
      const key = `${mod.id}|${fieldDef.id}|${foldName(subject)}`;
      if (!grouped.has(key)) grouped.set(key, { mod, fieldDef, subject, rows: [] });
      grouped.get(key).rows.push({ floor: Math.max(-1, ...sourceFloors(f)), val: narrativeText(factValue(f)) });
    }
    for (const g of grouped.values()) {
      const ordered = g.rows.sort((a, b) => a.floor - b.floor);
      const mode = g.fieldDef.updateMode ?? g.mod.updateMode ?? 'overwrite';
      const val = mode === 'evolve'
        ? ordered.slice(-4).map(r => r.val).join(' → ')
        : mode === 'append'
          ? ordered.slice(-3).map(r => r.val).join('；')
          : ordered.at(-1)?.val ?? '';
      if (!val) continue;
      diyStates.push({
        module: g.mod.name,
        subject: g.subject,
        field: g.fieldDef.label,
        updateModeLabel: DIY_UPDATE_MODE_LABELS[mode] ?? '覆盖式',
        value: val.slice(0, 180),
      });
    }
  }

  // 5. Compact historical event quick-reference (≤ 12 relevant prior events with internal floor tags)
  const dirCards = [
    ...(Array.isArray(records.events) ? records.events.map(e => ({ ...e, category: 'events' })) : []),
    ...(Array.isArray(records.summaryView) ? records.summaryView.map(s => ({ ...s, category: 'summaryView' })) : []),
  ];
  const directoryRows = dirCards.length ? buildEventDirectory(dirCards, { starredFloors }) : [];
  const historicalDirectory = selectDirectoryForSummarySnapshot(directoryRows, mentionedPeople, {
    maxFloorExclusive: minBatchFloor,
    limit: 12,
  });

  return renderSummaryStateSnapshot({
    recentMacros: macros,
    historicalDirectory,
    activeThreads,
    relationships,
    diyStates: diyStates.slice(0, 24),
    diyDefinitions,
  });
}

/**
 * Post-wave zero-LLM reconciliation for concurrent/parallel batches:
 * merges duplicate long threads keeping newest lifecycle status, sorts
 * relationship milestones chronologically, and aggregates newly discovered aliases.
 */
export function reconcileParallelMemo2Records(records = {}) {
  const aliases = {};
  for (const sv of records.summaryView ?? []) {
    if (sv?.newAliases && typeof sv.newAliases === 'object') {
      for (const [canon, list] of Object.entries(sv.newAliases)) {
        const cleanList = parseInlineList(list);
        if (!canon.trim() || !cleanList.length) continue;
        aliases[canon.trim()] = [...new Set([...(aliases[canon.trim()] ?? []), ...cleanList])];
      }
    }
  }

  const threadsByTitle = new Map();
  for (const c of records.commitmentChanges ?? []) {
    if (!c || ['retracted', 'superseded'].includes(c.lifecycleState)) continue;
    const key = foldName(c.threadTitle || c.title || String(c.content ?? '').slice(0, 24));
    if (!key) continue;
    const floor = Math.max(-1, ...sourceFloors(c));
    const prev = threadsByTitle.get(key);
    if (!prev || floor >= prev.floor) {
      threadsByTitle.set(key, {
        record: c,
        floor,
        historyIds: prev ? [...prev.historyIds, prev.record.id] : [],
        knownBy: [...new Set([...(prev?.knownBy ?? []), ...extractKnownBy(c)])],
      });
    } else {
      prev.historyIds.push(c.id);
    }
  }

  const activeThreads = [];
  const archivedThreads = [];
  for (const entry of threadsByTitle.values()) {
    const item = {
      ...entry.record,
      knownBy: entry.knownBy,
      historyCount: entry.historyIds.length,
    };
    if (isTerminalThreadState(item.state)) archivedThreads.push(item);
    else activeThreads.push(item);
  }

  return {
    aliases,
    activeThreads: activeThreads.sort((a, b) => Math.max(-1, ...sourceFloors(b)) - Math.max(-1, ...sourceFloors(a))),
    archivedThreads: archivedThreads.sort((a, b) => Math.max(-1, ...sourceFloors(b)) - Math.max(-1, ...sourceFloors(a))),
  };
}
