/**
 * Dedicated `重点精记` (Focused Deep Archive) UI panel & launcher.
 * Integrates `★` starred floors + routine batch summaries + internal Memo recall,
 * using O(1) revision dirty checks and active-view lazy painting.
 */

import { esc, field, button } from '../src/product-settings-ui.js';
import { apiConnectionSummary } from '../src/product-settings-ui.js';
import { resolveStarredFloors } from '../src/product-starred-floors.js';
import { sourceFloors } from '../src/product-narrative.js';

export function focusArchiveHTML() {
  return `<section class="memo-focus-panel" data-focus-panel>
    <div class="memo-card memo-focus-launcher">
      <div class="memo-top">
        <h4>重点精记（★重点楼层 + 常规总结 + 记忆召回）</h4>
        <span class="memo-tag" data-focus-model-badge>模型：沿用总结</span>
      </div>
      <p class="memo-help">平时在聊天消息顶栏 <code>...</code> 左侧点一下 <code>★</code> 标记重点楼层；后续选定楼层范围后，系统会自动汇总该区间的 <strong>★ 重点楼层原文 + 既有普通总结过渡脉络 + Memo 记忆库内部连贯召回</strong>，用独立强模型生成高保真精记。</p>

      <div class="memo-focus-star-box">
        <div class="memo-top">
          <strong>已标记 ★ 的重点楼层 <small data-focus-star-count>0 个</small></strong>
          <button type="button" data-focus-fill-stars>填入待精记 ★ 区间</button>
        </div>
        <div class="memo-chip-row" data-focus-star-chips>
          <span class="memo-help">暂未标记 ★ 楼层。可在聊天顶栏左侧点 ☆，或在下方按楼号补标已隐藏旧楼。</span>
        </div>
        <div class="memo-focus-quick-star">
          <input type="number" min="0" data-focus-quick-star-floor placeholder="输入楼号补打 ★（适配已隐藏旧楼）" aria-label="按楼号补打星标">
          <button type="button" data-focus-quick-star-btn>补打 ★</button>
        </div>
      </div>

      <div class="memo-grid memo-focus-grid">
        ${field('起始楼层', '<input type="number" min="0" data-focus-start placeholder="例如：401（留空自动取待精记★起点）">')}
        ${field('结束楼层', '<input type="number" min="0" data-focus-end placeholder="例如：460（留空自动取待精记★终点）">')}
      </div>
      <p class="memo-help memo-focus-range-hint" data-focus-range-hint role="status">选择楼层范围后，将自动联动 ★ 重点楼层、区间常规总结与 Memo 记忆库召回。</p>
      ${field('重点主题 / 关注点（选填）', '<input data-focus-topic maxlength="240" placeholder="例如：核心物证交接、关键谈判或秘密揭露">')}
      <label class="memo-field memo-toggle"><span>生成后立即置顶（每次召回必带）</span><input type="checkbox" data-focus-pin></label>
      <div class="memo-actions">
        ${button('focus-run', '联动召回并生成重点精记', true)}
        ${button('focus-manual-toggle', '手动新建精记')}
        ${button('focus-api-jump', '配置精记模型')}
      </div>
    </div>

    <div class="memo-card" data-focus-editor hidden>
      <h4 data-focus-editor-title>新建 / 编辑重点精记</h4>
      ${field('标题', '<input data-focus-edit-title maxlength="160" placeholder="例如：档案室深夜交接与保密约定">')}
      <div class="memo-grid">
        ${field('故事时间', '<input data-focus-edit-time maxlength="120" placeholder="例如：第3天 深夜">')}
        ${field('地点', '<input data-focus-edit-location maxlength="160" placeholder="例如：旧城档案室">')}
      </div>
      ${field('参与人（逗号分隔）', '<input data-focus-edit-participants placeholder="例如：角色甲，角色乙">')}
      ${field('检索线索（专名+上位概念，逗号分隔）', '<input data-focus-edit-cues placeholder="例如：核心协议，机密档案，交接约定">')}
      ${field('完整经过', '<textarea rows="6" data-focus-edit-body placeholder="无损记录事件起因、博弈过程、条件与结果"></textarea>')}
      ${field('关键原话（每行一句）', '<textarea rows="3" data-focus-edit-dialogues placeholder="角色甲：「……」"></textarea>')}
      ${field('知情名单（逗号分隔，公开则填 公开）', '<input data-focus-edit-known placeholder="例如：角色甲，角色乙">')}
      ${field('信息差（选填）', '<input data-focus-edit-gap placeholder="例如：角色丙尚不知晓此事">')}
      ${field('后续影响（选填）', '<textarea rows="2" data-focus-edit-aftermath placeholder="对后续关系、格局或行动的直接影响"></textarea>')}
      <label class="memo-field memo-toggle"><span>置顶（最高优常驻召回）</span><input type="checkbox" data-focus-edit-pin></label>
      <div class="memo-actions">
        ${button('focus-save-edit', '保存重点精记', true)}
        ${button('focus-cancel-edit', '取消')}
      </div>
    </div>

    <div class="memo-top">
      <h4>已保存重点精记 <small data-focus-count>0 条</small></h4>
    </div>
    <div class="memo-focus-list" data-focus-list></div>
  </section>`;
}

export function mountFocusArchive({ panel, app, run, host, onOpenApi = () => {} }) {
  const root = panel.querySelector?.('[data-focus-panel]');
  if (!root) return { paint() {}, prefillRange() {} };
  const $ = s => root.querySelector?.(s);
  let editingId = null;
  let lastArchiveRevision = null;
  let lastStarRevision = null;
  let lastModelSummary = '';
  let latestState = null;

  const splitCsv = v => String(v ?? '').split(/[,，、;；]+/).map(s => s.trim()).filter(Boolean);

  function updateRangePreviewHint() {
    const hint = $('[data-focus-range-hint]');
    if (!hint) return;
    const s = latestState ?? app.readViewState?.() ?? {};
    const stars = resolveStarredFloors(s.starredFloors ?? []).list;
    const startRaw = ($('[data-focus-start]')?.value ?? '').trim();
    const endRaw = ($('[data-focus-end]')?.value ?? '').trim();
    const pendingStars = stars.filter(x => !x.focusedArchiveId);

    if (startRaw === '' && endRaw === '') {
      if (pendingStars.length) {
        const lo = pendingStars[0].floorIndex, hi = pendingStars.at(-1).floorIndex;
        hint.textContent = `未手填起止楼层：点击生成将自动覆盖待精记 ★ 区间（第 ${lo}–${hi} 楼，共 ${pendingStars.length} 个 ★ 重点楼层）+ 区间常规总结 + 内部记忆召回。`;
      } else {
        hint.textContent = '选择楼层范围后，将自动联动 ★ 重点楼层、区间常规总结与 Memo 记忆库召回（未打 ★ 的老聊天也完全兼容，100 楼内可直接精记）。';
      }
      return;
    }

    const lo = Number(startRaw), hi = Number(endRaw);
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi < lo) {
      hint.textContent = '请填写有效的起始与结束楼层号（起始 ≤ 结束）。';
      return;
    }

    const inRangeStars = stars.filter(x => x.floorIndex >= lo && x.floorIndex <= hi);
    const routineMatches = (s.cards ?? []).filter(c => {
      if (!c || c.isFocusArchive || !['events', 'summaryView'].includes(c.category)) return false;
      const fl = sourceFloors(c).filter(Number.isInteger);
      if (!fl.length) return false;
      return Math.min(...fl) <= hi && Math.max(...fl) >= lo;
    }).length;
    const span = hi - lo + 1;

    if (inRangeStars.length > 0) {
      const shown = inRangeStars.slice(0, 6).map(x => x.floorIndex).join('、') + (inRangeStars.length > 6 ? '…' : '');
      hint.textContent = `已就绪：第 ${lo}–${hi} 楼内含 ${inRangeStars.length} 个 ★ 重点楼层（第 ${shown} 楼）+ ${routineMatches > 0 ? `${routineMatches} 条区间常规总结脉络` : '自动衔接前序批次总结'} + 1 次 Memo 记忆库连贯召回。`;
    } else if (span <= 100) {
      hint.textContent = `老聊天 / 无 ★ 直接精记模式：第 ${lo}–${hi} 楼（共 ${span} 楼）未标 ★，将直接读取该区间清洗后正文 + ${routineMatches > 0 ? `${routineMatches} 条既有总结` : '前序锚点'} + 1 次 Memo 记忆库连贯召回。`;
    } else {
      hint.textContent = `提示：第 ${lo}–${hi} 楼跨度为 ${span} 楼（超过无 ★ 直接精记 100 楼上限）；请先为关键楼层点亮 ★（星标模式最高支持 300 楼跨度），或缩小至 100 楼以内。`;
    }
  }

  function prefillRange(startIndex, endIndex, topic = '') {
    if ($('[data-focus-start]') && Number.isInteger(startIndex) && startIndex >= 0) {
      $('[data-focus-start]').value = String(startIndex);
    }
    if ($('[data-focus-end]') && Number.isInteger(endIndex) && endIndex >= 0) {
      $('[data-focus-end]').value = String(endIndex);
    }
    if (topic && $('[data-focus-topic]') && !$('[data-focus-topic]').value.trim()) {
      $('[data-focus-topic]').value = String(topic).slice(0, 240);
    }
    updateRangePreviewHint();
  }

  function openEditor(item = null) {
    editingId = item?.id ?? null;
    $('[data-focus-editor-title]').textContent = item ? `编辑重点精记 · ${item.title}` : '手动新建重点精记';
    $('[data-focus-edit-title]').value = item?.title ?? '';
    $('[data-focus-edit-time]').value = item?.time ?? '';
    $('[data-focus-edit-location]').value = item?.location ?? '';
    $('[data-focus-edit-participants]').value = (item?.participants ?? []).join('，');
    $('[data-focus-edit-cues]').value = (item?.searchCues ?? []).join('，');
    $('[data-focus-edit-body]').value = item?.body ?? '';
    $('[data-focus-edit-dialogues]').value = (item?.keyDialogues ?? []).join('\n');
    $('[data-focus-edit-known]').value = (item?.knownBy ?? []).join('，');
    $('[data-focus-edit-gap]').value = item?.infoGap ?? '';
    $('[data-focus-edit-aftermath]').value = item?.aftermath ?? '';
    $('[data-focus-edit-pin]').checked = Boolean(item?.pinned);
    $('[data-focus-editor]').hidden = false;
    $('[data-focus-editor]').scrollIntoView?.({ block: 'nearest' });
  }

  $('[data-focus-start]')?.addEventListener('input', updateRangePreviewHint);
  $('[data-focus-end]')?.addEventListener('input', updateRangePreviewHint);

  $('[data-focus-fill-stars]')?.addEventListener('click', () => {
    const s = app.readViewState?.() ?? {};
    const stars = resolveStarredFloors(s.starredFloors ?? []).list;
    const targets = stars.filter(x => !x.focusedArchiveId);
    const chosen = targets.length ? targets : stars;
    if (!chosen.length) return;
    prefillRange(chosen[0].floorIndex, chosen.at(-1).floorIndex);
  });

  $('[data-focus-quick-star-btn]')?.addEventListener('click', event => void run(async () => {
    const input = $('[data-focus-quick-star-floor]');
    const raw = (input?.value ?? '').trim();
    if (raw === '' || !Number.isInteger(Number(raw)) || Number(raw) < 0) {
      throw new Error('请输入要标记 ★ 的有效楼层号（≥ 0）');
    }
    const floorIndex = Number(raw);
    await app.toggleStarFloor({ floorIndex, starred: true });
    if (input) input.value = '';
    updateRangePreviewHint();
  }, { name: 'star-toggle', button: event.currentTarget }));

  $('[data-focus-star-chips]')?.addEventListener('click', event => {
    const removeBtn = event.target.closest?.('[data-star-unstar]');
    if (removeBtn) {
      const floorIndex = Number(removeBtn.dataset.starUnstar);
      if (Number.isInteger(floorIndex)) {
        void run(() => app.toggleStarFloor({ floorIndex, starred: false }), { name: 'star-toggle', button: removeBtn });
      }
      return;
    }
    const chipBtn = event.target.closest?.('[data-star-pick]');
    if (chipBtn) {
      const f = Number(chipBtn.dataset.starPick);
      if (!Number.isInteger(f)) return;
      const curStart = ($('[data-focus-start]')?.value ?? '').trim();
      const curEnd = ($('[data-focus-end]')?.value ?? '').trim();
      const lo = curStart !== '' && Number.isInteger(Number(curStart)) ? Math.min(Number(curStart), f) : f;
      const hi = curEnd !== '' && Number.isInteger(Number(curEnd)) ? Math.max(Number(curEnd), f) : f;
      prefillRange(lo, hi);
    }
  });

  $('[data-action="focus-run"]')?.addEventListener('click', event => void run(async () => {
    const startRaw = $('[data-focus-start]').value.trim();
    const endRaw = $('[data-focus-end]').value.trim();
    const topic = $('[data-focus-topic]').value.trim();
    const pinned = $('[data-focus-pin]').checked;
    await app.runFocusSummary({
      ...(startRaw !== '' ? { startIndex: Number(startRaw) } : {}),
      ...(endRaw !== '' ? { endIndex: Number(endRaw) } : {}),
      topic,
      pinned,
    });
    $('[data-focus-topic]').value = '';
  }, { name: 'focus-run', button: event.currentTarget }));

  $('[data-action="focus-manual-toggle"]')?.addEventListener('click', () => {
    if (!$('[data-focus-editor]').hidden && !editingId) {
      $('[data-focus-editor]').hidden = true;
    } else {
      openEditor(null);
    }
  });

  $('[data-action="focus-api-jump"]')?.addEventListener('click', () => onOpenApi('focusSummary'));

  $('[data-action="focus-cancel-edit"]')?.addEventListener('click', () => {
    $('[data-focus-editor]').hidden = true;
    editingId = null;
  });

  $('[data-action="focus-save-edit"]')?.addEventListener('click', event => void run(async () => {
    const payload = {
      title: $('[data-focus-edit-title]').value.trim(),
      time: $('[data-focus-edit-time]').value.trim(),
      location: $('[data-focus-edit-location]').value.trim(),
      participants: splitCsv($('[data-focus-edit-participants]').value),
      searchCues: splitCsv($('[data-focus-edit-cues]').value),
      body: $('[data-focus-edit-body]').value.trim(),
      keyDialogues: $('[data-focus-edit-dialogues]').value.split('\n').map(s => s.trim()).filter(Boolean),
      knownBy: splitCsv($('[data-focus-edit-known]').value),
      infoGap: $('[data-focus-edit-gap]').value.trim(),
      aftermath: $('[data-focus-edit-aftermath]').value.trim(),
      pinned: $('[data-focus-edit-pin]').checked,
    };
    if (!payload.title || !payload.body) throw new Error('请填写标题和完整经过');
    if (editingId) await app.editFocusArchive(editingId, payload);
    else await app.saveFocusArchive(payload);
    $('[data-focus-editor]').hidden = true;
    editingId = null;
  }, { name: 'focus-save', button: event.currentTarget }));

  $('[data-focus-list]')?.addEventListener('click', event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    const id = btn.dataset.focusPinId ?? btn.dataset.focusEditId ?? btn.dataset.focusDeleteId;
    if (!id) return;
    if (btn.dataset.focusEditId) {
      const item = (app.readViewState?.().focusArchives ?? []).find(x => x.id === id);
      if (item) openEditor(item);
      return;
    }
    if (btn.dataset.focusPinId) {
      void run(() => app.togglePinFocusArchive(id), { name: 'focus-pin', button: btn });
      return;
    }
    if (btn.dataset.focusDeleteId) {
      void run(async () => {
        if (await host.confirm?.('确认删除这条重点精记？')) await app.deleteFocusArchive(id);
      }, { name: 'focus-delete', button: btn });
    }
  });

  function paintStars(s) {
    const starRev = `${s.starRevision ?? 0}|${s.cardRevision ?? 0}`;
    if (starRev === lastStarRevision) return;
    lastStarRevision = starRev;

    const stars = resolveStarredFloors(s.starredFloors ?? []).list;
    const pendingCount = stars.filter(x => !x.focusedArchiveId).length;
    const starCountEl = $('[data-focus-star-count]');
    if (starCountEl) {
      starCountEl.textContent = pendingCount > 0
        ? `${stars.length} 个（${pendingCount} 个待精记）`
        : `${stars.length} 个`;
    }
    const fillBtn = $('[data-focus-fill-stars]');
    if (fillBtn) fillBtn.disabled = stars.length === 0;

    const chipsBox = $('[data-focus-star-chips]');
    if (chipsBox) {
      if (!stars.length) {
        chipsBox.innerHTML = '<span class="memo-help">暂未标记 ★ 楼层。可在聊天顶栏 <code>...</code> 左侧点 ☆，或在下方按楼号补标已隐藏旧楼。</span>';
      } else {
        chipsBox.innerHTML = stars.map(st => {
          const done = Boolean(st.focusedArchiveId);
          const preview = st.cachedText ? st.cachedText.replace(/\s+/gu, ' ').slice(0, 32) : '';
          const tip = [st.speaker, preview ? `「${preview}…」` : '', done ? '已归入重点精记' : '待精记（点击填入范围）'].filter(Boolean).join(' · ');
          return `<span class="memo-star-chip" data-focused="${done ? 'true' : 'false'}">
            <button type="button" data-star-pick="${st.floorIndex}" title="${esc(tip)}">★ 第 ${st.floorIndex} 楼${done ? ' · 已精记' : ''}</button>
            <button type="button" data-star-unstar="${st.floorIndex}" aria-label="取消第 ${st.floorIndex} 楼星标" title="取消星标">×</button>
          </span>`;
        }).join('');
      }
    }
    updateRangePreviewHint();
  }

  function paint(s) {
    latestState = s;
    const modelSummary = apiConnectionSummary('focusSummary', s);
    if (modelSummary !== lastModelSummary) {
      lastModelSummary = modelSummary;
      const badge = $('[data-focus-model-badge]');
      if (badge) badge.textContent = `精记模型：${modelSummary}`;
    }

    paintStars(s);

    const rev = s.focusRevision ?? (s.focusArchives?.length ?? 0);
    if (rev === lastArchiveRevision) return;
    lastArchiveRevision = rev;
    const list = Array.isArray(s.focusArchives) ? s.focusArchives : [];
    const countNode = $('[data-focus-count]');
    if (countNode) countNode.textContent = `${list.length} 条`;
    const container = $('[data-focus-list]');
    if (!container) return;
    if (!list.length) {
      container.innerHTML = '<p class="memo-empty">暂无重点精记。平时给关键楼层点亮 ★，需要深度归档时选定楼层区间即可一键联动记忆库生成重点精记。</p>';
      return;
    }
    const sorted = [...list].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    container.innerHTML = sorted.map(item => {
      const rangeText = Number.isInteger(item.startIndex) && Number.isInteger(item.endIndex)
        ? `第 ${item.startIndex}–${item.endIndex} 楼` : '手动精记';
      const starMeta = Array.isArray(item.starredFloors) && item.starredFloors.length
        ? `★ ${item.starredFloors.join(',')} 楼`
        : '';
      const meta = [rangeText, starMeta, item.time, item.location, item.model ? `模型：${item.model}` : ''].filter(Boolean).join(' · ');
      const cues = (item.searchCues ?? []).map(c => `<span class="memo-chip">${esc(c)}</span>`).join('');
      const dialogues = (item.keyDialogues ?? []).length
        ? `<div class="memo-focus-quotes"><strong>关键原话</strong>${item.keyDialogues.map(q => `<p>「${esc(q)}」</p>`).join('')}</div>` : '';
      return `<details class="memo-card memo-focus-row" ${item.pinned ? 'data-pinned="true"' : ''}>
        <summary>
          <span class="memo-tag">${item.pinned ? '置顶精记' : '重点精记'}</span>
          <strong>${esc(item.title)}</strong>
          <small>${esc(meta)}</small>
        </summary>
        <div class="memo-focus-body">
          ${item.participants?.length ? `<p class="memo-help"><strong>参与人：</strong>${esc(item.participants.join('、'))}</p>` : ''}
          ${item.knownBy?.length ? `<p class="memo-help"><strong>知情：</strong>${esc(item.knownBy.join('、'))}</p>` : ''}
          ${item.infoGap ? `<p class="memo-help"><strong>信息差：</strong>${esc(item.infoGap)}</p>` : ''}
          ${cues ? `<div class="memo-chip-row">${cues}</div>` : ''}
          <div class="memo-narrative">${esc(item.body)}</div>
          ${dialogues}
          ${item.aftermath ? `<p class="memo-help"><strong>后续影响：</strong>${esc(item.aftermath)}</p>` : ''}
          <div class="memo-actions">
            <button type="button" data-focus-pin-id="${esc(item.id)}">${item.pinned ? '取消置顶' : '置顶常驻'}</button>
            <button type="button" data-focus-edit-id="${esc(item.id)}">编辑</button>
            <button type="button" data-focus-delete-id="${esc(item.id)}">删除</button>
          </div>
        </div>
      </details>`;
    }).join('');
  }

  return { paint, prefillRange };
}
