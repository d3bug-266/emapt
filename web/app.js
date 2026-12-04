(() => {
  'use strict';
  const Core = window.Core;
  const api = window.api;

  // ------------------------------------------------------------------ state ---
  let S = null; // snapshot from the main process
  let course = null; // Core course (durations parsed)
  let view = 'dashboard';
  let lastDateKey = Core.dateKey(new Date());
  const prev = {}; // last animated values, so bars and the ring animate from where they were
  const ui = { filter: 'all', query: '', collapsed: loadCollapsed(), openNotes: new Set(), labFilter: 'all', track: null, tFilter: 'all', tQuery: '', tDiff: 'all', tNotes: new Set() };

  function loadCollapsed() {
    try { return new Set(JSON.parse(localStorage.getItem('collapsed') || '[]')); } catch { return new Set(); }
  }
  function saveCollapsed() {
    try { localStorage.setItem('collapsed', JSON.stringify([...ui.collapsed])); } catch { /* storage unavailable */ }
  }

  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = Core.formatHM;
  const pct1 = (n) => Math.floor(n);

  function applyTheme() {
    const t = S && S.settings && S.settings.theme;
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
  }

  function applySnapshot(snap) {
    S = { ...S, ...snap };
    applyTheme();
    course = Core.buildCourse({
      course_name: S.course.name,
      sections: S.course.sections.map((s) => ({
        id: s.id, title: s.title,
        lectures: s.lectures.map((l) => ({ num: l.num, title: l.title, duration: l.duration })),
      })),
    });
  }

  function derive() {
    const todayKey = Core.dateKey(new Date());
    const trackActs = Core.trackActivity(S.tracks, S.trackState);
    const progress = Core.computeProgress(course, S.completed);
    const st = S.settings;
    const goal = { type: st.goalType, value: st.goalValue };
    const today = Core.dayStats(course, S.completed, todayKey);
    return {
      todayKey, progress, goal, today,
      gp: Core.goalProgress(goal, today),
      streak: Core.computeStreak(Core.completionDays(course, S.completed, trackActs), todayKey),
      trackToday: trackActs.filter((iso) => Core.dateKey(new Date(Date.parse(iso))) === todayKey).length,
      next: Core.nextLecture(course, S.completed),
      est: Core.estimateFinish(
        progress.totalSeconds - progress.doneSeconds,
        Core.averageDailySeconds(course, S.completed, todayKey),
        todayKey
      ),
      days14: Core.secondsByDay(course, S.completed, todayKey, 14),
      pace: Core.requiredPace({
        remainingSeconds: progress.totalSeconds - progress.doneSeconds,
        remainingLectures: progress.totalCount - progress.doneCount,
        todayKey,
        examKey: S.settings.examDate,
        avgSecondsPerDay: Core.averageDailySeconds(course, S.completed, todayKey),
      }),
      labsSolved: S.labs.filter((l) => l.status === 'Solved').length + trackLabs().filter(([t, i]) => tState(t, i).status === 'done').length,
      labsTotal: S.labs.length + trackLabs().length,
    };
  }

  function fmtDate(key, withYear) {
    const d = Core.parseKey(key);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) });
  }

  // ------------------------------------------------------------------ icons ---
  const svg = (inner, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${inner}</svg>`;
  const ICON = {
    dashboard: svg('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
    course: svg('<path d="M4 6h16M4 12h16M4 18h10"/>'),
    tracks: svg('<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>'),
    ext: svg('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
    labs: svg('<path d="M9 3h6M10 3v6l-5.4 9.3A2 2 0 0 0 6.3 21h11.4a2 2 0 0 0 1.7-2.7L14 9V3"/>'),
    settings: svg('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
    chev: svg('<path d="M9 6l6 6-6 6"/>', 'class="chev"'),
    check: svg('<path d="M5 12.5l4.5 4.5L19 7.5" stroke-width="3"/>'),
    note: svg('<path d="M6 4h9l4 4v12H6z"/><path d="M9 13h7M9 17h5"/>'),
    edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/>'),
    trash: svg('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
  };
  const NAV = [
    ['dashboard', 'Dashboard'],
    ['course', 'Course'],
    ['tracks', 'Tracks'],
    ['labs', 'Labs'],
    ['settings', 'Settings'],
  ];

  // ------------------------------------------------------------- animation ---
  const RING_R = 68;
  const CIRC = 2 * Math.PI * RING_R;

  function applyAnim(el, v) {
    const p = el.dataset.anim;
    if (p === 'width') el.style.width = v + '%';
    else if (p === 'height') el.style.height = v + '%';
    else el.style.strokeDashoffset = v;
  }
  /** Elements start at their previous value and transition to the new one. */
  function animate(root) {
    const els = [...root.querySelectorAll('[data-anim]')];
    els.forEach((el) => applyAnim(el, prev[el.dataset.key] ?? el.dataset.from));
    void root.offsetWidth;
    requestAnimationFrame(() => els.forEach((el) => {
      applyAnim(el, el.dataset.to);
      prev[el.dataset.key] = el.dataset.to;
    }));
  }
  const bar = (key, pct, done) =>
    `<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><div class="fill ${done ? 'done' : ''}" data-anim="width" data-key="${key}" data-from="0" data-to="${pct.toFixed(2)}"></div></div>`;

  // ---------------------------------------------------------------- toasts ---
  function toast(message, opts = {}) {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (opts.kind ? ' ' + opts.kind : '');
    el.innerHTML = `<span>${esc(message)}</span>`;
    if (opts.action) {
      const b = document.createElement('button');
      b.textContent = opts.label || 'Undo';
      b.addEventListener('click', () => { opts.action(); el.remove(); });
      el.appendChild(b);
    }
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), opts.timeout || 6000);
  }
  const fail = (e) => toast(e && e.message ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Something went wrong.', { timeout: 8000 });

  // ------------------------------------------------------------------ sound ---
  const sfxCache = {};
  /** Short in-app sounds (completion, milestones). Reminder sounds are played by the main process. */
  function sfx(name, gain = 0.6) {
    const s = S && S.settings;
    if (!s || !s.soundEnabled || !s.completionSound) return;
    try {
      const a = sfxCache[name] || (sfxCache[name] = new Audio(`${window.SOUND_BASE || '../assets/sounds/'}${name}.wav`));
      a.currentTime = 0;
      a.volume = Math.min(1, (s.volume / 100) * gain);
      a.play().catch(() => {});
    } catch { /* audio unavailable */ }
  }
  const fmtClock = (ms) => {
    const t = Math.max(0, Math.ceil(ms / 1000));
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };

  // ------------------------------------------------------------- navigation ---
  function renderNav() {
    $('#nav').innerHTML = NAV.map(([id, label]) =>
      `<button data-view="${id}" ${view === id ? 'aria-current="page"' : ''}>${ICON[id]}<span>${label}</span></button>`).join('');
  }
  function renderSideFoot() {
    const p = Core.computeProgress(course, S.completed);
    $('#sideFoot').innerHTML = `<div class="label"><span>Course progress</span><span class="mono">${pct1(p.pct)}%</span></div>${bar('side', p.pct, p.pct >= 100)}`;
    animate($('#sideFoot'));
    if (isWeb()) {
      const m = S.meta;
      const cls = m.sync === 'synced' ? 'ok' : m.sync === 'syncing' ? '' : 'warn';
      const label = { synced: 'Synced', syncing: 'Syncing…', offline: 'Offline', local: 'This browser only' }[m.sync] || '';
      $('#sideFoot').insertAdjacentHTML('beforeend', `<button class="chip" data-view="settings" aria-label="Account and sync settings">${m.account ? avatar(m) : '<span class="avatar ph">?</span>'}<span class="chip-t"><strong>${esc(m.accountName || m.account || 'Not signed in')}</strong><span class="badge-sync ${cls}"><i></i>${label}</span></span></button>`);
    }
  }
  function go(v) {
    view = v;
    renderNav();
    render(true);
    $('#main').scrollTop = 0;
  }
  function render(full) {
    if (!S) return;
    renderSideFoot();
    if (view === 'dashboard') renderDashboard();
    else if (view === 'course') full ? renderCourse() : renderCourseList();
    else if (view === 'tracks') full ? renderTracks() : renderTrackList();
    else if (view === 'labs') renderLabs();
    else if (view === 'settings') { if (full) renderSettings(); else syncSettings(); }
  }

  // -------------------------------------------------------------- dashboard ---
  function renderDashboard() {
    const d = derive();
    const p = d.progress;
    const remaining = p.totalSeconds - p.doneSeconds;
    const ringOff = CIRC * (1 - p.pct / 100);
    const e = d.est;
    const finishBig = e.status === 'ok' ? fmtDate(e.date, Core.parseKey(e.date).getFullYear() !== new Date().getFullYear()) : e.status === 'done' ? 'Done' : '—';
    const finishSub = e.status === 'ok'
      ? `About ${e.days} day${e.days === 1 ? '' : 's'} at ${e.minutesPerDay} min/day (7-day pace)`
      : e.status === 'done' ? 'Every lecture is complete.' : 'Complete a few lectures and an estimate will appear here.';
    const todayLabel = d.gp.unit === 'min' ? `${d.gp.done} / ${d.gp.target}<small>min</small>` : `${d.gp.done} / ${d.gp.target}<small>${d.gp.target === 1 ? 'lecture' : 'lectures'}</small>`;
    const todaySub = d.gp.unit === 'min'
      ? `${d.today.lectures} lecture${d.today.lectures === 1 ? '' : 's'} completed`
      : `${Math.round(d.today.seconds / 60)} min completed`;
    const streakSub = d.streak === 0 ? 'Complete a lecture to start a streak.' : d.today.lectures > 0 || d.trackToday > 0 ? 'Done for today.' : 'Complete one today to keep it going.';
    const n = d.next;
    const nextSection = n ? course.sections.find((s) => s.id === n.sectionId) : null;
    const f = S.ui.focus;
    const flec = f ? Core.lectureIndex(course).get(f.lectureId) : null;
    const focusBlock = f && flec
      ? `<div class="focus"><div><div class="eyebrow">Focus session · ${esc(flec.num)} ${esc(flec.title)}</div><div class="big mono" id="focusClock">${fmtClock(f.endsAt - Date.now())}</div></div><button class="btn" data-act="focus-stop">Stop</button></div>`
      : '';
    const total14 = d.days14.reduce((a, r) => a + r.seconds, 0);
    const maxMin = Math.max(60, ...d.days14.map((r) => r.seconds / 60));

    $('#main').innerHTML = `<div class="page">
      <header class="page-head"><h1>Dashboard</h1><p class="muted">${esc(course.name)}</p></header>
      ${S.ui.onboarded ? '' : `<section class="card welcome" aria-label="Welcome">
        <h2>Welcome to eMAPT Tracker</h2>
        <p>Tick lectures off as you finish them. Set a daily goal in Settings and you will get a New Day notification each morning plus a few gentle nudges during your active hours. ${isWeb() ? 'Reminders appear while this page is open, so keep a tab pinned.' : 'The app keeps running in the system tray so reminders still arrive when the window is closed.'}</p>
        <div class="actions"><button class="btn primary" data-act="onboard">Got it</button><button class="btn" data-act="onboard-settings">Set daily goal</button></div>
      </section>`}
      <div class="grid">
        <article class="card hero span-5">
          <div class="ring-wrap">
            <svg class="ring" viewBox="0 0 160 160" role="img" aria-label="${pct1(p.pct)} percent complete">
              <circle class="ring-track" cx="80" cy="80" r="${RING_R}"/>
              <circle class="ring-fg ${p.pct >= 100 ? 'done' : ''}" cx="80" cy="80" r="${RING_R}" stroke-dasharray="${CIRC.toFixed(2)}" transform="rotate(-90 80 80)" data-anim="offset" data-key="ring" data-from="${CIRC.toFixed(2)}" data-to="${ringOff.toFixed(2)}"/>
            </svg>
            <div class="ring-center"><span class="big">${pct1(p.pct)}%</span><span class="eyebrow">by watch time</span></div>
          </div>
          <div class="hero-stats">
            <div><div class="eyebrow">Lectures</div><div class="big">${p.doneCount}<small>/ ${p.totalCount}</small></div></div>
            <div><div class="eyebrow">Time watched</div><div class="big">${fmt(p.doneSeconds)}<small>of ${fmt(p.totalSeconds)}</small></div></div>
          </div>
        </article>
        <div class="stack span-7">
          <article class="card continue">
            <div>
              <div class="eyebrow">Continue where you left off</div>
              ${n ? `<div class="title"><span class="mono muted">${esc(n.num)}</span>&nbsp; ${esc(n.title)}</div>
                <p class="sub">${esc(nextSection ? nextSection.title : '')} · <span class="mono">${esc(n.duration)}</span></p>`
                : `<div class="title">Course complete</div><p class="sub">Every lecture is done. Use Labs &amp; Training to keep practising.</p>`}
            </div>
            ${focusBlock}
            ${n ? `<div class="actions">${S.ui.focus ? '' : `<button class="btn primary" data-act="focus-start" data-id="${esc(n.id)}">Start focus session · ${Math.ceil(n.seconds / 60)} min</button>`}<button class="btn ${S.ui.focus ? 'primary' : ''}" data-act="done-next" data-id="${esc(n.id)}">Mark as done</button><button class="btn" data-act="show-next" data-id="${esc(n.id)}">View in course</button></div>` : ''}
          </article>
          <div class="minis">
            <article class="card mini"><div class="eyebrow">Today</div><div class="big">${todayLabel}</div>${bar('today', d.gp.pct, d.gp.met)}<p class="sub">${todaySub}</p></article>
            <article class="card mini"><div class="eyebrow">Streak</div><div class="big">${d.streak}<small>${d.streak === 1 ? 'day' : 'days'}</small></div><p class="sub">${streakSub}</p></article>
            <article class="card mini"><div class="eyebrow">Estimated finish</div><div class="big">${finishBig}</div><p class="sub">${finishSub}</p></article>
            <article class="card mini"><div class="eyebrow">Labs solved</div><div class="big">${d.labsSolved}<small>of ${d.labsTotal}</small></div><p class="sub">Labs log, Hextree and Mobile Hacking Lab.</p></article>
          </div>
        </div>
        ${examCard(d)}
        ${tracksCard(d)}
        <article class="card span-7">
          <div class="eyebrow">Sections</div>
          ${course.sections.map((s, i) => {
            const sp = p.sections[i];
            return `<div class="sec-row"><span class="badge ${sp.complete ? 'done' : ''}">${sp.complete ? ICON.check : esc(s.id)}</span>
              <div><div class="meta"><strong>${esc(s.title)}</strong><span class="muted mono">${sp.doneCount}/${sp.totalCount} · ${fmt(sp.doneSeconds)} of ${fmt(sp.totalSeconds)}</span></div>${bar('dsec-' + s.id, sp.pct, sp.complete)}</div></div>`;
          }).join('')}
        </article>
        <article class="card span-5">
          <div class="eyebrow">Last 14 days · minutes completed</div>
          <div class="chart" role="img" aria-label="Minutes completed per day over the last 14 days">
            ${d.days14.map((r, i) => {
              const m = Math.round(r.seconds / 60);
              const h = (r.seconds / 60 / maxMin) * 100;
              return `<div class="col ${i === 13 ? 'today' : ''}" title="${esc(fmtDate(r.date))}: ${m} min, ${r.lectures} lecture${r.lectures === 1 ? '' : 's'}">
                <div class="plot"><div class="b ${m === 0 ? 'zero' : ''}" data-anim="height" data-key="bar-${i}" data-from="0" data-to="${h.toFixed(2)}"></div></div>
                <span class="d">${Core.parseKey(r.date).getDate()}</span></div>`;
            }).join('')}
          </div>
          <p class="sub">${Math.round(total14 / 60)} min in 14 days${remaining > 0 ? ` · ${fmt(remaining)} left` : ''}</p>
        </article>
      </div></div>`;
    animate($('#main'));
  }

  function examCard(d) {
    const pc = d.pace;
    if (pc.status === 'none') {
      return `<article class="card span-12 exam plain"><div><div class="eyebrow">Exam countdown</div><p class="sub" style="margin-top:4px">Set your exam date to see how many lectures a day you need and whether you are on track.</p></div><button class="btn" data-act="goto-settings">Set exam date</button></article>`;
    }
    if (pc.status === 'passed') {
      return `<article class="card span-12 exam plain"><div><div class="eyebrow">Exam countdown</div><p class="sub" style="margin-top:4px">The exam date has passed. Update it in Settings.</p></div><button class="btn" data-act="goto-settings">Update date</button></article>`;
    }
    if (pc.status === 'complete') {
      return `<article class="card span-12 exam plain"><div><div class="eyebrow">Exam countdown</div><div class="big">${pc.daysLeft} <small>days left</small></div><p class="sub">Every lecture is done. Use the time for labs and review.</p></div></article>`;
    }
    const chip = !pc.hasPace ? '<span class="chip">No pace yet</span>' : pc.onTrack ? '<span class="chip solved">On track</span>' : '<span class="chip progress">Behind pace</span>';
    const goalDiffers = d.goal.type !== 'lectures' || Number(d.goal.value) !== pc.lecturesPerDay;
    return `<article class="card span-12 exam">
      <div><div class="eyebrow">Exam countdown</div><div class="big">${pc.daysLeft} <small>${pc.daysLeft === 1 ? 'day' : 'days'} left</small></div></div>
      <div class="facts">
        <div><span class="eyebrow">You need</span><strong>${pc.requiredMinPerDay} min/day</strong><span class="sub">about ${pc.lecturesPerDay} lecture${pc.lecturesPerDay === 1 ? '' : 's'} a day</span></div>
        <div><span class="eyebrow">Your 7-day pace</span><strong>${pc.hasPace ? pc.avgMinPerDay + ' min/day' : '—'}</strong><span class="sub">${pc.hasPace ? (pc.onTrack ? 'Enough to finish in time.' : 'Below what you need.') : 'Complete a lecture to measure it.'}</span></div>
      </div>
      <div class="side">${chip}${goalDiffers ? `<button class="btn sm" data-act="apply-goal">Set goal to ${pc.lecturesPerDay}/day</button>` : ''}</div>
    </article>`;
  }

  // ----------------------------------------------------------------- course ---
  function renderCourse() {
    $('#main').innerHTML = `<div class="page">
      <header class="page-head"><h1>Course</h1><p class="muted">Arrow keys move between lectures, Space marks complete, Enter opens the note.</p></header>
      <div class="toolbar">
        <div class="search"><input class="field" id="q" type="search" placeholder="Search by number, title or note" aria-label="Search lectures" value="${esc(ui.query)}"></div>
        <div class="seg" role="group" aria-label="Filter">
          ${[['all', 'All'], ['remaining', 'Remaining'], ['completed', 'Completed']].map(([k, l]) => `<button data-filter="${k}" aria-pressed="${ui.filter === k}">${l}</button>`).join('')}
        </div>
        <button class="btn sm" data-act="collapse-all">Collapse all</button>
        <button class="btn sm" data-act="expand-all">Expand all</button>
      </div>
      <div class="list" id="list"></div></div>`;
    renderCourseList();
  }

  function renderCourseList() {
    const list = $('#list');
    if (!list) return;
    const active = document.activeElement;
    const inList = list.contains(active);
    const navsBefore = inList ? [...list.querySelectorAll('[data-nav]')] : [];
    const idxBefore = navsBefore.indexOf(active);
    const focusKey = inList && active.dataset ? (active.dataset.id ? 'id:' + active.dataset.id : 'sec:' + active.dataset.sec) : null;

    const q = ui.query.trim().toLowerCase();
    const prog = Core.computeProgress(course, S.completed);
    const filtering = q || ui.filter !== 'all';
    let html = '';
    course.sections.forEach((s, si) => {
      const sp = prog.sections[si];
      const lectures = s.lectures.filter((l) => {
        const done = !!S.completed[l.id];
        if (ui.filter === 'remaining' && done) return false;
        if (ui.filter === 'completed' && !done) return false;
        if (!q) return true;
        return l.num.toLowerCase().includes(q) || l.title.toLowerCase().includes(q) || (S.notes[l.id] || '').toLowerCase().includes(q);
      });
      if (filtering && !lectures.length) return;
      const expanded = q ? true : !ui.collapsed.has(s.id);
      html += `<section class="card section">
        <button class="sec-head" data-nav data-sec="${esc(s.id)}" aria-expanded="${expanded}">
          ${ICON.chev}<span class="badge ${sp.complete ? 'done' : ''}">${sp.complete ? ICON.check : esc(s.id)}</span>
          <span class="t">${esc(s.title)}</span>
          <span class="m">${sp.doneCount}/${sp.totalCount} · ${fmt(sp.doneSeconds)} of ${fmt(sp.totalSeconds)}</span>
          ${bar('csec-' + s.id, sp.pct, sp.complete)}
        </button>
        ${expanded ? `<div class="lecs">${lectures.map((l) => lectureRow(l)).join('')}</div>` : ''}
      </section>`;
    });
    list.innerHTML = html || `<div class="card empty"><h3>No lectures match</h3><p>Try a different search or filter.</p></div>`;
    animate(list);

    // roving tabindex: one stop in the list, arrows do the rest
    const navs = [...list.querySelectorAll('[data-nav]')];
    navs.forEach((n) => n.setAttribute('tabindex', '-1'));
    let target = null;
    if (focusKey) {
      target = navs.find((n) => (n.dataset.id ? 'id:' + n.dataset.id : 'sec:' + n.dataset.sec) === focusKey) || navs[Math.min(Math.max(idxBefore, 0), navs.length - 1)];
    }
    (target || navs[0] || { setAttribute() {} }).setAttribute('tabindex', '0');
    if (target) target.focus();
  }

  function lectureRow(l) {
    const done = !!S.completed[l.id];
    const note = S.notes[l.id] || '';
    const open = ui.openNotes.has(l.id);
    return `<div class="lec-wrap">
      <div class="lec ${done ? 'done' : ''}" role="checkbox" aria-checked="${done}" data-nav data-id="${esc(l.id)}">
        <span class="cb">${ICON.check}</span><span class="num mono">${esc(l.num)}</span><span class="title">${esc(l.title)}</span><span class="dur mono">${esc(l.duration)}</span>
      </div>
      <button class="icon-btn note-btn ${note ? 'has' : ''}" data-act="note" data-id="${esc(l.id)}" aria-label="${note ? 'Edit' : 'Add'} note for ${esc(l.num)} ${esc(l.title)}" aria-expanded="${open}">${ICON.note}</button>
    </div>${open ? `<div class="note-row"><input class="field" data-note="${esc(l.id)}" maxlength="2000" placeholder="Short note" aria-label="Note for ${esc(l.num)}" value="${esc(note)}"></div>` : ''}`;
  }

  async function toggle(id, force, quiet) {
    const was = !!S.completed[id];
    const done = force === undefined ? !was : force;
    if (done === was) return;
    const before = Core.computeProgress(course, S.completed);
    const lecture = Core.lectureIndex(course).get(id);
    if (done) S.completed[id] = { at: new Date().toISOString() }; else delete S.completed[id];
    const after = Core.computeProgress(course, S.completed);
    render(false);
    if (!quiet) {
      toast(`${lecture.num} marked ${done ? 'complete' : 'incomplete'}`, { action: () => toggle(id, was, true) });
    }
    if (done) { sfx('tick'); celebrate(before, after); }
    try {
      const snap = await api.setCompleted(id, done);
      S.completed = snap.completed; // adopt the saved timestamp, no re-render needed
    } catch (e) {
      if (was) S.completed[id] = S.completed[id] || { at: new Date().toISOString() }; else delete S.completed[id];
      render(false);
      fail(e);
    }
  }

  function celebrate(before, after) {
    after.sections.forEach((s, i) => {
      if (s.complete && !before.sections[i].complete) {
        sfx('arpeggio', 0.8);
        toast(`Section ${s.id} complete: ${course.sections[i].title}`, { kind: 'milestone', timeout: 7000 });
      }
    });
    const m = Core.crossedMilestone(before.pct, after.pct, S.ui.milestonesSeen);
    if (m) {
      S.ui.milestonesSeen = [...S.ui.milestonesSeen, m];
      sfx('arpeggio', 0.8);
      api.markMilestone(m).catch(() => {});
      toast(m === 100 ? 'Course complete. Well done.' : `Milestone: ${m}% of the course complete.`, { kind: 'milestone', timeout: 7000 });
    }
  }

  // ------------------------------------------------------------------ tracks ---
  const TYPE_DONE = { course: 'completed', lab: 'solved' };
  const tState = (trackId, itemId) => ((S.trackState || {})[trackId] || {})[itemId] || { status: 'todo' };
  const trackLabs = () => (S.tracks || []).flatMap((t) => t.items.filter((i) => i.type === 'lab').map((i) => [t.id, i.id]));
  const activeTrack = () => (S.tracks || []).find((t) => t.id === ui.track) || (S.tracks || [])[0];
  const typeWord = (t, type, plural) => {
    const l = (t.typeLabels || {})[type];
    return l ? l[plural ? 1 : 0] : type + (plural ? 's' : '');
  };

  function headline(t) {
    const p = Core.trackProgress(t, (S.trackState || {})[t.id]);
    return { p, text: `${p.primary.done} / ${p.primary.total}`, unit: `${typeWord(t, t.primaryType, true)} ${TYPE_DONE[t.primaryType] || t.doneLabel.toLowerCase()}` };
  }

  function tracksCard(d) {
    if (!S.tracks || !S.tracks.length) return '';
    return `<article class="card span-12">
      <div class="eyebrow">Tracks</div>
      <div class="ttiles">${S.tracks.map((t) => {
        const h = headline(t);
        const active = t.items.filter((i) => tState(t.id, i.id).status === 'progress');
        const others = Object.entries(h.p.byType).filter(([k]) => k !== t.primaryType && h.p.byType[k].total > 0)
          .map(([k, v]) => `${v.done}/${v.total} ${typeWord(t, k, true)} ${TYPE_DONE[k] || ''}`);
        return `<div class="ttile">
          <div class="ttile-head"><strong>${esc(t.name)}</strong><button class="btn sm" data-act="goto-track" data-track="${esc(t.id)}">Open</button></div>
          <div class="big">${h.text}<small>${esc(h.unit)}</small></div>
          ${bar('dtrk-' + t.id, h.p.pct, h.p.complete)}
          <p class="sub">${h.p.progress ? `${h.p.progress} in progress` : 'Nothing in progress'}${others.length ? ' · ' + esc(others.join(' · ')) : ''}</p>
          ${active.slice(0, 3).map((i) => { const e = tState(t.id, i.id); return `<div class="tline"><span>${esc(i.title)}</span>${typeof e.pct === 'number' && i.type === 'course' ? `<span class="mono muted">${e.pct}%</span>` : ''}</div>`; }).join('')}
        </div>`;
      }).join('')}</div>
    </article>`;
  }

  function renderTracks() {
    const t = activeTrack();
    if (!t) { $('#main').innerHTML = `<div class="page"><div class="card empty"><h3>No tracks available</h3></div></div>`; return; }
    ui.track = t.id;
    const hasDiff = t.items.some((i) => i.difficulty);
    $('#main').innerHTML = `<div class="page">
      <header class="page-head"><h1>Tracks</h1><p class="muted">Hextree and Mobile Hacking Lab, tracked next to the course. Completions count toward your streak.</p></header>
      <div class="toolbar">
        <div class="seg" role="group" aria-label="Track">${S.tracks.map((x) => `<button data-track="${esc(x.id)}" aria-pressed="${x.id === t.id}">${esc(x.name)}</button>`).join('')}</div>
      </div>
      <div id="tsummary"></div>
      <div class="toolbar">
        <div class="search"><input class="field" id="tq" type="search" placeholder="Search title, topic or note" aria-label="Search this track" value="${esc(ui.tQuery)}"></div>
        <div class="seg" role="group" aria-label="Status filter">${[['all', 'All'], ['todo', 'To do'], ['progress', 'In progress'], ['done', t.doneLabel]].map(([k, l]) => `<button data-tfilter="${k}" aria-pressed="${ui.tFilter === k}">${esc(l)}</button>`).join('')}</div>
        ${hasDiff ? `<select class="field" id="tdiff" aria-label="Difficulty"><option value="all">All levels</option>${['Beginner', 'Intermediate', 'Advanced'].map((d) => `<option ${ui.tDiff === d ? 'selected' : ''}>${d}</option>`).join('')}</select>` : ''}
      </div>
      <div class="list" id="tlist"></div></div>`;
    renderTrackList();
  }

  function trackRow(t, it) {
    const e = tState(t.id, it.id);
    const done = e.status === 'done';
    const noteKey = `${t.id}:${it.id}`;
    const noteOpen = ui.tNotes.has(noteKey);
    const showPct = it.type === 'course' && e.status === 'progress';
    const when = done && e.at ? `${t.doneLabel} ${fmtDate(Core.dateKey(new Date(e.at)), true)}` : '';
    return `<div class="trk ${done ? 'done' : ''}" data-row="${esc(it.id)}">
      <button class="cbtn" role="checkbox" aria-checked="${done}" data-act="track-done" data-item="${esc(it.id)}" aria-label="${done ? 'Reopen' : 'Mark done:'} ${esc(it.title)}"><span class="cb">${ICON.check}</span></button>
      <div class="trk-main">
        <div class="trk-title"><span class="t">${esc(it.title)}</span>${it.isNew ? '<span class="chip progress">New</span>' : ''}${it.custom ? '<span class="chip">Added by you</span>' : ''}${t.items.some((x) => x.type !== t.primaryType) && it.type !== t.primaryType ? `<span class="chip">${esc(typeWord(t, it.type, false))}</span>` : ''}</div>
        ${it.description ? `<div class="trk-desc">${esc(it.description)}</div>` : ''}
        ${when ? `<div class="trk-desc">${esc(when)}</div>` : ''}
        ${it.tags.length ? `<div class="tags">${it.tags.map((g) => `<span class="tag">${esc(g)}</span>`).join('')}</div>` : ''}
        ${showPct ? bar('trk-' + t.id + '-' + it.id, e.pct || 0, false) : ''}
        ${noteOpen ? `<input class="field note-in" data-tracknote="${esc(it.id)}" maxlength="2000" placeholder="Short note" aria-label="Note for ${esc(it.title)}" value="${esc(e.note || '')}">` : ''}
      </div>
      <div class="trk-side">
        ${it.difficulty ? `<span class="chip diff-${esc(it.difficulty.toLowerCase())}">${esc(it.difficulty)}</span>` : ''}
        ${showPct ? `<label class="pct"><input class="field" type="number" min="0" max="100" step="5" data-trackpct="${esc(it.id)}" value="${e.pct || 0}" aria-label="Percent complete for ${esc(it.title)}"><span>%</span></label>` : ''}
        <select class="field" data-trackstatus="${esc(it.id)}" aria-label="Status for ${esc(it.title)}">
          <option value="todo" ${e.status === 'todo' ? 'selected' : ''}>To do</option>
          <option value="progress" ${e.status === 'progress' ? 'selected' : ''}>In progress</option>
          <option value="done" ${done ? 'selected' : ''}>${esc(t.doneLabel)}</option></select>
        <span class="trk-actions">
          <button class="icon-btn note-btn ${e.note ? 'has' : ''}" data-act="track-note" data-item="${esc(it.id)}" aria-label="${e.note ? 'Edit' : 'Add'} note for ${esc(it.title)}" aria-expanded="${noteOpen}">${ICON.note}</button>
          ${it.url ? `<button class="icon-btn" data-act="track-open" data-url="${esc(it.url)}" aria-label="Open ${esc(it.title)} in your browser">${ICON.ext}</button>` : ''}
          ${it.custom ? `<button class="icon-btn" data-act="track-del" data-item="${esc(it.id)}" aria-label="Delete ${esc(it.title)}">${ICON.trash}</button>` : ''}
        </span>
      </div>
    </div>`;
  }

  function renderTrackList() {
    const list = $('#tlist');
    const t = activeTrack();
    if (!list || !t) return;
    // remember which control had focus so keyboard use survives the re-render
    const act = document.activeElement;
    let keep = null;
    if (act && list.contains(act)) {
      if (act.dataset.act && act.dataset.item) keep = `[data-act="${act.dataset.act}"][data-item="${CSS.escape(act.dataset.item)}"]`;
      else if (act.dataset.trackstatus !== undefined) keep = `[data-trackstatus="${CSS.escape(act.dataset.trackstatus)}"]`;
    }

    const h = headline(t);
    const sum = $('#tsummary');
    if (sum) {
      const others = Object.entries(h.p.byType).filter(([k]) => k !== t.primaryType && h.p.byType[k].total > 0)
        .map(([k, v]) => `${v.done}/${v.total} ${typeWord(t, k, true)} ${TYPE_DONE[k] || ''}`);
      sum.innerHTML = `<article class="card tsum">
        <div><div class="eyebrow">${esc(t.provider)}</div><div class="big">${h.text}<small>${esc(h.unit)}</small></div></div>
        <div class="tsum-mid">${bar('tsum-' + t.id, h.p.pct, h.p.complete)}<p class="sub">${h.p.progress} in progress${others.length ? ' · ' + esc(others.join(' · ')) : ''}</p></div>
        <div class="tsum-actions">${t.url ? `<button class="btn" data-act="track-open" data-url="${esc(t.url)}">${ICON.ext.replace('<svg', '<svg width="16" height="16"')} Open site</button>` : ''}<button class="btn primary" data-act="track-add">${ICON.plus.replace('<svg', '<svg width="16" height="16"')} Add item</button></div>
      </article>`;
      animate(sum);
    }

    const q = ui.tQuery.trim().toLowerCase();
    const items = t.items.filter((it) => {
      const e = tState(t.id, it.id);
      if (ui.tFilter !== 'all' && e.status !== ui.tFilter) return false;
      if (ui.tDiff !== 'all' && it.difficulty !== ui.tDiff) return false;
      if (!q) return true;
      return it.title.toLowerCase().includes(q) || it.description.toLowerCase().includes(q) || it.tags.some((g) => g.toLowerCase().includes(q)) || (e.note || '').toLowerCase().includes(q);
    });
    list.innerHTML = items.length
      ? `<div class="card panel">${items.map((it) => trackRow(t, it)).join('')}</div>`
      : `<div class="card empty"><h3>Nothing matches</h3><p>Try another search or filter.</p></div>`;
    animate(list);
    if (keep) { const el = list.querySelector(keep); if (el) el.focus(); }
  }

  async function setTrackStatus(trackId, itemId, status, opts = {}) {
    const t = S.tracks.find((x) => x.id === trackId);
    const it = t.items.find((x) => x.id === itemId);
    const prev = tState(trackId, itemId);
    if (prev.status === status) return;
    const before = Core.trackProgress(t, (S.trackState || {})[trackId]);
    try {
      const snap = await api.setTrackItem(trackId, itemId, { status, ...(opts.pct !== undefined ? { pct: opts.pct } : {}) });
      applySnapshot(snap);
    } catch (e) { fail(e); return renderTrackList(); }
    const after = Core.trackProgress(S.tracks.find((x) => x.id === trackId), S.trackState[trackId]);
    if (view === 'tracks') renderTrackList(); else render(false);
    renderSideFoot();
    if (status === 'done') {
      if (after.complete && !before.complete) {
        sfx('arpeggio', 0.8);
        toast(`${t.name} complete. Every ${typeWord(t, t.primaryType, false)} is done.`, { kind: 'milestone', timeout: 7000 });
      } else sfx('tick');
    }
    if (!opts.quiet) {
      const label = status === 'done' ? t.doneLabel.toLowerCase() : status === 'progress' ? 'in progress' : 'to do';
      toast(`${it.title}: ${label}`, { action: () => setTrackStatus(trackId, itemId, prev.status, { quiet: true, pct: prev.status === 'progress' ? prev.pct || 0 : undefined }) });
    }
  }

  function trackDialog() {
    const t = activeTrack();
    const types = Object.keys(t.typeLabels || {}).length ? Object.keys(t.typeLabels) : ['course', 'lab'];
    const dlg = $('#dlg');
    dlg.innerHTML = `<form class="form" id="trkForm" method="dialog">
      <h2 id="dlgTitle">Add to ${esc(t.name)}</h2>
      <label>Title<input class="field" name="title" required maxlength="200"></label>
      <div class="two">
        <label>Type<select class="field" name="type">${types.map((k) => `<option value="${esc(k)}" ${k === t.primaryType ? 'selected' : ''}>${esc(typeWord(t, k, false))}</option>`).join('')}</select></label>
        <label>Difficulty<select class="field" name="difficulty"><option value="">None</option>${['Beginner', 'Intermediate', 'Advanced'].map((d) => `<option>${d}</option>`).join('')}</select></label>
      </div>
      <label>Description<input class="field" name="description" maxlength="500"></label>
      <label>Tags (comma separated)<input class="field" name="tags" placeholder="WebView, RCE"></label>
      <label>Link (https, optional)<input class="field" name="url" type="url" placeholder="https://"></label>
      <div class="foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Add</button></div>
    </form>`;
    $('[data-close]', dlg).addEventListener('click', () => dlg.close());
    $('#trkForm', dlg).addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      try {
        applySnapshot(await api.addTrackItem(t.id, Object.fromEntries(f.entries())));
        dlg.close();
        renderTrackList();
        toast('Added.');
      } catch (err) { fail(err); }
    });
    dlg.showModal();
    $('input[name=title]', dlg).focus();
  }

  // ------------------------------------------------------------------- labs ---
  function renderLabs() {
    const labs = S.labs.filter((l) => ui.labFilter === 'all' || l.status === ui.labFilter)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const solved = S.labs.filter((l) => l.status === 'Solved').length;
    $('#main').innerHTML = `<div class="page">
      <header class="page-head"><h1>Labs &amp; Training</h1><p class="muted">${S.labs.length ? `${solved} solved of ${S.labs.length} entries` : 'Log labs, practice runs and notes alongside the course.'}</p></header>
      <div class="toolbar">
        <div class="seg" role="group" aria-label="Filter by status">
          ${['all', 'Todo', 'In progress', 'Solved'].map((k) => `<button data-labfilter="${k}" aria-pressed="${ui.labFilter === k}">${k === 'all' ? 'All' : k}</button>`).join('')}
        </div>
        <span style="flex:1"></span>
        <button class="btn primary" data-act="lab-add">${ICON.plus.replace('<svg', '<svg width="16" height="16"')} Add entry</button>
      </div>
      ${labs.length ? `<div class="card panel">
        <div class="lab lab-head"><span>Title</span><span class="hide-sm">Type</span><span class="hide-sm">Section</span><span class="hide-sm">Date</span><span>Status</span><span style="width:72px"></span></div>
        ${labs.map((l) => {
          const sec = course.sections.find((s) => s.id === l.sectionId);
          return `<div class="lab">
            <div style="min-width:0"><div class="t">${esc(l.title)}</div>${l.notes ? `<div class="n">${esc(l.notes.split('\n')[0])}</div>` : ''}</div>
            <span class="hide-sm"><span class="chip">${esc(l.type)}</span></span>
            <span class="cell-sm hide-sm">${sec ? esc(sec.id + ' · ' + sec.title) : '—'}</span>
            <span class="cell-sm mono hide-sm">${esc(l.date)}</span>
            <select class="field" data-labstatus="${esc(l.id)}" aria-label="Status for ${esc(l.title)}">${['Todo', 'In progress', 'Solved'].map((s) => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
            <span><button class="icon-btn" data-act="lab-edit" data-id="${esc(l.id)}" aria-label="Edit ${esc(l.title)}">${ICON.edit}</button><button class="icon-btn" data-act="lab-del" data-id="${esc(l.id)}" aria-label="Delete ${esc(l.title)}">${ICON.trash}</button></span>
          </div>`;
        }).join('')}
      </div>` : `<div class="card empty"><h3>${S.labs.length ? 'Nothing with that status' : 'No entries yet'}</h3><p>${S.labs.length ? 'Pick another filter.' : 'Add a lab, a practice run or a note to get started.'}</p></div>`}
    </div>`;
  }

  function labDialog(lab) {
    const l = lab || { title: '', sectionId: '', type: 'Lab', date: Core.dateKey(new Date()), status: 'Todo', notes: '' };
    const dlg = $('#dlg');
    dlg.innerHTML = `<form class="form" id="labForm" method="dialog">
      <h2 id="dlgTitle">${lab ? 'Edit entry' : 'New entry'}</h2>
      <label>Title<input class="field" name="title" required maxlength="200" value="${esc(l.title)}"></label>
      <div class="two">
        <label>Type<select class="field" name="type">${['Lab', 'Practice', 'Note'].map((t) => `<option ${t === l.type ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Status<select class="field" name="status">${['Todo', 'In progress', 'Solved'].map((t) => `<option ${t === l.status ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      </div>
      <div class="two">
        <label>Linked section<select class="field" name="sectionId"><option value="">None</option>${course.sections.map((s) => `<option value="${esc(s.id)}" ${s.id === l.sectionId ? 'selected' : ''}>${esc(s.id)} · ${esc(s.title)}</option>`).join('')}</select></label>
        <label>Date<input class="field" type="date" name="date" value="${esc(l.date)}"></label>
      </div>
      <label>Notes<textarea class="field" name="notes" maxlength="20000">${esc(l.notes)}</textarea></label>
      <div class="foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>
    </form>`;
    const form = $('#labForm', dlg);
    $('[data-close]', dlg).addEventListener('click', () => dlg.close());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      try {
        applySnapshot(await api.upsertLab({ id: lab && lab.id, title: f.get('title'), type: f.get('type'), status: f.get('status'), sectionId: f.get('sectionId'), date: f.get('date'), notes: f.get('notes') }));
        dlg.close();
        render(true);
      } catch (err) { fail(err); }
    });
    dlg.showModal();
    $('input[name=title]', dlg).focus();
  }

  // --------------------------------------------------------------- settings ---
  const sw = (key, label, desc, extra = '') => `<div class="row" ${extra}><div class="l"><strong>${label}</strong><span>${desc}</span></div><div class="r"><button class="switch" role="switch" data-toggle="${key}" aria-label="${label}" aria-checked="${!!S.settings[key]}"></button></div></div>`;

  function renderSettings() {
    const s = S.settings;
    $('#main').innerHTML = `<div class="page">
      <header class="page-head"><h1>Settings</h1><p class="muted">${isWeb() && S.meta.account ? 'Your progress syncs to your Google account on every device you sign in to.' : 'Your progress is stored in this browser only until you sign in.'}</p></header>
      <div class="group-title">Daily goal</div>
      <div class="card group">
        <div class="row"><div class="l"><strong>Goal type</strong><span>What counts toward your daily target.</span></div>
          <div class="r"><div class="seg" role="group" aria-label="Goal type"><button data-goaltype="lectures" aria-pressed="${s.goalType === 'lectures'}">Lectures</button><button data-goaltype="minutes" aria-pressed="${s.goalType === 'minutes'}">Minutes</button></div></div></div>
        <div class="row"><div class="l"><strong>Target per day</strong><span id="goalUnit"></span></div><div class="r"><input class="field" type="number" min="1" max="1000" data-set="goalValue" value="${s.goalValue}" aria-label="Daily goal"></div></div>
        <div class="row"><div class="l"><strong>Exam date</strong><span>Adds a countdown and the daily pace you need to the dashboard.</span></div><div class="r"><input class="field" type="date" data-set="examDate" value="${esc(s.examDate)}" aria-label="Exam date"><button class="btn sm" data-act="clear-exam">Clear</button></div></div>
      </div>

      <div class="group-title">Reminders</div>
      <div class="card group">
        ${sw('remindersEnabled', 'Reminders', 'Master switch for all notifications.')}
        <div id="remSub">
          ${sw('newDayEnabled', 'New Day notification', 'Shown at midnight, or right away on your first launch or wake-up of the day.')}
          ${sw('nudgesEnabled', 'Random nudges', 'A few friendly prompts at random times during your active hours.')}
          <div class="row"><div class="l"><strong>Nudges per day</strong><span>Skipped when your goal is met or you just finished a lecture.</span></div><div class="r"><input class="field" type="number" min="0" max="12" data-set="nudgesPerDay" value="${s.nudgesPerDay}" aria-label="Nudges per day"></div></div>
          <div class="row"><div class="l"><strong>Minimum gap</strong><span>Minutes between two nudges.</span></div><div class="r"><input class="field" type="number" min="0" max="600" step="5" data-set="minGapMinutes" value="${s.minGapMinutes}" aria-label="Minimum gap in minutes"></div></div>
          <div class="row"><div class="l"><strong>Active hours</strong><span>Nudges only arrive inside this window.</span></div><div class="r"><input class="field" type="time" data-set="activeStart" value="${s.activeStart}" aria-label="Active from"><span class="muted">to</span><input class="field" type="time" data-set="activeEnd" value="${s.activeEnd}" aria-label="Active until"></div></div>
          ${sw('recapEnabled', 'Evening recap', 'A summary of your day, with a warning if your streak is about to break.')}
          <div class="row"><div class="l"><strong>Recap time</strong><span>Shown once, within two hours of this time.</span></div><div class="r"><input class="field" type="time" data-set="recapTime" value="${s.recapTime}" aria-label="Recap time"></div></div>
        </div>
        <div class="row"><div class="l"><strong>Test and pause</strong><span id="pauseStatus"></span></div>
          <div class="r"><button class="btn" data-act="test">Send test notification</button><button class="btn" data-act="pause-hour">Pause 1h</button><button class="btn" data-act="pause-tomorrow">Until tomorrow</button><button class="btn" data-act="resume">Resume</button></div></div>
      </div>

      <div class="group-title">Sound and alerts</div>
      <div class="card group">
        ${sw('soundEnabled', 'Notification sound', 'Plays with every reminder. It is played by the app, so it does not depend on Windows notification sounds or Focus Assist.')}
        <div id="soundSub">
          <div class="row"><div class="l"><strong>Sound</strong><span>Chime is gentle, Bell is warm, Pulse is the hardest to miss.</span></div>
            <div class="r"><select class="field" data-set="soundName" aria-label="Notification sound">${[['chime', 'Chime'], ['bell', 'Bell'], ['pulse', 'Pulse']].map(([k, l]) => `<option value="${k}" ${s.soundName === k ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="btn sm" data-act="preview-sound">Preview</button></div></div>
          <div class="row"><div class="l"><strong>Volume</strong><span>Applies to reminders and in-app sounds.</span></div>
            <div class="r"><input class="range" type="range" min="0" max="100" step="5" data-set="volume" value="${s.volume}" aria-label="Volume"><span class="val" id="volLabel">${s.volume}%</span></div></div>
          ${sw('completionSound', 'Completion sounds', 'A soft tick when you finish a lecture and a rising tone for milestones.')}
        </div>
        ${isWeb() ? '' : `<div class="row"><div class="l"><strong>Reminder style</strong><span>Card is a bottom-right popup with buttons: Start session, Snooze, Mark as done. Native uses a Windows toast.</span></div>
          <div class="r"><div class="seg" role="group" aria-label="Reminder style">${[['card', 'Card'], ['native', 'Native'], ['both', 'Both']].map(([k, l]) => `<button data-style="${k}" aria-pressed="${s.notifyStyle === k}">${l}</button>`).join('')}</div></div></div>`}
      </div>

      ${isWeb() ? webSettingsHtml() : ''}
      <div class="group-title">General</div>
      <div class="card group">
        ${isWeb() ? '' : sw('launchAtStartup', 'Launch at startup', S.meta.packaged ? 'Starts minimized to the system tray when you sign in.' : 'Takes effect in the installed app, not in development mode.')}
        <div class="row"><div class="l"><strong>Theme</strong><span>System follows your device setting.</span></div>
          <div class="r"><div class="seg" role="group" aria-label="Theme">${['light', 'dark', 'system'].map((t) => `<button data-theme="${t}" aria-pressed="${s.theme === t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div></div></div>
      </div>

      <div class="group-title">Data</div>
      <div class="card group">
        <div class="row"><div class="l"><strong>Progress</strong><span>Export a backup or restore one. Importing replaces current progress.</span></div><div class="r"><button class="btn" data-act="export">Export progress</button><button class="btn" data-act="import-progress">Import progress</button></div></div>
        <div class="row"><div class="l"><strong>Course file</strong><span>Import a new course JSON in the same schema. Your progress is kept.</span></div><div class="r"><button class="btn" data-act="import-course">Import course</button><button class="btn" data-act="reset-course">Use bundled course</button></div></div>
        ${isWeb() ? '' : `<div class="row"><div class="l"><strong>Data folder</strong><span class="path">${esc(S.meta.dataDir)}</span></div><div class="r"><button class="btn" data-act="open-folder">Open folder</button></div></div>`}
      </div>
      <p class="muted" style="font-size:12px">eMAPT Tracker ${esc(S.meta.version)}</p>
    </div>`;
    syncSettings();
  }

  const ago = (ms) => { const d = Math.max(0, Date.now() - ms); if (d < 45e3) return 'just now'; if (d < 3.6e6) return `${Math.round(d / 6e4)} min ago`; if (d < 864e5) return `${Math.round(d / 3.6e6)} h ago`; return new Date(ms).toLocaleDateString(); };
  const avatar = (m) => m.accountPhoto
    ? `<img class="avatar" src="${esc(m.accountPhoto)}" alt="" referrerpolicy="no-referrer">`
    : `<span class="avatar ph">${esc(((m.accountName || m.account || '?')[0] || '?').toUpperCase())}</span>`;
  const isWeb = () => !!(S && S.meta && S.meta.platform === 'web');
  function webSettingsHtml() {
    const m = S.meta;
    const cls = m.sync === 'synced' ? 'ok' : m.sync === 'local' ? 'warn' : m.sync === 'offline' ? 'warn' : '';
    const label = { synced: 'Synced', syncing: 'Syncing…', offline: 'Offline, will sync when back online', local: 'This browser only (not signed in)' }[m.sync] || '';
    const perm = m.notifPermission;
    return `<div class="group-title">Account and this device</div>
      <div class="card group">
        <div class="row acct"><div class="l acct-l">${avatar(m)}<div><strong>${m.account ? esc(m.accountName || m.account) : 'Not signed in'}</strong>${m.accountName && m.account ? `<span>${esc(m.account)}</span>` : ''}<span class="badge-sync ${cls}"><i></i>${label}${m.lastSyncAt && m.sync === 'synced' ? ` · ${ago(m.lastSyncAt)}` : ''}</span>${m.syncError && m.sync === 'offline' ? `<span class="err-line">${esc(m.syncError)}</span>` : ''}</div></div>
          <div class="r">${m.account ? '<button class="btn" data-act="web-sync">Sync now</button><button class="btn" data-act="web-signout">Sign out</button>' : (m.cloudConfigured ? '<button class="btn primary" data-act="web-signin">Sign in with Google</button>' : '')}</div></div>
        ${m.cloudConfigured ? '' : '<div class="row"><div class="l"><strong>Cloud sync is not set up</strong><span>Add your Firebase config to web/firebase-config.js and rebuild (see README). Until then your progress lives in this browser only.</span></div></div>'}
        <div class="row"><div class="l"><strong>Remind me on this device</strong><span>Turn off on devices where you do not want pop-ups, for example your work PC. Reminders only run while this page is open.</span></div><div class="r"><button class="switch" role="switch" data-act="web-reminders" aria-label="Remind me on this device" aria-checked="${!!m.remindersHere}"></button></div></div>
        <div class="row"><div class="l"><strong>System notifications</strong><span>${perm === 'granted' ? 'Allowed. Reminders also appear as system notifications when this tab is in the background.' : perm === 'denied' ? 'Blocked in your browser settings. In-page reminders still work.' : perm === 'unsupported' ? 'Not supported by this browser. In-page reminders still work.' : 'Not enabled yet.'}</span></div><div class="r">${perm === 'default' ? '<button class="btn" data-act="web-notif">Enable</button>' : ''}</div></div>
        ${m.canInstall ? '<div class="row"><div class="l"><strong>Install as an app</strong><span>Opens in its own window and works offline.</span></div><div class="r"><button class="btn" data-act="web-install">Install</button></div></div>' : ''}
      </div>`;
  }

  function syncSettings() {
    const main = $('#main');
    if (!$('#remSub', main)) return;
    const s = S.settings;
    main.querySelectorAll('[data-toggle]').forEach((b) => b.setAttribute('aria-checked', String(!!s[b.dataset.toggle])));
    main.querySelectorAll('[data-set]').forEach((i) => { if (document.activeElement !== i) i.value = s[i.dataset.set]; });
    main.querySelectorAll('[data-goaltype]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.goaltype === s.goalType)));
    main.querySelectorAll('[data-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === s.theme)));
    main.querySelectorAll('[data-style]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.style === s.notifyStyle)));
    const ss = $('#soundSub', main);
    if (ss) { ss.classList.toggle('off', !s.soundEnabled); ss.querySelectorAll('input,select,button').forEach((el) => { el.disabled = !s.soundEnabled; }); }
    const vl = $('#volLabel', main); if (vl) vl.textContent = s.volume + '%';
    $('#goalUnit').textContent = s.goalType === 'minutes' ? 'Minutes of lectures completed each day.' : 'Lectures completed each day.';
    $('#remSub').classList.toggle('off', !s.remindersEnabled);
    $('#remSub').querySelectorAll('input,button').forEach((el) => { el.disabled = !s.remindersEnabled; });
    const paused = S.ui.pausedUntil > Date.now();
    $('#pauseStatus').textContent = paused
      ? `Paused until ${new Date(S.ui.pausedUntil).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.`
      : 'Send a sample nudge, or silence reminders for a while.';
    const resume = $('[data-act=resume]', main);
    if (resume) resume.hidden = !paused;
  }

  async function saveSettings(patch) {
    try {
      const snap = await api.updateSettings(patch);
      applySnapshot(snap);
      render(false);
      renderNav();
    } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------ interaction ---
  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button, [data-id].lec');
    if (!t) return;
    const ds = t.dataset;
    try {
      if (ds.view) return go(ds.view);
      if (t.classList.contains('lec')) return toggle(ds.id);
      if (ds.sec !== undefined) {
        if (ui.query.trim()) return;
        if (ui.collapsed.has(ds.sec)) ui.collapsed.delete(ds.sec); else ui.collapsed.add(ds.sec);
        saveCollapsed();
        return renderCourseList();
      }
      if (ds.filter) { ui.filter = ds.filter; $('#main').querySelectorAll('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b === t))); return renderCourseList(); }
      if (ds.track && !ds.act) { ui.track = ds.track; ui.tFilter = 'all'; ui.tQuery = ''; ui.tDiff = 'all'; return renderTracks(); }
      if (ds.tfilter) { ui.tFilter = ds.tfilter; $('#main').querySelectorAll('[data-tfilter]').forEach((b) => b.setAttribute('aria-pressed', String(b === t))); return renderTrackList(); }
      if (ds.labfilter) { ui.labFilter = ds.labfilter; return renderLabs(); }
      if (ds.goaltype) return saveSettings({ goalType: ds.goaltype });
      if (ds.theme) return saveSettings({ theme: ds.theme });
      if (ds.style) return saveSettings({ notifyStyle: ds.style });
      if (ds.toggle) return saveSettings({ [ds.toggle]: !S.settings[ds.toggle] });
      switch (ds.act) {
        case 'onboard': applySnapshot(await api.markOnboarded()); return render(true);
        case 'onboard-settings': applySnapshot(await api.markOnboarded()); return go('settings');
        case 'done-next': return toggle(ds.id, true);
        case 'focus-start': applySnapshot(await api.startFocus(ds.id)); return render(false);
        case 'focus-stop': applySnapshot(await api.stopFocus()); return render(false);
        case 'goto-settings': return go('settings');
        case 'apply-goal': { const pc = derive().pace; if (pc.status === 'ok') { await saveSettings({ goalType: 'lectures', goalValue: pc.lecturesPerDay }); toast(`Daily goal set to ${pc.lecturesPerDay} lecture${pc.lecturesPerDay === 1 ? '' : 's'}.`); } return; }
        case 'clear-exam': return saveSettings({ examDate: '' });
        case 'preview-sound': return api.previewSound(S.settings.soundName, S.settings.volume);
        case 'show-next': {
          ui.query = ''; ui.filter = 'all';
          const secId = Core.lectureIndex(course).get(ds.id).sectionId;
          ui.collapsed.delete(secId);
          go('course');
          const el = $(`[data-id="${CSS.escape(ds.id)}"]`);
          if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); }
          return;
        }
        case 'collapse-all': course.sections.forEach((s) => ui.collapsed.add(s.id)); saveCollapsed(); return renderCourseList();
        case 'expand-all': ui.collapsed.clear(); saveCollapsed(); return renderCourseList();
        case 'note': {
          if (ui.openNotes.has(ds.id)) ui.openNotes.delete(ds.id); else ui.openNotes.add(ds.id);
          renderCourseList();
          const inp = $(`[data-note="${CSS.escape(ds.id)}"]`);
          if (inp) inp.focus();
          return;
        }
        case 'goto-track': ui.track = ds.track; ui.tFilter = 'all'; ui.tQuery = ''; ui.tDiff = 'all'; return go('tracks');
        case 'track-done': { const e = tState(ui.track, ds.item); return setTrackStatus(ui.track, ds.item, e.status === 'done' ? 'todo' : 'done'); }
        case 'track-note': {
          const k = `${ui.track}:${ds.item}`;
          if (ui.tNotes.has(k)) ui.tNotes.delete(k); else ui.tNotes.add(k);
          renderTrackList();
          const inp = $(`[data-tracknote="${CSS.escape(ds.item)}"]`);
          if (inp) inp.focus();
          return;
        }
        case 'track-open': return api.openExternal(ds.url);
        case 'track-add': return trackDialog();
        case 'track-del':
          if (t.dataset.confirm) { applySnapshot(await api.deleteTrackItem(ui.track, ds.item)); return renderTrackList(); }
          t.dataset.confirm = '1'; t.style.color = '#b42318';
          toast('Click delete again to confirm.', { timeout: 3000 });
          return setTimeout(() => { delete t.dataset.confirm; t.style.color = ''; }, 3000);
        case 'lab-add': return labDialog(null);
        case 'lab-edit': return labDialog(S.labs.find((l) => l.id === ds.id));
        case 'lab-del':
          if (t.dataset.confirm) { applySnapshot(await api.deleteLab(ds.id)); return renderLabs(); }
          t.dataset.confirm = '1'; t.setAttribute('aria-label', 'Confirm delete'); t.style.color = '#b42318';
          toast('Click delete again to confirm.', { timeout: 3000 });
          return setTimeout(() => { delete t.dataset.confirm; t.style.color = ''; }, 3000);
        case 'test': { const msg = await api.sendTestNotification(); return toast('Test notification sent: ' + msg, { timeout: 4000 }); }
        case 'pause-hour': applySnapshot(await api.pauseReminders('hour')); return render(false);
        case 'pause-tomorrow': applySnapshot(await api.pauseReminders('tomorrow')); return render(false);
        case 'resume': applySnapshot(await api.pauseReminders('resume')); return render(false);
        case 'export': { const r = await api.exportProgress(); if (!r.canceled) toast('Progress exported.'); return; }
        case 'import-progress': {
          if (!confirm('Importing replaces your current progress, labs and settings. Continue?')) return;
          const r = await api.importProgress();
          if (!r.canceled) { applySnapshot(r.snapshot); render(true); toast('Progress imported.'); }
          return;
        }
        case 'import-course': {
          const r = await api.importCourse();
          if (!r.canceled) {
            applySnapshot(r.snapshot);
            const o = r.summary.orphaned;
            toast(`Course imported: ${r.summary.lectures} lectures in ${r.summary.sections} sections.${o ? ` ${o} saved completion${o === 1 ? '' : 's'} no longer match a lecture.` : ''}`, { timeout: 9000 });
            render(true);
          }
          return;
        }
        case 'reset-course':
          if (!confirm('Switch back to the bundled course data? Your progress is kept.')) return;
          applySnapshot(await api.resetCourse()); render(true); return toast('Bundled course restored.');
        case 'open-folder': return api.openDataFolder();
        case 'web-sync': toast('Syncing…'); applySnapshot(await api.web.syncNow()); render(false); return toast(S.meta.sync === 'synced' ? 'Everything is synced.' : 'Could not reach the cloud. Your changes are safe on this device and will sync later.');
        case 'web-signout': if (!confirm('Sign out? Your data stays in the cloud and on this device until you clear browser data.')) return; return api.web.signOut();
        case 'web-signin': return api.web.signIn();
        case 'web-reminders': applySnapshot(await api.web.setRemindersHere(!S.meta.remindersHere)); render(false); return;
        case 'web-notif': applySnapshot(await api.web.enableNotifications()); render(false); return;
        case 'web-install': return api.web.install();
        default:
      }
    } catch (e) { fail(e); }
  });

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.dataset && t.dataset.set === 'volume') { const vl = $('#volLabel'); if (vl) vl.textContent = t.value + '%'; return; }
    if (t.id === 'tq') { ui.tQuery = t.value; renderTrackList(); const q = $('#tq'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } return; }
    if (t.dataset && t.dataset.tracknote !== undefined) {
      const id = t.dataset.tracknote; const tid = ui.track;
      const cur = tState(tid, id);
      S.trackState[tid] = S.trackState[tid] || {};
      if (t.value || cur.status !== 'todo') S.trackState[tid][id] = { ...cur, ...(t.value ? { note: t.value } : {}), ...(!t.value ? { note: undefined } : {}) }; else delete S.trackState[tid][id];
      const btn = $(`.note-btn[data-item="${CSS.escape(id)}"]`);
      if (btn) btn.classList.toggle('has', !!t.value);
      clearTimeout(t._timer);
      t._timer = setTimeout(() => api.setTrackItem(tid, id, { note: t.value }).catch(fail), 250);
      return;
    }
    if (t.id === 'q') { ui.query = t.value; renderCourseList(); return; }
    if (t.dataset && t.dataset.note) {
      const id = t.dataset.note;
      if (t.value) S.notes[id] = t.value; else delete S.notes[id];
      const btn = $(`.note-btn[data-id="${CSS.escape(id)}"]`);
      if (btn) btn.classList.toggle('has', !!t.value);
      clearTimeout(t._timer);
      t._timer = setTimeout(() => api.setNote(id, t.value).catch(fail), 250);
    }
  });

  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.dataset && t.dataset.set) {
      const numeric = t.type === 'number' || t.type === 'range';
      const v = numeric ? Number(t.value) : t.value;
      if (numeric && t.value === '') return syncSettings();
      const key = t.dataset.set;
      return saveSettings({ [key]: v }).then(() => { if (key === 'soundName' || key === 'volume') api.previewSound(S.settings.soundName, S.settings.volume).catch(() => {}); });
    }
    if (t.id === 'tdiff') { ui.tDiff = t.value; return renderTrackList(); }
    if (t.dataset && t.dataset.trackstatus !== undefined) return setTrackStatus(ui.track, t.dataset.trackstatus, t.value);
    if (t.dataset && t.dataset.trackpct !== undefined) {
      const id = t.dataset.trackpct;
      return api.setTrackItem(ui.track, id, { pct: Number(t.value) || 0 }).then((snap) => { applySnapshot(snap); renderTrackList(); }).catch(fail);
    }
    if (t.dataset && t.dataset.labstatus) {
      const lab = S.labs.find((l) => l.id === t.dataset.labstatus);
      if (lab) api.upsertLab({ ...lab, status: t.value }).then((snap) => { applySnapshot(snap); renderLabs(); }).catch(fail);
    }
  });

  document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (t.matches && t.matches('input, textarea, select')) {
      if (t.dataset.note && (ev.key === 'Escape' || ev.key === 'Enter')) {
        ev.preventDefault();
        const id = t.dataset.note;
        if (!t.value) ui.openNotes.delete(id);
        renderCourseList();
        const row = $(`.lec[data-id="${CSS.escape(id)}"]`);
        if (row) row.focus();
      }
      return;
    }
    const list = $('#list');
    if (!list || !list.contains(t) || !t.hasAttribute('data-nav')) return;
    const navs = [...list.querySelectorAll('[data-nav]')];
    const i = navs.indexOf(t);
    const move = (n) => {
      const el = navs[Math.max(0, Math.min(navs.length - 1, n))];
      navs.forEach((x) => x.setAttribute('tabindex', '-1'));
      el.setAttribute('tabindex', '0');
      el.focus();
      el.scrollIntoView({ block: 'nearest' });
    };
    switch (ev.key) {
      case 'ArrowDown': ev.preventDefault(); return move(i + 1);
      case 'ArrowUp': ev.preventDefault(); return move(i - 1);
      case 'Home': ev.preventDefault(); return move(0);
      case 'End': ev.preventDefault(); return move(navs.length - 1);
      case ' ':
        if (t.classList.contains('lec')) { ev.preventDefault(); toggle(t.dataset.id); }
        return;
      case 'Enter':
        if (t.classList.contains('lec')) {
          ev.preventDefault();
          const id = t.dataset.id;
          if (ui.openNotes.has(id)) ui.openNotes.delete(id); else ui.openNotes.add(id);
          renderCourseList();
          const inp = $(`[data-note="${CSS.escape(id)}"]`);
          if (inp) inp.focus();
        }
        return;
      case 'ArrowRight':
      case 'ArrowLeft':
        if (t.dataset.sec !== undefined) {
          const open = t.getAttribute('aria-expanded') === 'true';
          if ((ev.key === 'ArrowRight') === open || ui.query.trim()) return;
          t.click();
        }
        return;
      default:
    }
  });

  // -------------------------------------------------------------- lifecycle ---
  function checkDateChange() {
    const k = Core.dateKey(new Date());
    if (k !== lastDateKey) {
      lastDateKey = k;
      if (S && (view === 'dashboard' || view === 'course')) render(false);
    }
  }

  async function init() {
    renderNav();
    try {
      const snap = await api.getState();
      applySnapshot(snap);
      (snap.notices || []).forEach((n) => toast(n, { timeout: 12000 }));
    } catch (e) {
      $('#main').innerHTML = `<div class="page"><div class="card empty"><h3>Could not load data</h3><p>${esc(e.message)}</p></div></div>`;
      return;
    }
    render(true);
    api.onStateChanged((snap) => { applySnapshot(snap); render(false); });
    api.onNavigate((v) => go(v));
    setInterval(checkDateChange, 30000);
    setInterval(() => {
      const el = $('#focusClock');
      if (el && S.ui.focus) el.textContent = fmtClock(S.ui.focus.endsAt - Date.now());
    }, 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { checkDateChange(); if (view === 'dashboard') render(false); } });
  }
  init();
})();
