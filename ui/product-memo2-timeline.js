/**
 * Memo 2.0 Story Timeline (Macro -> Micro accordion) & Long Threads Pool UI.
 * Uses O(1) cardRevision dirty checks and active-view lazy painting.
 */

import { esc } from '../src/product-settings-ui.js';
import { sourceFloors, narrativeText, recordTitle } from '../src/product-narrative.js';
import { extractKnownBy, extractInfoGap, isTerminalThreadState, threadStateLabel, synthesizeLegacyMacroWindows } from '../src/memo2-schema.js';
import { foldName } from '../src/persona-identity.js';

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
  let lastRev = null, lastQuery = '', page = 1, cachedGroups = [];
  const PAGE_SIZE = 8;

  function buildGroups(cards) {
    const micros = (cards ?? []).filter(c => c.category === 'events' && !c.isFocusArchive);
    const nativeMacros = (cards ?? []).filter(c => c.category === 'summaryView' && c.summaryTier === 'macro');
    const groups = [];
    const assignedMicroIds = new Set();

    for (const macro of nativeMacros) {
      const floors = sourceFloors(macro);
      const lo = macro.floorRange?.[0] ?? (floors.length ? Math.min(...floors) : -1);
      const hi = macro.floorRange?.[1] ?? (floors.length ? Math.max(...floors) : -1);
      const children = micros.filter(m => {
        const mf = sourceFloors(m);
        const mMax = mf.length ? Math.max(...mf) : -1;
        return (macro.eventRefs?.includes(m.id)) || (lo >= 0 && mMax >= lo && mMax <= hi);
      }).sort((a, b) => Math.min(...sourceFloors(a)) - Math.min(...sourceFloors(b)));
      for (const ch of children) assignedMicroIds.add(ch.id);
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
      const floors = remaining.flatMap(sourceFloors).filter(Number.isInteger);
      const minF = floors.length ? Math.min(...floors) : 0;
      const maxF = floors.length ? Math.max(...floors) : 0;
      const synth = synthesizeLegacyMacroWindows(remaining, { startFloor: minF, endFloor: maxF, windowSize: 20 });
      for (const arc of synth) {
        const [lo, hi] = arc.floorRange;
        const children = remaining.filter(m => {
          const mf = sourceFloors(m);
          const mMax = mf.length ? Math.max(...mf) : -1;
          return mMax >= lo && mMax <= hi;
        }).sort((a, b) => Math.min(...sourceFloors(a)) - Math.min(...sourceFloors(b)));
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
        const subHTML = g.children.map(c => {
          const cues = [...new Set([...(c.searchCues ?? []), ...(c.tags ?? [])])].slice(0, 6);
          const known = extractKnownBy(c);
          const gap = extractInfoGap(c);
          const mf = sourceFloors(c);
          const mRange = mf.length ? `第 ${Math.min(...mf)}${Math.max(...mf) > Math.min(...mf) ? `–${Math.max(...mf)}` : ''} 楼` : '';
          return `<details class="memo-micro-row">
            <summary>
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
    const rev = s.cardRevision ?? (s.cards?.length ?? 0);
    const q = ($('[data-timeline-search]')?.value ?? '').trim();
    if (rev === lastRev && q === lastQuery) return;
    if (rev !== lastRev) {
      lastRev = rev;
      cachedGroups = buildGroups(s.cards);
    }
    lastQuery = q;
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
