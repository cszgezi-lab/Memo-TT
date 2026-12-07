/**
 * Memo 2.1 Story Timeline (Macro -> Micro accordion), Dual-Mode Event Quick-Reference
 * Directory (`大事记速查`), & Long Threads Pool UI.
 * Uses O(1) revision dirty checks and active-view lazy painting.
 */

import { esc } from '../src/product-settings-ui.js';
import { sourceFloors, narrativeText, recordTitle } from '../src/product-narrative.js';
import { extractKnownBy, extractInfoGap, isTerminalThreadState, threadStateLabel, synthesizeLegacyMacroWindows } from '../src/memo2-schema.js';
import { foldName } from '../src/persona-identity.js';
import { resolveStarredFloors, isCardStarred } from '../src/product-starred-floors.js';
import { buildEventDirectory } from '../src/memo2-directory.js';

export function memo2TimelineHTML() {
  return `<section class="memo-timeline-panel" data-memo2-timeline>
    <div class="memo-top">
      <h4>故事时间线（大总结 → 小总结）</h4>
      <span class="memo-help" data-timeline-stats>0 段大总结 · 0 条小总结</span>
    </div>
    <div class="memo-filters">
      <input type="search" data-timeline-search placeholder="搜索大总结、小总结、检索线索或人物…" aria-label="搜索故事时间线">
    </div>
    <div class="memo-timeline-list" data-timeline-list></div>
    <div class="memo-actions memo-batch-pagination" data-timeline-pager hidden>
      <button type="button" data-timeline-prev>上一页</button>
      <span data-timeline-page-info>1 / 1</span>
      <button type="button" data-timeline-next>下一页</button>
    </div>
  </section>`;
}

export function mountMemo2Timeline({ panel }) {
  const root = panel.querySelector?.('[data-memo2-timeline]');
  if (!root) return { paint() {} };
  const $ = s => root.querySelector?.(s);
  let lastRev = null, lastQuery = '', page = 1, cachedGroups = [], starredSet = new Set();
  const PAGE_SIZE = 8;

  function buildGroups(cards) {
    const spanCache = new WeakMap();
    const floorSpanOf = c => {
      let sp = spanCache.get(c);
      if (!sp) {
        const fl = sourceFloors(c);
        sp = fl.length ? { lo: Math.min(...fl), hi: Math.max(...fl) } : { lo: -1, hi: -1 };
        spanCache.set(c, sp);
      }
      return sp;
    };
    const micros = (cards ?? []).filter(c => c.category === 'events' && !c.isFocusArchive);
    const nativeMacros = (cards ?? []).filter(c => c.category === 'summaryView' && c.summaryTier === 'macro');
    const groups = [];
    const assignedMicroIds = new Set();

    for (const macro of nativeMacros) {
      const floors = sourceFloors(macro);
      const lo = macro.floorRange?.[0] ?? (floors.length ? Math.min(...floors) : -1);
      const hi = macro.floorRange?.[1] ?? (floors.length ? Math.max(...floors) : -1);
      const children = [];
      for (const m of micros) {
        const span = floorSpanOf(m);
        if ((macro.eventRefs?.includes(m.id)) || (lo >= 0 && span.hi >= lo && span.hi <= hi)) {
          children.push(m);
          assignedMicroIds.add(m.id);
        }
      }
      children.sort((a, b) => floorSpanOf(a).lo - floorSpanOf(b).lo);
      groups.push({
        id: macro.id,
        lo, hi,
        synthetic: false,
        time: narrativeText(macro.temporal?.occurredAt ?? macro.temporal) || '',
        location: String(macro.location ?? '').trim(),
        participants: macro.participants ?? [],
        summary: String(macro.text ?? macro.description ?? '').trim(),
        children,
      });
    }

    // Legacy 1.x archives without native macro summaries -> group remaining events cleanly into 20-floor arcs
    const remaining = micros.filter(m => !assignedMicroIds.has(m.id));
    if (remaining.length) {
      let minF = Infinity, maxF = -Infinity;
      for (const m of remaining) {
        const sp = floorSpanOf(m);
        if (sp.lo >= 0 && sp.lo < minF) minF = sp.lo;
        if (sp.hi >= 0 && sp.hi > maxF) maxF = sp.hi;
      }
      if (!Number.isFinite(minF)) { minF = 0; maxF = 0; }
      const synth = synthesizeLegacyMacroWindows(remaining, { startFloor: minF, endFloor: maxF, windowSize: 20 });
      for (const arc of synth) {
        const [lo, hi] = arc.floorRange;
        const children = remaining
          .filter(m => {
            const mMax = floorSpanOf(m).hi;
            return mMax >= lo && mMax <= hi;
          })
          .sort((a, b) => floorSpanOf(a).lo - floorSpanOf(b).lo);
        groups.push({
          id: arc.id,
          lo, hi,
          synthetic: true,
          time: arc.time,
          location: arc.location,
          participants: arc.participants,
          summary: arc.summary,
          children,
        });
      }
    }

    return groups.sort((a, b) => b.hi - a.hi);
  }

  function render() {
    const q = ($('[data-timeline-search]')?.value ?? '').trim().toLocaleLowerCase();
    const filtered = !q ? cachedGroups : cachedGroups.filter(g => {
      const hay = `${g.time} ${g.location} ${g.participants.join(' ')} ${g.summary} ${g.children.map(c => `${recordTitle(c)} ${c.description ?? ''} ${(c.searchCues ?? c.tags ?? []).join(' ')}`).join(' ')}`.toLocaleLowerCase();
      return hay.includes(q);
    });
    const totalMicros = filtered.reduce((n, g) => n + g.children.length, 0);
    const stats = $('[data-timeline-stats]');
    if (stats) stats.textContent = `${filtered.length} 段大总结 · ${totalMicros} 条小总结`;

    const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    page = Math.max(1, Math.min(pages, page));
    const slice = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

    const list = $('[data-timeline-list]');
    if (list) {
      list.innerHTML = slice.map((g, idx) => {
        const rangeLabel = g.lo >= 0 && g.hi >= g.lo ? `第 ${g.lo}–${g.hi} 楼` : '阶段记忆';
        const groupHasStar = g.children.some(c => isCardStarred(c, starredSet));
        const subHTML = g.children.map(c => {
          const cues = [...new Set([...(c.searchCues ?? []), ...(c.tags ?? [])])].slice(0, 6);
          const known = extractKnownBy(c);
          const gap = extractInfoGap(c);
          const mf = sourceFloors(c);
          const starred = isCardStarred(c, starredSet);
          const mRange = mf.length ? `第 ${Math.min(...mf)}${Math.max(...mf) > Math.min(...mf) ? `–${Math.max(...mf)}` : ''} 楼` : '';
          return `<details class="memo-micro-row" ${starred ? 'data-starred="true"' : ''}>
            <summary>
              ${starred ? '<span class="memo-star-badge" title="含 ★ 重点标记楼层">★</span>' : ''}
              <strong>${esc(recordTitle(c))}</strong>
              <small>${esc([mRange, narrativeText(c.temporal?.occurredAt ?? c.temporal), c.location].filter(Boolean).join(' · '))}</small>
            </summary>
            <div class="memo-micro-body">
              <div class="memo-narrative">${esc(c.description || c.recallSummary || '')}</div>
              ${known.length ? `<p class="memo-help"><strong>知情：</strong>${esc(known.join('、'))}</p>` : ''}
              ${gap ? `<p class="memo-help"><strong>信息差：</strong>${esc(gap)}</p>` : ''}
              ${cues.length ? `<div class="memo-chip-row">${cues.map(t => `<span class="memo-chip">${esc(t)}</span>`).join('')}</div>` : ''}
            </div>
          </details>`;
        }).join('');
        return `<details class="memo-card memo-macro-card" ${idx === 0 && page === 1 ? 'open' : ''}>
          <summary>
            <span class="memo-tag">${g.synthetic ? '旧档聚合' : '大总结'}</span>
            ${groupHasStar ? '<span class="memo-star-badge" title="本批含 ★ 重点事件">★</span>' : ''}
            <strong>${esc(rangeLabel)}${g.time ? ` · ${esc(g.time)}` : ''}</strong>
            <small>${g.children.length} 条小总结${g.location ? ` · ${esc(g.location)}` : ''}</small>
          </summary>
          <div class="memo-macro-body">
            ${g.participants.length ? `<p class="memo-help"><strong>主要人物：</strong>${esc(g.participants.join('、'))}</p>` : ''}
            <div class="memo-narrative memo-macro-summary">${esc(g.summary)}</div>
            ${subHTML ? `<div class="memo-micro-group"><h5>本段小总结（${g.children.length}）</h5>${subHTML}</div>` : ''}
          </div>
        </details>`;
      }).join('') || '<p class="memo-empty">暂无符合条件的故事时间线。完成一次总结后将自动生成“大总结 → 小总结”双层时间线。</p>';
    }

    const pager = $('[data-timeline-pager]');
    if (pager) {
      pager.hidden = pages <= 1;
      $('[data-timeline-page-info]').textContent = `${page} / ${pages}`;
      $('[data-timeline-prev]').disabled = page <= 1;
      $('[data-timeline-next]').disabled = page >= pages;
    }
  }

  $('[data-timeline-search]')?.addEventListener('input', () => { page = 1; render(); });
  $('[data-timeline-prev]')?.addEventListener('click', () => { page--; render(); });
  $('[data-timeline-next]')?.addEventListener('click', () => { page++; render(); });

  function paint(s) {
    const rev = `${s.cardRevision ?? (s.cards?.length ?? 0)}|${s.starRevision ?? 0}`;
    const q = ($('[data-timeline-search]')?.value ?? '').trim();
    if (rev === lastRev && q === lastQuery) return;
    if (rev !== lastRev) {
      lastRev = rev;
      starredSet = resolveStarredFloors(s.starredFloors ?? []).floorSet;
      cachedGroups = buildGroups(s.cards);
    }
    lastQuery = q;
    render();
  }

  return { paint };
}

export function eventDirectoryHTML() {
  return `<section class="memo-directory-panel" data-event-directory>
    <div class="memo-top">
      <h4>大事记速查（楼层字典 ↔ 远期防漏目录）</h4>
      <span class="memo-help" data-directory-stats>0 条速查</span>
    </div>
    <p class="memo-help">零额外 API 自动从记忆档案提炼“楼层 ↔ 人物 ↔ 一句话事由”字典。您在此处可精确查看对应楼层、补打 <code>★</code> 或一键送入重点精记；向聊天模型注入「远期大事速查」时会自动剥离一切楼层号并与当轮已召回详情去重。</p>
    <div class="memo-directory-toolbar">
      <input type="search" data-directory-search placeholder="搜索楼层号（如 405）、人物、时间或事件事由…" aria-label="搜索大事记速查">
      <div class="memo-record-tabs" role="tablist" aria-label="速查筛选">
        <button type="button" data-directory-filter="all" class="active" aria-selected="true">全部</button>
        <button type="button" data-directory-filter="starred" aria-selected="false">★重点与精记</button>
        <button type="button" data-directory-filter="pinned" aria-selected="false">常驻置顶</button>
        <button type="button" data-directory-filter="hidden" aria-selected="false">已隐藏</button>
      </div>
    </div>
    <div class="memo-directory-list" data-directory-list></div>
    <div class="memo-actions memo-batch-pagination" data-directory-pager hidden>
      <button type="button" data-directory-prev>上一页</button>
      <span data-directory-page-info>1 / 1</span>
      <button type="button" data-directory-next>下一页</button>
    </div>
  </section>`;
}

export function mountEventDirectory({ panel, app, run, onJumpToFocus = () => {} }) {
  const root = panel.querySelector?.('[data-event-directory]');
  if (!root) return { paint() {} };
  const $ = s => root.querySelector?.(s);
  let lastRev = null, filter = 'all', page = 1, editingId = null, cachedRows = [];
  const PAGE_SIZE = 18;

  function render() {
    const q = ($('[data-directory-search]')?.value ?? '').trim().toLocaleLowerCase();
    const nonRedundant = cachedRows.filter(r => !r.redundantWithStarRow);
    const activeCount = nonRedundant.filter(r => !r.hidden).length;
    const starCount = nonRedundant.filter(r => !r.hidden && (r.starred || r.kind === 'focus')).length;
    const stats = $('[data-directory-stats]');
    if (stats) stats.textContent = `${activeCount} 条大事速查 · ${starCount} 条 ★ 重点`;

    const filtered = nonRedundant
      .filter(r => {
        if (filter === 'hidden') return r.hidden;
        if (r.hidden) return false;
        if (filter === 'starred') return r.starred || r.kind === 'focus';
        if (filter === 'pinned') return r.pinned;
        return true;
      })
      .filter(r => {
        if (!q) return true;
        const numQuery = /^\d+$/.test(q) ? Number(q) : null;
        if (numQuery !== null && r.startFloor >= 0 && numQuery >= r.startFloor && numQuery <= r.endFloor) return true;
        const hay = `${r.floorLabel} ${r.time} ${(r.participants ?? []).join(' ')} ${r.summary}`.toLocaleLowerCase();
        return hay.includes(q);
      })
      .slice()
      .reverse(); // Display newest-first for instant player browsing

    const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    page = Math.max(1, Math.min(pages, page));
    const slice = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

    const list = $('[data-directory-list]');
    if (list) {
      list.innerHTML = slice.map(row => {
        const kindTag = row.kind === 'focus'
          ? '重点精记'
          : row.kind === 'starred'
            ? '★重点事件'
            : (row.synthetic ? '旧档速查' : '批次速查');
        const actorText = row.participants?.length ? `${row.participants.join('、')}：` : '';
        const displayLine = row.summary.startsWith(row.participants?.[0] ?? '\0')
          ? row.summary
          : `${actorText}${row.summary}`;
        const targetStarFloor = row.starredFloorsInRow?.[0] ?? (row.startFloor >= 0 ? row.startFloor : -1);
        const isEditing = editingId === row.id;
        return `<article class="memo-card memo-dir-row" data-dir-kind="${esc(row.kind)}" ${row.pinned ? 'data-pinned="true"' : ''} ${row.starred ? 'data-starred="true"' : ''}>
          <div class="memo-dir-head">
            <span class="memo-dir-floor">${esc(row.floorLabel)}</span>
            <span class="memo-tag">${esc(kindTag)}</span>
            ${row.pinned ? '<span class="memo-tag">置顶</span>' : ''}
            ${row.time ? `<small>${esc(row.time)}</small>` : ''}
          </div>
          <p class="memo-dir-summary">${row.starred ? '<span class="memo-star-badge">★</span> ' : ''}${esc(displayLine)}</p>
          ${isEditing ? `<div class="memo-dir-edit-box">
            <input type="text" maxlength="140" data-dir-edit-input="${esc(row.id)}" value="${esc(row.summary)}" aria-label="编辑一句话速查">
            <div class="memo-actions">
              <button type="button" class="memo-primary" data-dir-save-id="${esc(row.id)}">保存速查</button>
              <button type="button" data-dir-reset-id="${esc(row.id)}">恢复默认</button>
              <button type="button" data-dir-cancel-edit>取消</button>
            </div>
          </div>` : `<div class="memo-actions">
            ${targetStarFloor >= 0 && row.kind !== 'focus' ? `<button type="button" data-dir-star-floor="${targetStarFloor}" data-dir-star-next="${row.starredFloorsInRow?.length ? 'false' : 'true'}">${row.starredFloorsInRow?.length ? '取消 ★' : '点亮 ★'}</button>` : ''}
            <button type="button" data-dir-pin-id="${esc(row.id)}" data-dir-pin-next="${row.pinned ? 'false' : 'true'}">${row.pinned ? '取消置顶' : '置顶'}</button>
            <button type="button" data-dir-edit-id="${esc(row.id)}">编辑单行</button>
            ${row.startFloor >= 0 && row.endFloor >= row.startFloor ? `<button type="button" data-dir-focus-start="${row.startFloor}" data-dir-focus-end="${row.endFloor}" data-dir-focus-title="${esc(row.summary.slice(0, 48))}">送入精记</button>` : ''}
            <button type="button" data-dir-hide-id="${esc(row.id)}" data-dir-hide-next="${row.hidden ? 'false' : 'true'}">${row.hidden ? '取消隐藏' : '隐藏'}</button>
          </div>`}
        </article>`;
      }).join('') || `<p class="memo-empty">${filter === 'hidden' ? '当前没有被隐藏的速查条目。' : '暂无符合条件的大事记速查。完成日常总结或导入旧存档后将自动生成。'}</p>`;
    }

    const pager = $('[data-directory-pager]');
    if (pager) {
      pager.hidden = pages <= 1;
      $('[data-directory-page-info]').textContent = `${page} / ${pages}`;
      $('[data-directory-prev]').disabled = page <= 1;
      $('[data-directory-next]').disabled = page >= pages;
    }
  }

  $('[data-directory-search]')?.addEventListener('input', () => { page = 1; render(); });
  $('[data-directory-prev]')?.addEventListener('click', () => { page--; render(); });
  $('[data-directory-next]')?.addEventListener('click', () => { page++; render(); });

  root.addEventListener('click', event => {
    const filterBtn = event.target.closest?.('[data-directory-filter]');
    if (filterBtn) {
      filter = filterBtn.dataset.directoryFilter;
      page = 1;
      for (const b of root.querySelectorAll('[data-directory-filter]')) {
        const on = b.dataset.directoryFilter === filter;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      }
      render();
      return;
    }

    const starBtn = event.target.closest?.('[data-dir-star-floor]');
    if (starBtn) {
      const floorIndex = Number(starBtn.dataset.dirStarFloor);
      const starred = starBtn.dataset.dirStarNext === 'true';
      void run(() => app.toggleStarFloor({ floorIndex, starred }), { name: 'star-toggle', button: starBtn });
      return;
    }

    const pinBtn = event.target.closest?.('[data-dir-pin-id]');
    if (pinBtn) {
      const id = pinBtn.dataset.dirPinId;
      const pinned = pinBtn.dataset.dirPinNext === 'true';
      void run(() => app.saveDirectoryOverride(id, { pinned }), { name: 'directory-save', button: pinBtn });
      return;
    }

    const hideBtn = event.target.closest?.('[data-dir-hide-id]');
    if (hideBtn) {
      const id = hideBtn.dataset.dirHideId;
      const hidden = hideBtn.dataset.dirHideNext === 'true';
      void run(() => app.saveDirectoryOverride(id, { hidden }), { name: 'directory-save', button: hideBtn });
      return;
    }

    const editBtn = event.target.closest?.('[data-dir-edit-id]');
    if (editBtn) {
      editingId = editBtn.dataset.dirEditId;
      render();
      return;
    }

    if (event.target.closest?.('[data-dir-cancel-edit]')) {
      editingId = null;
      render();
      return;
    }

    const saveBtn = event.target.closest?.('[data-dir-save-id]');
    if (saveBtn) {
      const id = saveBtn.dataset.dirSaveId;
      const input = root.querySelector(`[data-dir-edit-input="${CSS?.escape ? CSS.escape(id) : id}"]`)
        ?? [...root.querySelectorAll('[data-dir-edit-input]')].find(el => el.dataset.dirEditInput === id);
      const summary = String(input?.value ?? '').trim();
      editingId = null;
      void run(() => app.saveDirectoryOverride(id, { summary }), { name: 'directory-save', button: saveBtn });
      return;
    }

    const resetBtn = event.target.closest?.('[data-dir-reset-id]');
    if (resetBtn) {
      const id = resetBtn.dataset.dirResetId;
      editingId = null;
      void run(() => app.saveDirectoryOverride(id, { reset: true }), { name: 'directory-save', button: resetBtn });
      return;
    }

    const focusBtn = event.target.closest?.('[data-dir-focus-start]');
    if (focusBtn) {
      const lo = Number(focusBtn.dataset.dirFocusStart);
      const hi = Number(focusBtn.dataset.dirFocusEnd);
      const title = focusBtn.dataset.dirFocusTitle ?? '';
      onJumpToFocus(lo, hi, title);
    }
  });

  function paint(s) {
    const rev = `${s.cardRevision ?? (s.cards?.length ?? 0)}|${s.starRevision ?? 0}|${s.directoryRevision ?? 0}`;
    if (rev === lastRev) return;
    lastRev = rev;
    cachedRows = buildEventDirectory(s.cards ?? [], {
      starredFloors: s.starredFloors ?? [],
      overrides: s.directoryOverrides ?? {},
    });
    render();
  }

  return { paint };
}

export function longThreadsHTML() {
  return `<section class="memo-threads-panel" data-long-threads>
    <div class="memo-top">
      <h4>长期伏笔与跨章约定</h4>
      <span class="memo-help" data-threads-stats>0 条进行中 · 0 条已归档</span>
    </div>
    <p class="memo-help">活跃池中的“进行中”伏笔会随每次总结自动回喂给模型以便推进或完结；标记“已完结 / 已取消”后立即退出活跃池，防止 2,000–3,000 楼后记忆膨胀。</p>
    <div class="memo-record-tabs" role="tablist" aria-label="伏笔状态筛选">
      <button type="button" data-threads-filter="active" class="active" aria-selected="true">进行中</button>
      <button type="button" data-threads-filter="archived" aria-selected="false">已完结 / 取消</button>
      <button type="button" data-threads-filter="all" aria-selected="false">全部</button>
    </div>
    <div class="memo-threads-list" data-threads-list></div>
  </section>`;
}

export function mountLongThreads({ panel, app, run }) {
  const root = panel.querySelector?.('[data-long-threads]');
  if (!root) return { paint() {} };
  const $ = s => root.querySelector?.(s);
  let filter = 'active', lastRev = null, lastFilter = '', cachedThreads = [];

  function extractThreads(cards) {
    const byKey = new Map();
    for (const c of cards ?? []) {
      if (c.category !== 'commitmentChanges' || ['retracted', 'superseded'].includes(c.lifecycleState)) continue;
      const title = String(c.threadTitle || c.title || recordTitle(c) || String(c.content ?? '').slice(0, 28)).trim();
      const key = foldName(title) || c.id;
      const floor = Math.max(-1, ...sourceFloors(c));
      const prev = byKey.get(key);
      if (!prev || floor >= prev.floor) {
        byKey.set(key, { card: c, title, floor });
      }
    }
    return [...byKey.values()].sort((a, b) => b.floor - a.floor);
  }

  function render() {
    const active = cachedThreads.filter(t => !isTerminalThreadState(t.card.state));
    const archived = cachedThreads.filter(t => isTerminalThreadState(t.card.state));
    const stats = $('[data-threads-stats]');
    if (stats) stats.textContent = `${active.length} 条进行中 · ${archived.length} 条已归档`;

    const shown = filter === 'active' ? active : filter === 'archived' ? archived : cachedThreads;
    const list = $('[data-threads-list]');
    if (!list) return;
    list.innerHTML = shown.slice(0, 80).map(({ card, title, floor }) => {
      const terminal = isTerminalThreadState(card.state);
      const known = extractKnownBy(card);
      const participants = card.participants ?? [];
      return `<article class="memo-card memo-thread-row" data-thread-state="${terminal ? 'archived' : 'active'}">
        <div class="memo-top">
          <strong>${esc(title)}</strong>
          <span class="memo-tag">${esc(threadStateLabel(card.state))}</span>
        </div>
        <p>${esc(card.content ?? card.description ?? '')}</p>
        <p class="memo-help">
          ${participants.length ? `相关人：${esc(participants.join('、'))} · ` : ''}
          ${known.length ? `知情：${esc(known.join('、'))}` : ''}
          ${floor >= 0 ? ` · 记录于第 ${floor} 楼` : ''}
        </p>
        <div class="memo-actions">
          ${!terminal ? `<button type="button" data-thread-id="${esc(card.id)}" data-thread-next="completed">标记完结</button><button type="button" data-thread-id="${esc(card.id)}" data-thread-next="canceled">标记取消</button>` : `<button type="button" data-thread-id="${esc(card.id)}" data-thread-next="in_progress">恢复进行中</button>`}
        </div>
      </article>`;
    }).join('') || `<p class="memo-empty">${filter === 'active' ? '当前没有进行中的长期伏笔。' : '当前分类下没有伏笔记录。'}</p>`;
  }

  root.addEventListener('click', event => {
    const tab = event.target.closest('[data-threads-filter]');
    if (tab) {
      filter = tab.dataset.threadsFilter;
      for (const b of root.querySelectorAll('[data-threads-filter]')) {
        const on = b.dataset.threadsFilter === filter;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      }
      render();
      return;
    }
    const actionBtn = event.target.closest('[data-thread-id][data-thread-next]');
    if (actionBtn) {
      void run(() => app.updateThreadStatus(actionBtn.dataset.threadId, actionBtn.dataset.threadNext), {
        name: 'thread-status',
        button: actionBtn,
      });
    }
  });

  function paint(s) {
    const rev = s.cardRevision ?? (s.cards?.length ?? 0);
    if (rev === lastRev && filter === lastFilter) return;
    if (rev !== lastRev) {
      lastRev = rev;
      cachedThreads = extractThreads(s.cards);
    }
    lastFilter = filter;
    render();
  }

  return { paint };
}
