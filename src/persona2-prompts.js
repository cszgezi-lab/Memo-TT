/**
 * Memo Persona 2.0 — 1-on-1 Sub-Agent Prompt System & Per-Character Scene Clip Extractor.
 *
 * Strictly genre-agnostic, zero preachy prohibitions, aligned with `worldbook-character-craft`:
 * - Track 1 (`bootstrap`): Compiles chat-born original characters or unstructured prose/multi-entry
 *   cards into standardized 3-module (T1/T2) or 2-module (T3) YAML + isolated `target_attitudes`.
 * - Track 2 (`evolution`): Sculpting a single character's genuine shifts in personality, way of
 *   handling affairs, speaking manner, `演绎出口`, and per-person `target_attitudes` via minimal
 *   non-destructive YAML subtree patch (or `status: unchanged`).
 */

import { foldName } from './persona-identity.js';
import { extractCleanNarrativeText } from './memo2-summary.js';
import { tierExampleCap } from './persona2-yaml.js';

// Cleaned narrative text per (message object, extraction config). One watermark
// pass checks many characters against the same floors; cleaning each floor once
// instead of once per character keeps background scans linear.
const CLEAN_CACHE = new WeakMap();
const PARALLEL_RE = /<parallel_line\b|【平行线[｜|]/u;

export const DYNAMIC_PERSONA_PROMPT = `你是中文角色塑造与声口演绎分析师，每次只聚焦解构 1 位角色，输出标准中文 YAML。

写作准绳（现代有温度白描）：
1. 人剧分离：剧情与对话只用来提炼这个人的性格骨相、处事方式、说话神态与心理反差，跳过单次零碎桥段、具体金额、背包物品、临时伤势、楼层号或章节号（具体发生过什么事由独立记忆系统负责）。
2. 表现指导（expression_guide）写活人语感：写出她/他平常怎么接话、情绪松紧时的语气停顿与神态小动作、内心戏疏密与真实口吻；避开通用百科说明文腔、机械口癖配方或字数统计指标。
3. 示范切片（positive_examples）：采用“场景距离标签：自然动作与“逐字口语示范对白”（括号内真实念头）”形式，贴合人物口语节奏，去剧透且不用玩家或模板占位符。
4. 语体干净：行文平实有温度，避开对称辩证排比（如“不是……而是……”“没有……也没有……”“既……又……”）、强硬说教词、破折号以及半文言词。
5. 全局与单对象严格分舱防串戏：
   - 全局 character_profile 与 expression_guide 只写该角色面对世人与一般熟人的普遍底色、整体处事或说话方式演变；
   - 仅针对某一个具体交互对象的软化、亲近、忌惮、称呼改变与“人前分寸 vs 独处落差”，统一归入独立区块 target_attitudes（按对象正式姓名分项），避免对单人的态度污染全局性格。`;

/**
 * Extract contiguous, speaker-context-preserved Scene Clips (`f-1` preceding turn + matched floor `f`)
 * for ONE target character, 100% filtered via user Tag Management (`extractCleanNarrativeText`).
 */
export function extractCharacterSceneClips(messages = [], {
  characterName = '',
  aliases = [],
  starredFloors = [],
  narrativeExtraction = '',
  autoStripRpgBlocks = true,
  excludedTags = [],
  maxChars = 16000,
} = {}) {
  const needles = [...new Set([characterName, ...(aliases ?? [])].map(s => String(s ?? '').trim()).filter(s => s.length >= 2))];
  const foldedNeedles = needles.map(foldName).filter(Boolean);
  if (!foldedNeedles.length || !Array.isArray(messages) || !messages.length) {
    return { clips: [], matchedFloors: [], totalChars: 0 };
  }

  const starSet = new Set(
    (starredFloors ?? []).map(s => (typeof s === 'number' ? s : s?.floorIndex)).filter(Number.isInteger)
  );
  const byIndex = new Map();
  const ordered = [...messages].filter(m => m && Number.isInteger(m.index)).sort((a, b) => a.index - b.index);
  for (const m of ordered) byIndex.set(m.index, m);

  const stripUnrelatedParallel = raw => {
    const s = String(raw ?? '');
    if (!s) return s;
    const keepIfTarget = block => {
      const fb = foldName(block);
      return foldedNeedles.some(n => fb.includes(n)) ? block : ' ';
    };
    return s
      .replace(/<parallel_line\b[^>]*>[\s\S]*?<\/parallel_line\s*>/giu, m => keepIfTarget(m))
      .replace(/(?:^|\n)\s*【平行线[｜|][\s\S]*$/u, m => keepIfTarget(m));
  };

  const configKey = JSON.stringify([narrativeExtraction, autoStripRpgBlocks, excludedTags]);
  const needleKey = foldedNeedles.join('|');
  const cleanOf = msg => {
    const rawBody = String(msg?.text ?? msg?.mes ?? msg?.content ?? '');
    // Only floors carrying an off-site parallel line depend on the target character.
    const key = PARALLEL_RE.test(rawBody) ? `${configKey}#${needleKey}` : configKey;
    let perMsg = msg && typeof msg === 'object' ? CLEAN_CACHE.get(msg) : null;
    if (perMsg?.has(key)) return perMsg.get(key);
    const body = key === configKey ? rawBody : stripUnrelatedParallel(rawBody);
    const cleaned = extractCleanNarrativeText({ ...msg, text: body, mes: body }, {
      narrativeExtraction,
      autoStripRpgBlocks,
      excludedTags,
    });
    if (msg && typeof msg === 'object') {
      if (!perMsg) { perMsg = new Map(); CLEAN_CACHE.set(msg, perMsg); }
      perMsg.set(key, cleaned);
    }
    return cleaned;
  };

  const matched = [];
  for (const m of ordered) {
    // Cleaning only removes text, so a floor whose raw body never names the
    // character (and was not spoken by them) cannot match after cleaning.
    const speakerFold = foldName(m.speaker ?? '');
    const speakerHit = foldedNeedles.includes(speakerFold);
    if (!speakerHit) {
      const rawFold = foldName(String(m.text ?? m.mes ?? m.content ?? ''));
      if (!foldedNeedles.some(n => rawFold.includes(n))) continue;
    }
    const cleanText = cleanOf(m);
    if (!cleanText) continue;
    const foldedText = foldName(cleanText);
    const hit = speakerHit || foldedNeedles.some(n => foldedText.includes(n));
    if (!hit) continue;
    const hitCount = foldedNeedles.reduce((sum, n) => {
      let c = 0, pos = foldedText.indexOf(n);
      while (pos >= 0) { c++; pos = foldedText.indexOf(n, pos + n.length); }
      return sum + c;
    }, 0);
    matched.push({
      index: m.index,
      role: m.role,
      speaker: m.speaker || (m.role === 'user' ? '主控角色' : '剧情'),
      text: cleanText,
      starred: starSet.has(m.index),
      density: hitCount + (starSet.has(m.index) ? 6 : 0),
    });
  }

  if (!matched.length) return { clips: [], matchedFloors: [], totalChars: 0 };

  // Group matched floors separated by <= 1 floor into coherent Scene Clips
  const groups = [];
  for (const item of matched) {
    const prev = groups.at(-1);
    if (prev && item.index <= prev.endIndex + 2) {
      prev.items.push(item);
      prev.endIndex = item.index;
      prev.density += item.density;
      prev.starred = prev.starred || item.starred;
    } else {
      groups.push({ startIndex: item.index, endIndex: item.index, items: [item], density: item.density, starred: item.starred });
    }
  }

  // Prioritize starred clips, newest clips, and highest-density clips within maxChars
  const scored = groups.map((g, pos) => ({
    ...g,
    pos,
    priority: (g.starred ? 100 : 0) + g.density * 3 + (pos >= groups.length - 2 ? 25 : 0),
  }));
  const selected = [];
  let usedChars = 0;
  for (const g of [...scored].sort((a, b) => b.priority - a.priority || b.endIndex - a.endIndex)) {
    const lines = [];
    // Attach f - 1 preceding turn anchor (capped at 320 chars) so LLM sees who the character replied to
    const anchorMsg = byIndex.get(g.startIndex - 1);
    if (anchorMsg && !g.items.some(it => it.index === anchorMsg.index)) {
      const aText = cleanOf(anchorMsg);
      if (aText) {
        const snippet = aText.length > 320 ? `…${aText.slice(-320)}` : aText;
        const aWho = anchorMsg.speaker || (anchorMsg.role === 'user' ? '前文发言' : '前文场景');
        lines.push(`[衔接前文｜${aWho}] ${snippet}`);
      }
    }
    for (const it of g.items) {
      const cap = it.starred ? 2400 : 1500;
      const body = it.text.length > cap ? `${it.text.slice(0, Math.floor(cap * 0.65))}\n……\n${it.text.slice(-Math.floor(cap * 0.3))}` : it.text;
      lines.push(`[${it.starred ? '★高光片段｜' : ''}${it.speaker}] ${body}`);
    }
    const block = lines.join('\n');
    if (usedChars + block.length > maxChars && selected.length > 0) continue;
    usedChars += block.length;
    selected.push({ ...g, text: block });
  }

  selected.sort((a, b) => a.startIndex - b.startIndex);
  return {
    clips: selected.map((c, idx) => `### 场景片段 ${idx + 1}\n${c.text}`),
    matchedFloors: matched.map(m => m.index),
    totalChars: usedChars,
  };
}

function tierGuidanceText(tier = 'T2') {
  const exCap = tierExampleCap(tier);
  if (tier === 'T1') {
    return `角色档位：T1（主角/核心主力）。完整输出三大模块（character_profile + expression_guide + canon_analysis 含 2~4 组深层心理因果与末尾“演绎出口”）以及按交互对象独立的 target_attitudes；positive_examples 编写 4~${exCap} 条覆盖不同社交距离的鲜活示范切片。`;
  }
  if (tier === 'T2') {
    return `角色档位：T2（主要角色）。输出三大模块（character_profile + expression_guide + 精炼 canon_analysis 含 2 组核心心理反差因果与 1~2 句“演绎出口”）以及 target_attitudes；positive_examples 编写 3~${exCap} 条鲜活示范切片。`;
  }
  return `角色档位：T3（配角）。保持轻巧干净的双模块（character_profile + expression_guide）以及按需填写的 target_attitudes，省略 canon_analysis 不硬凑假弧光；positive_examples 编写 2~${exCap} 条简短传神切片，boundaries 写 1~2 条即可。`;
}

/**
 * Track 1: Bootstrap / Deep-Sculpt Full YAML Card (for chat-born original characters or non-YAML prose cards).
 */
export function buildPersonaBootstrapRequest({
  name,
  tier = 'T2',
  rawCanonText = '',
  sceneClips = [],
  memoryContext = '',
  customPrompt = '',
  model = '',
  maxTokens = 0,
}) {
  const basePrompt = String(customPrompt ?? '').trim() || DYNAMIC_PERSONA_PROMPT;
  const system = [
    basePrompt,
    tierGuidanceText(tier),
    `输出格式：只输出一段合法 YAML 代码块（用 \`\`\`yaml 包裹），顶层键限定在 character_profile、expression_guide${tier === 'T3' ? '' : '、canon_analysis'}、target_attitudes。不要附加解释前言或模块用途说明。`,
  ].join('\n\n');

  const userParts = [
    `目标塑造角色：${name}`,
    rawCanonText
      ? `## 原设定只读参考素材（请提炼升维为标准 YAML，保留其核心质感与基本事实）\n${rawCanonText}`
      : '## 原设定参考\n（原世界书无此角色设定，属于剧情中自然出场的原创角色，请直接依据下方互动原文塑造成型）',
    ...(memoryContext ? [`## 辅助关系与事实线索（仅作背景参照，勿将具体事件流水写入人设）\n${memoryContext}`] : []),
    sceneClips.length
      ? `## 该角色专属出场互动原文切片\n${sceneClips.join('\n\n')}`
      : '## 出场原文\n（暂无额外对话切片，仅依据原设定素材完成标准化建基）',
    `请输出角色「${name}」的标准 YAML 人物与声口档案。`,
  ];

  return {
    ...(model ? { model } : {}),
    ...(Number.isSafeInteger(maxTokens) && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userParts.join('\n\n') },
    ],
  };
}

/**
 * Track 2: 1-on-1 Sub-Agent Zoned Evolution Patch (updates ONLY changed sub-keys or returns `status: unchanged`).
 */
export function buildPersonaEvolutionRequest({
  name,
  tier = 'T2',
  currentYamlText = '',
  sceneClips = [],
  memoryContext = '',
  lockBackground = true,
  lockGlobal = false,
  customPrompt = '',
  model = '',
  maxTokens = 0,
}) {
  const basePrompt = String(customPrompt ?? '').trim() || DYNAMIC_PERSONA_PROMPT;
  const lockRule = lockGlobal
    ? '当前角色已开启【锁定全局底色】：本次只分析并输出 target_attitudes（面对本批交互对象的称呼、态度与人前人后分寸变化），省略 character_profile、expression_guide 与 canon_analysis。'
    : lockBackground
      ? '增量演进规则：未发生实质变化的字段直接省略，切勿把整份原档案重抄一遍；character_profile.background 保持入局前底色不动。只有当本批剧情确实体现了常态身份/外貌持续蜕变、整体处事方式或说话底色演变、心理因果/演绎出口推进、值得轮换的新高光台词切片，或对具体对象的态度/称谓变化时，才输出对应的局部 YAML 子键。'
      : '增量演进规则：未发生实质变化的字段直接省略，切勿重抄整份原档案；若本批揭示了新的过往身世可补充 character_profile.background，其余仅输出发生实质演进的局部 YAML 子键。';

  const system = [
    basePrompt,
    tierGuidanceText(tier),
    lockRule,
    `若下方场景只是常规过场，该角色的处事方式、说话风格、心理水位与对象态度均无实质新演变，直接输出：\n\`\`\`yaml\nstatus: unchanged\nreason: 简短说明原因\n\`\`\`\n否则只输出包含变更子键的 YAML 代码块（顶层可含 character_profile、expression_guide${tier === 'T3' ? '' : '、canon_analysis'}、target_attitudes），未提及的子键由程序自动完整保留。`,
  ].join('\n\n');

  const userParts = [
    `目标演进角色：${name}`,
    `## 该角色当前生效的 YAML 档案（对照基线，未变部分省略即可）\n\`\`\`yaml\n${currentYamlText}\n\`\`\``,
    ...(memoryContext ? [`## 近期相关事件与关系线索（只用来理解心理与态度转折，勿写事件流水账）\n${memoryContext}`] : []),
    `## 本阶段该角色专属出场互动原文切片\n${sceneClips.join('\n\n')}`,
    `请评估「${name}」在这些对手戏中是否出现真实的性格/处事/说话方式演变，或对在场具体对象的态度与称呼变化，输出极简增量 YAML 补丁（无实质变化则返回 status: unchanged）。`,
  ];

  return {
    ...(model ? { model } : {}),
    ...(Number.isSafeInteger(maxTokens) && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userParts.join('\n\n') },
    ],
  };
}
