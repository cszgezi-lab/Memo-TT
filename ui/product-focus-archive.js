/**
 * Dedicated `重点精记` (Focused Deep Archive) UI panel & launcher.
 * Uses O(1) focusRevision dirty checks and active-view lazy painting.
 */

import { esc, field, button } from '../src/product-settings-ui.js';
import { apiConnectionSummary } from '../src/product-settings-ui.js';

export function focusArchiveHTML() {
  return `<section class="memo-focus-panel" data-focus-panel>
    <div class="memo-card memo-focus-launcher">
      <div class="memo-top">
        <h4>重点精记（独立强模型无损归档）</h4>
        <span class="memo-tag" data-focus-model-badge>模型：沿用总结</span>
      </div>
      <p class="memo-help">针对重要转折、关键谈判、秘密揭露或指定楼层，使用独立配置的高质量模型生成无损精记，在召回时享有最高优先级并支持置顶。</p>
      <div class="memo-grid memo-focus-grid">
        ${field('起始楼层', '<input type="number" min="0" data-focus-start placeholder="例如：401">')}
        ${field('结束楼层', '<input type="number" min="0" data-focus-end placeholder="例如：410">')}
      </div>
      ${field('重点主题 / 关注点（选填）', '<input data-focus-topic maxlength="240" placeholder="例如：霜月宅密室授功与保密契约">')}
      <label class="memo-field memo-toggle"><span>生成后立即置顶（每次召回必带）</span><input type="checkbox" data-focus-pin></label>
      <div class="memo-actions">
        ${button('focus-run', '生成重点精记', true)}
        ${button('focus-manual-toggle', '手动新建精记')}
        ${button('focus-api-jump', '配置精记模型')}
      </div>
    </div>

    <div class="memo-card" data-focus-editor hidden>
      <h4 data-focus-editor-title>新建 / 编辑重点精记</h4>
      ${field('标题', '<input data-focus-edit-title maxlength="160" placeholder="例如：霜月宅密室对峙与功法契约">')}
      <div class="memo-grid">
        ${field('故事时间', '<input data-focus-edit-time maxlength="120" placeholder="例如：2025年3月14日 深夜">')}
        ${field('地点', '<input data-focus-edit-location maxlength="160" placeholder="例如：霜月家偏院密室">')}
      </div>
      ${field('参与人（逗号分隔）', '<input data-focus-edit-participants placeholder="例如：星野源，霜月纱季">')}
      ${field('检索线索（专名+上位概念，逗号分隔）', '<input data-focus-edit-cues placeholder="例如：霜月家功法，霜天一气正传，密室契约">')}
      ${field('完整经过', '<textarea rows="6" data-focus-edit-body placeholder="无损记录事件起因、博弈过程、条件与结果"></textarea>')}
      ${field('关键原话（每行一句）', '<textarea rows="3" data-focus-edit-dialogues placeholder="霜月纱季：「……」"></textarea>')}
      ${field('知情名单（逗号分隔，公开则填 公开）', '<input data-focus-edit-known placeholder="例如：星野源，霜月纱季">')}
      ${field('信息差（选填）', '<input data-focus-edit-gap placeholder="例如：月见里葵尚不知晓此事">')}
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
  if (!root) return { paint() {} };
  const $ = s => root.querySelector?.(s);
  let editingId = null;
  let lastRevision = null;
  let lastModelSummary = '';

  const splitCsv = v => String(v ?? '').split(/[,，、;；]+/).map(s => s.trim()).filter(Boolean);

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

  function paint(s) {
    const modelSummary = apiConnectionSummary('focusSummary', s);
    if (modelSummary !== lastModelSummary) {
      lastModelSummary = modelSummary;
      const badge = $('[data-focus-model-badge]');
      if (badge) badge.textContent = `精记模型：${modelSummary}`;
    }
    const rev = s.focusRevision ?? (s.focusArchives?.length ?? 0);
    if (rev === lastRevision) return;
    lastRevision = rev;
    const list = Array.isArray(s.focusArchives) ? s.focusArchives : [];
    const countNode = $('[data-focus-count]');
    if (countNode) countNode.textContent = `${list.length} 条`;
    const container = $('[data-focus-list]');
    if (!container) return;
    if (!list.length) {
      container.innerHTML = '<p class="memo-empty">暂无重点精记。遇到重要转折、关键对话或核心伏笔时，可在上方用独立强模型生成无损精记。</p>';
      return;
    }
    const sorted = [...list].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    container.innerHTML = sorted.map(item => {
      const rangeText = Number.isInteger(item.startIndex) && Number.isInteger(item.endIndex)
        ? `第 ${item.startIndex}–${item.endIndex} 楼` : '手动精记';
      const meta = [rangeText, item.time, item.location, item.model ? `模型：${item.model}` : ''].filter(Boolean).join(' · ');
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

  return { paint };
}
