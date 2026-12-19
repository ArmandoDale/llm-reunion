// LLM Reunion: state rebuilt from events, side panels, and live stream from the local server.
'use strict';
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const COLORS = {
    you: '#a7f070', claude: '#ef7d57', hydrogen: '#73eff7', neon: '#ff5fd2', carbon: '#94b0c2',
    orchestrator: '#ffcd75', opus: '#f4a261', sonnet: '#e9c46a', sub: '#ffcd75', other: '#41a6f6',
  };
  const ROBOT = new Set(['hydrogen', 'neon', 'carbon', 'orchestrator']);
  const colorOf = (f) => COLORS[f] || COLORS.other;

  const S = {
    agents: new Map(),      // name → { name, family, delegations: [id], last }
    delegations: new Map(), // id → delegation
    chat: [],
    byToolUse: new Map(),   // Claude tool_use_id → chat entry
    events: [],
    seq: 0,
    live: false,
    claude: { status: 'idle', tool: '', since: 0 },
    you: { last: 0, text: '' },
    lastAgentTool: null,
    sel: null,
    usage: null,
    limit: 400,
  };

  const ts = (ev) => Date.parse(ev.t) || Date.now();
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const fmtDuration = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(r).padStart(2, '0');
  };
  const fmtTokens = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n || 0));
  const short = (s, n = 120) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  const asText = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

  function toolSummary(name, input) {
    if (!input || typeof input !== 'object') return '';
    const base = (p) => String(p || '').split(/[\\/]/).pop();
    switch (name) {
      case 'Bash': case 'PowerShell': return input.command || '';
      case 'Read': case 'Write': case 'Edit': case 'NotebookEdit': return base(input.file_path || input.notebook_path);
      case 'Grep': return `${input.pattern || ''}${input.path ? ' in ' + base(input.path) : ''}`;
      case 'Glob': return input.pattern || '';
      case 'WebSearch': return input.query || '';
      case 'WebFetch': return input.url || '';
      case 'Agent': case 'Task': return input.description || input.prompt || '';
      case 'Skill': return input.skill || '';
      default: return short(JSON.stringify(input), 90);
    }
  }

  function toolLabel(name, input) {
    if ((name === 'Bash' || name === 'PowerShell') && /delegate\.mjs/.test(input?.command || '')) return 'DELEGATE';
    return String(name || '').replace(/^mcp__[^_]+__/, '').slice(0, 14);
  }

  // ---- Applying events ---------------------------------------------------------------------------
  function getAgent(name, family) {
    let a = S.agents.get(name);
    if (!a) { a = { name, family, delegations: [], last: 0 }; S.agents.set(name, a); }
    a.family = family || a.family;
    return a;
  }

  function newDelegation(ev, data) {
    const d = {
      id: data.id, agent: data.agent, family: data.family, model: data.model || '', effort: data.effort || null,
      folder: data.folder || '', title: data.title || '', text: data.text || '', prompt: data.prompt || '',
      mode: data.mode || '', started: ts(ev), ended: null, status: 'working', steps: [], active: null,
      tokens: 0, answer: null, outcome: null, conv: data.continues || null, stderr: '', continues: data.continues || null,
    };
    S.delegations.set(d.id, d);
    const a = getAgent(d.agent, d.family);
    a.delegations.push(d.id);
    a.last = d.started;
    return d;
  }

  function apply(ev) {
    S.events.push(ev);
    if (S.events.length > 5000) S.events.shift();
    const t = ts(ev);

    if (ev.source === 'delegate') {
      let d = S.delegations.get(ev.id);
      if (ev.type === 'task') {
        d = newDelegation(ev, ev);
        S.chat.push({ k: 'task', t, id: d.id });
        if (S.live) setTimeout(() => window.Scene.send('claude', d.agent, colorOf(d.family)), 30);
        return;
      }
      if (!d) return;
      const a = S.agents.get(d.agent);
      if (a) a.last = t;
      switch (ev.type) {
        case 'start': d.conv = ev.conversation_id || d.conv; break;
        case 'step':
          d.steps.push({ ...ev, ms: t });
          if (ev.kind === 'tool') {
            d.active = ev.status === 'ACTIVE' ? { name: ev.tool, params: ev.params, since: t } : null;
            if (ev.status !== 'ACTIVE') S.chat.push({ k: 'step', t, id: d.id, step: ev });
          }
          if (ev.usage?.total_tokens && !d.answer) d.tokens += ev.usage.total_tokens;
          break;
        case 'text': S.chat.push({ k: 'thought', t, id: d.id, text: ev.text }); break;
        case 'answer':
          d.answer = ev;
          if (ev.usage?.total_tokens) d.tokens = ev.usage.total_tokens;
          S.chat.push({ k: 'answer', t, id: d.id });
          break;
        case 'stderr': d.stderr += ev.text || ''; break;
        case 'end':
          d.ended = t; d.active = null; d.outcome = ev;
          d.conv = ev.conversation_id || d.conv;
          d.status = ev.status === 'SUCCESS' ? 'done' : ev.status === 'CANCELLED' ? 'cancelled' : ev.status === 'BLOCKED' ? 'blocked' : 'error';
          if (!d.answer) S.chat.push({ k: 'answer', t, id: d.id });
          if (S.live) window.Scene.send(d.agent, 'claude', colorOf(d.family));
          break;
      }
      return;
    }

    if (ev.source === 'claude') {
      // Tools run by a Claude subagent belong to that subagent, not to Claude.
      const sub = ev.agent_id && S.delegations.get('sub:' + ev.agent_id);
      switch (ev.type) {
        case 'UserPromptSubmit':
          S.you.last = t; S.you.text = short(ev.prompt, 14);
          S.claude.status = 'thinking'; S.claude.since = t; S.claude.tool = '';
          S.chat.push({ k: 'you', t, text: ev.prompt || '' });
          if (S.live) window.Scene.send('you', 'claude', COLORS.you);
          break;
        case 'PreToolUse': {
          if (sub && sub.status === 'working') {
            sub.active = { name: ev.tool, params: ev.input, since: t };
            sub.steps.push({ kind: 'tool', status: 'ACTIVE', tool: ev.tool, params: ev.input, ms: t, tool_use_id: ev.tool_use_id });
            break;
          }
          if (S.claude.status === 'idle' || S.claude.status === 'permission') S.claude.since = S.claude.since || t;
          S.claude.status = 'working';
          S.claude.tool = toolLabel(ev.tool, ev.input);
          if (ev.tool === 'Agent' || ev.tool === 'Task') S.lastAgentTool = ev;
          const entry = { k: 'tool', t, ev, outcome: null };
          S.chat.push(entry);
          if (ev.tool_use_id) S.byToolUse.set(ev.tool_use_id, entry);
          break;
        }
        case 'PostToolUse': case 'PostToolUseFailure': {
          if (sub && sub.status === 'working') {
            sub.active = null;
            const p = { kind: 'tool', status: ev.type === 'PostToolUse' ? 'DONE' : 'ERROR', tool: ev.tool, params: ev.input, output: ev.output ?? ev.error, ms: t };
            sub.steps.push(p);
            S.chat.push({ k: 'step', t, id: sub.id, step: p });
            break;
          }
          const entry = ev.tool_use_id && S.byToolUse.get(ev.tool_use_id);
          if (entry) { entry.outcome = ev; entry.ended = t; }
          if (S.claude.status === 'working') { S.claude.status = 'thinking'; S.claude.tool = ''; }
          break;
        }
        case 'PermissionRequest':
          S.claude.status = 'permission';
          S.chat.push({ k: 'system', t, text: `Claude is waiting for permission to run ${ev.tool || 'a tool'}: ${short(toolSummary(ev.tool, ev.input), 160)}`, warn: true });
          break;
        case 'Notification':
          S.chat.push({ k: 'system', t, text: `Notice: ${ev.message || ev.kind || ''}`, warn: true });
          break;
        case 'Stop':
          S.claude.status = 'idle'; S.claude.tool = ''; S.claude.since = 0;
          break;
        case 'Answer':
          S.chat.push({ k: 'claude', t, text: ev.text || '' });
          break;
        case 'SubagentStart': {
          const pre = S.lastAgentTool;
          const name = `${String(ev.agent || 'sub').slice(0, 10)}-${String(ev.agent_id || '').slice(0, 4)}`;
          const d = newDelegation(ev, {
            id: 'sub:' + ev.agent_id, agent: name, family: 'sub', model: 'Claude subagent: ' + (ev.agent || ''),
            title: pre?.input?.description || ev.agent || 'subagent', text: pre?.input?.prompt || '', folder: ev.cwd || '',
          });
          S.lastAgentTool = null;
          S.chat.push({ k: 'task', t, id: d.id });
          if (S.live) setTimeout(() => window.Scene.send('claude', d.agent, COLORS.sub), 30);
          break;
        }
        case 'SubagentStop': {
          const d = S.delegations.get('sub:' + ev.agent_id);
          if (!d) break;
          d.ended = t; d.status = 'done'; d.active = null;
          d.answer = { text: ev.last_message || '', status: 'SUCCESS' };
          S.chat.push({ k: 'answer', t, id: d.id });
          if (S.live) window.Scene.send(d.agent, 'claude', COLORS.sub);
          break;
        }
        case 'SessionStart':
          S.chat.push({ k: 'system', t, text: `New Claude Code session (${ev.origin || 'start'}) in ${ev.cwd || '?'}` });
          break;
        case 'SessionEnd':
          S.chat.push({ k: 'system', t, text: `Claude Code session closed${ev.reason ? ' (' + ev.reason + ')' : ''}` });
          S.claude.status = 'idle'; S.claude.since = 0;
          break;
        case 'PreCompact':
          S.chat.push({ k: 'system', t, text: `Claude is compacting context (${ev.trigger || ''})` });
          break;
        case 'PostCompact':
          S.chat.push({ k: 'system', t, text: 'Context compacted' });
          break;
      }
      return;
    }

    if (ev.source === 'llm-reunion' && ev.type === 'started') S.chat.push({ k: 'system', t, text: 'LLM Reunion started' });
  }

  // ---- State for the pixel scene -----------------------------------------------------------------
  function agentState(a) {
    const d = S.delegations.get(a.delegations[a.delegations.length - 1]);
    const tool = d?.active ? toolLabel(d.active.name, d.active.params) : '';
    return {
      name: a.name, family: a.family, color: colorOf(a.family), robot: ROBOT.has(a.family),
      status: d?.status || 'done', tool, started: d?.started, ended: d?.ended, last: a.last, delegation: d, count: a.delegations.length,
    };
  }

  function sortedAgents() {
    return [...S.agents.values()].map(agentState)
      .sort((x, y) => (y.status === 'working') - (x.status === 'working') || y.last - x.last);
  }

  function sceneState() {
    return {
      you: { active: Date.now() - S.you.last < 4000, text: S.you.text },
      claude: S.claude,
      agents: sortedAgents(),
    };
  }

  // ---- Panels ------------------------------------------------------------------------------------
  function renderTeam() {
    const ag = sortedAgents();
    const c = S.claude;
    const claudeStatus = { working: 'working', thinking: 'thinking', permission: 'waiting for OK', idle: 'idle' }[c.status];
    let html = `<div class="agent" style="--c:${COLORS.claude}">
      <span class="swatch"></span><span class="name">Claude · lead</span><span class="time">${c.since ? fmtDuration(Date.now() - c.since) : '--:--'}</span>
      <span class="sub"><span class="badge st-${c.status}">${claudeStatus}</span> ${esc(c.tool || '')}</span></div>`;
    if (!ag.length) html += '<p class="empty">No agents yet. They will appear here on the first delegation.</p>';
    for (const a of ag) {
      const d = a.delegation;
      const duration = d ? (d.ended || Date.now()) - d.started : 0;
      const label = { working: 'working', done: 'done', error: 'error', cancelled: 'cancelled', blocked: 'blocked' }[a.status] || a.status;
      const what = a.status === 'working' ? (a.tool ? `using ${a.tool}` : 'thinking…') : short(d?.title, 60);
      html += `<div class="agent ${S.sel === d?.id ? 'selected' : ''}" data-id="${esc(d?.id)}" style="--c:${a.color}">
        <span class="swatch"></span><span class="name">${esc(a.name)}</span><span class="time">${fmtDuration(duration)}</span>
        <span class="sub"><span class="badge st-${a.status}">${label}</span> ${esc(d?.model || '')}</span>
        <span class="sub">${esc(what)} · ${fmtTokens(d?.tokens)} tokens · ${a.count} ${a.count === 1 ? 'delegation' : 'delegations'}</span></div>`;
    }
    $('#team').innerHTML = html;

    const today = new Date().toDateString();
    const todayDelegations = [...S.delegations.values()].filter((d) => !d.id.startsWith('sub:') && new Date(d.started).toDateString() === today);
    $('#n-active').textContent = ag.filter((a) => a.status === 'working').length;
    $('#n-delegations').textContent = todayDelegations.length;
    $('#n-tokens').textContent = fmtTokens(todayDelegations.reduce((s, d) => s + (d.tokens || 0), 0));
  }

  function renderLimits() {
    const u = S.usage;
    if (!u) return;
    if (!u.rows?.length) { $('#limits').innerHTML = `<p class="empty">Could not read limits: ${esc(u.error || '')}</p>`; return; }
    const itemNames = { 'Weekly Limit Remaining': 'weekly', 'Five Hour Limit Remaining': 'every 5 hours' };
    const groupNames = { 'Gemini Models': 'Gemini', 'Claude and GPT models': 'Claude & GPT (via agy)' };
    $('#limits').innerHTML = u.rows.map((r) => {
      const cl = r.remaining < 20 ? 'low' : r.remaining < 50 ? 'med' : '';
      const reset = r.reset ? `resets ${new Date(r.reset).toLocaleString('en-GB', { weekday: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })}` : '';
      return `<div class="limit"><div class="row"><span>${esc(groupNames[r.group] || r.group)} · ${esc(itemNames[r.item] || r.item)}</span><span>${r.remaining}%</span></div>
        <div class="limit-bar"><i class="${cl}" style="width:${Math.max(0, Math.min(100, r.remaining))}%"></i></div>
        <div class="row"><span>${esc(reset)}</span></div></div>`;
    }).join('') + `<p class="empty">updated at ${fmtTime(u.at)}</p>`;
  }

  function visibleEntries() {
    const steps = $('#f-steps').checked, claude = $('#f-claude').checked;
    return S.chat.filter((v) => {
      if (v.k === 'step') return steps;
      if (v.k === 'tool') return claude;
      if (v.k === 'thought') {
        if (!steps) return false;
        const d = S.delegations.get(v.id);
        return !(d?.answer?.text && d.answer.text.trim() === String(v.text).trim());
      }
      return true;
    });
  }

  function entryHtml(v) {
    const d = v.id && S.delegations.get(v.id);
    const col = d ? colorOf(d.family) : COLORS.claude;
    switch (v.k) {
      case 'you':
        return `<div class="msg you" style="--c:${COLORS.you};--c2:${COLORS.claude}"><div class="head"><span class="who">YOU</span><span class="arrow">→</span><span class="to">CLAUDE</span><time>${fmtTime(v.t)}</time></div><div class="body">${esc(v.text)}</div></div>`;
      case 'claude':
        return `<div class="msg" style="--c:${COLORS.claude};--c2:${COLORS.you}"><div class="head"><span class="who">CLAUDE</span><span class="arrow">→</span><span class="to">YOU</span><time>${fmtTime(v.t)}</time></div><div class="body">${esc(v.text)}</div></div>`;
      case 'task':
        return `<div class="msg" data-id="${esc(d.id)}" style="--c:${COLORS.claude};--c2:${col}"><div class="head"><span class="who">CLAUDE</span><span class="arrow">→</span><span class="to">${esc(d.agent)}</span><span>${esc(d.model)}</span><time>${fmtTime(v.t)}</time></div>
          <div class="body">${esc(d.text || d.title)}</div><div class="foot">${d.continues ? 'follow-up · ' : ''}${esc(d.folder)}${d.mode ? ' · mode ' + esc(d.mode) : ''}</div></div>`;
      case 'answer': {
        const r = d.answer;
        const ok = !['error', 'cancelled', 'blocked'].includes(d.status);
        const duration = d.ended ? fmtDuration(d.ended - d.started) : r?.duration ? fmtDuration(r.duration * 1000) : '';
        const diff = d.outcome?.diffstat ? `<pre>${esc(d.outcome.diffstat)}</pre>` : '';
        const newFiles = d.outcome?.new_files ? `<pre>new files:\n${esc(Array.isArray(d.outcome.new_files) ? d.outcome.new_files.join('\n') : d.outcome.new_files)}</pre>` : '';
        const body = r?.text || (d.stderr ? 'error:\n' + d.stderr.slice(-1500) : '(no answer)');
        return `<div class="msg ${ok ? '' : 'error'}" data-id="${esc(d.id)}" style="--c:${col};--c2:${COLORS.claude}"><div class="head"><span class="who">${esc(d.agent)}</span><span class="arrow">→</span><span class="to">CLAUDE</span><span>${esc(d.outcome?.status || r?.status || '')}</span><time>${fmtTime(v.t)}</time></div>
          <div class="body">${esc(body)}</div>${diff}${newFiles}<div class="foot">duration ${duration} · ${fmtTokens(d.tokens)} tokens · ${d.steps.filter((p) => p.kind === 'tool' && p.status !== 'ACTIVE').length} tools used</div></div>`;
      }
      case 'thought':
        return `<div class="msg thought" data-id="${esc(d.id)}" style="--c:${col}"><div class="head"><span class="who">${esc(d.agent)}</span><span>thinking aloud</span><time>${fmtTime(v.t)}</time></div><div class="body">${esc(v.text)}</div></div>`;
      case 'step': {
        const p = v.step;
        const params = p.params ? short(Object.values(p.params).map((x) => (typeof x === 'string' ? x.split(/[\\/]/).pop() : JSON.stringify(x))).join(' '), 110) : '';
        return `<div class="step-row ${p.status === 'ERROR' ? 'failed' : ''}" data-id="${esc(d.id)}" style="--c:${col}"><span class="who">▸ ${esc(d.agent)}</span><span class="what">${esc(p.tool || p.kind)} ${esc(params)}${p.output ? ' → ' + esc(short(asText(p.output), 60)) : ''}${p.error ? ' ✗ ' + esc(short(p.error, 80)) : ''}</span><span class="dur">${p.duration != null ? p.duration.toFixed(2) + 's' : ''}</span><time>${fmtTime(v.t)}</time></div>`;
      }
      case 'tool': {
        const ev = v.ev;
        const failed = v.outcome?.type === 'PostToolUseFailure';
        const dur = v.ended ? ((v.ended - v.t) / 1000).toFixed(1) + 's' : '…';
        const out = v.outcome ? asText(v.outcome.output ?? v.outcome.error ?? '') : '(running)';
        return `<details class="tool"><summary><div class="step-row ${failed ? 'failed' : ''}" style="--c:${COLORS.claude}"><span class="who">▸ Claude</span><span class="what">${esc(ev.tool)} ${esc(short(toolSummary(ev.tool, ev.input), 140))}</span><span class="dur">${dur}</span><time>${fmtTime(v.t)}</time></div></summary>
          <pre>${esc(asText(ev.input))}</pre><pre>${esc(out)}</pre></details>`;
      }
      case 'system':
        return `<div class="step-row" style="--c:${v.warn ? '#ffcd75' : '#566c86'}"><span class="who">${v.warn ? '!' : '·'}</span><span class="what">${esc(v.text)}</span><time>${fmtTime(v.t)}</time></div>`;
    }
    return '';
  }

  function renderChat() {
    const box = $('#chat');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    const openKeys = new Set([...box.querySelectorAll('details[open]')].map((el) => el.dataset.key));
    const entries = visibleEntries();
    const slice = entries.slice(-S.limit);
    let html = entries.length > slice.length ? `<button class="more" id="more">show ${entries.length - slice.length} earlier messages</button>` : '';
    if (!entries.length) html = '<p class="empty">Nothing yet. When you write to Claude or Claude delegates a task, it appears here.</p>';
    html += slice.map((v, i) => entryHtml(v).replace('<details class="tool">', `<details class="tool" data-key="${v.t}-${i}"${openKeys.has(`${v.t}-${i}`) ? ' open' : ''}>`)).join('');
    box.innerHTML = html;
    if (atBottom && $('#f-follow').checked) box.scrollTop = box.scrollHeight;
    $('#more')?.addEventListener('click', () => { S.limit += 400; renderChat(); });
  }

  function renderDetail() {
    const box = $('#view-detail');
    const d = S.sel && S.delegations.get(S.sel);
    if (!d) return;
    const col = colorOf(d.family);
    const duration = (d.ended || Date.now()) - d.started;
    const steps = d.steps.filter((p) => !(p.kind === 'tool' && p.status === 'ACTIVE' && d.steps.some((q) => q !== p && q.index === p.index && q.status !== 'ACTIVE' && p.index != null)));
    const stepRows = steps.map((p) => {
      const what = p.kind === 'tool' ? p.tool : p.kind === 'agent_response' ? 'reasoning' : p.kind;
      const extra = [p.params ? asText(p.params) : '', p.output ? '→ ' + asText(p.output) : '', p.error ? '✗ ' + p.error : '', p.usage ? `tokens ${fmtTokens(p.usage.total_tokens)} (in ${fmtTokens(p.usage.input_tokens)}, out ${fmtTokens(p.usage.output_tokens)}, cache ${fmtTokens(p.usage.cache_read_tokens)})` : '']
        .filter(Boolean).map((x) => esc(short(x, 600))).join('<br>');
      return `<div class="step-item ${p.status === 'ACTIVE' ? 'active' : ''}"><span class="when">+${fmtDuration(p.ms - d.started)}</span><span class="what">${esc(what)}${p.status === 'ERROR' ? ' (error)' : ''}</span><span class="dur">${p.duration != null ? p.duration.toFixed(2) + 's' : p.status === 'ACTIVE' ? 'running' : ''}</span>${extra ? `<span class="extra">${extra}</span>` : ''}</div>`;
    }).join('') || '<p class="empty">no steps yet</p>';
    const newFiles = d.outcome?.new_files ? (Array.isArray(d.outcome.new_files) ? d.outcome.new_files.join('\n') : d.outcome.new_files) : '';
    box.innerHTML = `<div class="det">
      <div class="det-head" style="--c:${col}"><div class="name">${esc(d.agent)}</div><div>${esc(d.title)}</div></div>
      <dl class="kv">
        <dt>status</dt><dd class="st-${d.status}">${esc(d.status)}${d.outcome?.status ? ' · ' + esc(d.outcome.status) : ''}</dd>
        <dt>model</dt><dd>${esc(d.model)}${d.effort ? ' · effort ' + esc(d.effort) : ''}</dd>
        <dt>duration</dt><dd>${fmtDuration(duration)} (from ${fmtTime(d.started)}${d.ended ? ' to ' + fmtTime(d.ended) : ''})</dd>
        <dt>tokens</dt><dd>${fmtTokens(d.tokens)}${d.answer?.usage ? ` · in ${fmtTokens(d.answer.usage.input_tokens)} · out ${fmtTokens(d.answer.usage.output_tokens)} · thinking ${fmtTokens(d.answer.usage.thinking_tokens)} · cache ${fmtTokens(d.answer.usage.cache_read_tokens)}` : ''}</dd>
        <dt>folder</dt><dd>${esc(d.folder)}</dd>
        <dt>mode</dt><dd>${esc(d.mode || '-')}</dd>
        <dt>delegation</dt><dd>${esc(d.id)}</dd>
        <dt>conversation</dt><dd>${esc(d.conv || '-')}</dd>
      </dl>
      <h3>Task from Claude</h3><pre>${esc(d.text || '-')}</pre>
      ${d.prompt && d.prompt !== d.text ? `<details><summary class="empty">full prompt sent</summary><pre>${esc(d.prompt)}</pre></details>` : ''}
      <h3>Steps (${steps.length})</h3>${stepRows}
      <h3>Answer</h3><pre>${esc(d.answer?.text || (d.status === 'working' ? '(still working)' : '(none)'))}</pre>
      ${d.outcome?.diffstat ? `<h3>git diff --stat</h3><pre>${esc(d.outcome.diffstat)}</pre>` : ''}
      ${newFiles ? `<h3>New files</h3><pre>${esc(newFiles)}</pre>` : ''}
      ${d.stderr ? `<h3>stderr</h3><pre>${esc(d.stderr)}</pre>` : ''}
    </div>`;
  }

  function renderLog() {
    const box = $('#view-log');
    if (box.classList.contains('hidden')) return;
    const recent = S.events.slice(-300).reverse();
    box.innerHTML = recent.map((e) => `<details class="raw-event"><summary><b>#${e.seq}</b> ${fmtTime(ts(e))} · ${esc(e.source)}/${esc(e.type)}${e.id ? ' · ' + esc(e.id) : ''}${e.tool ? ' · ' + esc(e.tool) : ''}</summary><pre>${esc(JSON.stringify(e, null, 2))}</pre></details>`).join('');
  }

  let pending = false;
  function refresh() {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; renderChat(); renderTeam(); renderDetail(); renderLog(); }, 120);
  }

  // ---- Interactions ------------------------------------------------------------------------------
  function select(id) {
    if (!id || !S.delegations.has(id)) return;
    S.sel = id;
    showTab('detail');
    renderDetail();
    renderTeam();
  }
  function showTab(name) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $('#view-detail').classList.toggle('hidden', name !== 'detail');
    $('#view-log').classList.toggle('hidden', name !== 'log');
    if (name === 'log') renderLog();
  }
  document.addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (tab) { showTab(tab.dataset.tab); return; }
    if (e.target.closest('details')) return;
    const el = e.target.closest('[data-id]');
    if (el) select(el.dataset.id);
  });
  for (const id of ['#f-steps', '#f-claude']) $(id).addEventListener('change', renderChat);

  // ---- Connection --------------------------------------------------------------------------------
  function setConn(ok, text) {
    $('#led').classList.toggle('ok', ok);
    $('#conn-status').textContent = text;
  }

  async function loadUsage() {
    try { S.usage = await (await fetch('/usage')).json(); renderLimits(); } catch { /* retry next tick */ }
  }

  async function start() {
    window.Scene.start($('#scene'), sceneState);
    try {
      const history = await (await fetch('/history')).json();
      for (const ev of history) { apply(ev); S.seq = ev.seq; }
    } catch { setConn(false, 'server offline'); }
    S.live = true;
    refresh();
    const stream = new EventSource('/stream?after=' + S.seq);
    stream.onopen = () => setConn(true, 'live');
    stream.onerror = () => setConn(false, 'reconnecting…');
    stream.onmessage = (m) => {
      const ev = JSON.parse(m.data);
      if (ev.seq <= S.seq) return;
      S.seq = ev.seq;
      apply(ev);
      refresh();
    };
    loadUsage();
    setInterval(loadUsage, 60000);
    setInterval(() => { renderTeam(); if (S.sel && S.delegations.get(S.sel)?.status === 'working') renderDetail(); $('#clock').textContent = new Date().toLocaleTimeString('en-GB'); }, 1000);
  }

  start();
})();
