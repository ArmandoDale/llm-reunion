// LLM Reunion configuration page (plain HTML/JS, no external dependencies).
const MODES = [
  { key: 'saver', title: 'saver', desc: 'Starts with the lightest, cheapest models.' },
  { key: 'balanced', title: 'balanced', desc: 'Balances cost, speed, and quality by task size.' },
  { key: 'max', title: 'max', desc: 'Picks the most capable models right away.' },
];

const SIZES = ['small', 'medium', 'large'];
const EFFORT_OPTIONS = ['low', 'medium', 'high', 'xhigh'];
const PROFILE_TYPES = {
  'claude-code': { familyEngine: 'claude' },
  agy: { familyEngine: 'agy' },
};

const state = {
  version: 1,
  mode: 'balanced',
  profiles: [],
  engines: [],
  policy: {
    quotaThreshold: 10,
    effort: { saver: 'low', balanced: 'medium', max: 'high' },
    order: {},
    review: 'primary',
  },
  families: [],
  quotaGroups: [],
  path: '',
};

let profileSeq = 0;

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child !== null && child !== undefined) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
};

function normalizeOrder(rawOrder) {
  const out = {};
  for (const m of MODES) {
    out[m.key] = {};
    for (const s of SIZES) {
      const arr = rawOrder?.[m.key]?.[s];
      out[m.key][s] = Array.isArray(arr) ? [...arr] : [];
    }
  }
  return out;
}

function loadState(data) {
  const cfg = data.config || {};
  state.original = cfg;
  state.version = cfg.version ?? 1;
  state.mode = cfg.mode || 'balanced';
  state.families = Array.isArray(data.families) ? data.families : [];
  state.quotaGroups = Array.isArray(data.quotaGroups) ? data.quotaGroups : [];
  state.path = data.path || '';

  state.profiles = Object.entries(cfg.profiles || {}).map(([name, p]) => ({
    uid: ++profileSeq,
    name,
    type: p.type || 'claude-code',
    label: p.label || '',
    configDir: p.configDir ?? '',
    executable: p.executable ?? '',
    primary: p.primary === true,
  }));

  state.engines = (Array.isArray(cfg.engines) ? cfg.engines : []).map((m) => ({
    id: m.id || '',
    profile: m.profile || '',
    model: m.model || '',
    cost: m.cost ?? 1,
    quality: m.quality ?? 1,
    quota: m.quota ?? '',
  }));

  const pol = cfg.policy || {};
  state.policy = {
    quotaThreshold: typeof pol.quotaThreshold === 'number' ? pol.quotaThreshold : 10,
    effort: {
      saver: pol.effort?.saver || 'low',
      balanced: pol.effort?.balanced || 'medium',
      max: pol.effort?.max || 'high',
    },
    order: normalizeOrder(pol.order),
    review: pol.review || 'primary',
  };
}

function showResult(kind, lines) {
  const box = document.getElementById('result-box');
  box.className = 'result-box ' + kind;
  box.textContent = '';
  if (kind === 'ok') {
    box.textContent = lines[0] || 'Saved';
  } else {
    box.append(el('strong', { textContent: 'Validation errors:' }));
    const ul = el('ul');
    for (const err of lines) ul.append(el('li', { textContent: err }));
    box.append(ul);
  }
}

function clearResult() {
  const box = document.getElementById('result-box');
  box.className = 'result-box';
  box.textContent = '';
}

function familiesForProfile(profileName) {
  const prof = state.profiles.find((p) => p.name === profileName);
  const expectedEngine = PROFILE_TYPES[prof?.type]?.familyEngine;
  if (!expectedEngine) return state.families;
  return state.families.filter((f) => f.engine === expectedEngine);
}

function renderModes() {
  const cont = document.getElementById('mode-list');
  cont.textContent = '';
  for (const m of MODES) {
    const active = state.mode === m.key;
    const btn = el('button', {
      type: 'button',
      className: 'mode-btn' + (active ? ' active' : ''),
      onClick: () => {
        state.mode = m.key;
        renderModes();
        updatePreview();
      },
    }, [
      el('span', { className: 'title', textContent: m.title }),
      el('span', { textContent: m.desc }),
    ]);
    cont.append(btn);
  }
}

function renderProfiles() {
  const cont = document.getElementById('profile-list');
  cont.textContent = '';

  state.profiles.forEach((p, idx) => {
    const card = el('div', { className: 'profile-card' + (p.primary ? ' primary' : '') });

    const inpName = el('input', { type: 'text' });
    inpName.value = p.name;
    inpName.addEventListener('change', (e) => {
      const oldName = p.name;
      const newName = e.target.value.trim();
      p.name = newName;
      inpName.value = newName;
      const oldUnique = oldName && state.profiles.filter((x) => x.name === oldName).length === 0;
      if (oldUnique && newName) {
        for (const m of state.engines) {
          if (m.profile === oldName) m.profile = newName;
        }
      }
      renderEngines();
    });

    const selType = el('select');
    for (const t of Object.keys(PROFILE_TYPES)) {
      const opt = el('option', { value: t, textContent: t });
      if (p.type === t) opt.selected = true;
      selType.append(opt);
    }
    selType.addEventListener('change', (e) => {
      p.type = e.target.value;
      for (const m of state.engines) {
        if (m.profile === p.name) {
          const compat = familiesForProfile(p.name);
          if (compat.length && !compat.some((f) => f.key === m.model)) {
            m.model = compat[0].key;
          }
        }
      }
      renderProfiles();
      renderEngines();
    });

    const inpLabel = el('input', { type: 'text' });
    inpLabel.value = p.label;
    inpLabel.addEventListener('input', (e) => { p.label = e.target.value; });

    const extraFieldName = p.type === 'agy' ? 'executable' : 'configDir';
    const inpExtra = el('input', { type: 'text', placeholder: p.type === 'claude-code' ? 'default (empty = null)' : 'executable path' });
    inpExtra.value = p[extraFieldName] ?? '';
    inpExtra.addEventListener('input', (e) => { p[extraFieldName] = e.target.value; });

    const radio = el('input', { type: 'radio', name: 'primary-profile' });
    radio.checked = p.primary;
    radio.addEventListener('change', () => {
      for (const other of state.profiles) other.primary = (other.uid === p.uid);
      renderProfiles();
    });

    const btnRemove = el('button', {
      type: 'button',
      className: 'danger',
      textContent: 'Remove',
      onClick: () => {
        state.profiles.splice(idx, 1);
        renderProfiles();
        renderEngines();
      },
    });

    card.append(
      el('div', { className: 'field' }, [el('label', { textContent: 'Name (key)' }), inpName]),
      el('div', { className: 'field' }, [el('label', { textContent: 'Type' }), selType]),
      el('div', { className: 'field' }, [el('label', { textContent: 'Label' }), inpLabel]),
      el('div', { className: 'field' }, [el('label', { textContent: extraFieldName }), inpExtra]),
      el('div', { className: 'profile-foot' }, [
        el('label', { className: 'check' }, [radio, 'primary']),
        btnRemove,
      ]),
    );
    cont.append(card);
  });
}

function quotaOptions() {
  const set = new Set(state.quotaGroups);
  for (const m of state.engines) {
    if (m.quota) set.add(m.quota);
  }
  return [...set];
}

function renameEngineInOrder(oldId, newId) {
  for (const mod of MODES) {
    for (const s of SIZES) {
      state.policy.order[mod.key][s] = state.policy.order[mod.key][s].map((id) => (id === oldId ? newId : id));
    }
  }
}

function removeEngineFromOrder(engineId) {
  for (const mod of MODES) {
    for (const s of SIZES) {
      state.policy.order[mod.key][s] = state.policy.order[mod.key][s].filter((id) => id !== engineId);
    }
  }
}

function renderEngines() {
  const body = document.getElementById('engines-body');
  body.textContent = '';
  const availableQuotas = quotaOptions();

  state.engines.forEach((m, idx) => {
    const tr = el('tr');

    const inpId = el('input', { type: 'text' });
    inpId.value = m.id;
    inpId.addEventListener('change', (e) => {
      const oldId = m.id;
      const newId = e.target.value.trim();
      m.id = newId;
      inpId.value = newId;
      if (oldId && newId && oldId !== newId && !state.engines.some((x, i) => i !== idx && x.id === oldId)) {
        renameEngineInOrder(oldId, newId);
      }
      renderOrder();
    });

    const selProfile = el('select');
    const profileNames = state.profiles.map((p) => p.name).filter(Boolean);
    if (m.profile && !profileNames.includes(m.profile)) {
      selProfile.append(el('option', { value: m.profile, textContent: `${m.profile} (missing)` }));
    }
    for (const p of state.profiles) {
      if (!p.name) continue;
      const opt = el('option', { value: p.name, textContent: p.name });
      if (m.profile === p.name) opt.selected = true;
      selProfile.append(opt);
    }
    selProfile.value = m.profile;
    selProfile.addEventListener('change', (e) => {
      m.profile = e.target.value;
      const compat = familiesForProfile(m.profile);
      if (compat.length && !compat.some((f) => f.key === m.model)) {
        m.model = compat[0].key;
      }
      renderEngines();
    });

    const selModel = el('select');
    const compat = familiesForProfile(m.profile);
    if (m.model && !compat.some((f) => f.key === m.model)) {
      selModel.append(el('option', { value: m.model, textContent: `${m.model} (incompatible)` }));
    }
    for (const f of compat) {
      const opt = el('option', { value: f.key, textContent: `${f.label} (${f.key})` });
      selModel.append(opt);
    }
    selModel.value = m.model;
    selModel.addEventListener('change', (e) => { m.model = e.target.value; });

    const inpCost = el('input', { type: 'number', min: '1', max: '5', step: '1' });
    inpCost.value = String(m.cost);
    inpCost.addEventListener('input', (e) => {
      const n = Number(e.target.value);
      if (Number.isFinite(n)) m.cost = n;
    });

    const inpQuality = el('input', { type: 'number', min: '1', max: '5', step: '1' });
    inpQuality.value = String(m.quality);
    inpQuality.addEventListener('input', (e) => {
      const n = Number(e.target.value);
      if (Number.isFinite(n)) m.quality = n;
    });

    const selQuota = el('select');
    selQuota.append(el('option', { value: '', textContent: 'none (always available)' }));
    for (const q of availableQuotas) {
      selQuota.append(el('option', { value: q, textContent: q }));
    }
    selQuota.value = m.quota || '';
    selQuota.addEventListener('change', (e) => { m.quota = e.target.value; });

    const btnRemove = el('button', {
      type: 'button',
      className: 'danger',
      textContent: 'Remove',
      onClick: () => {
        const removed = m.id;
        state.engines.splice(idx, 1);
        if (removed && !state.engines.some((x) => x.id === removed)) {
          removeEngineFromOrder(removed);
        }
        renderEngines();
        renderOrder();
      },
    });

    tr.append(
      el('td', {}, [inpId]),
      el('td', {}, [selProfile]),
      el('td', {}, [selModel]),
      el('td', {}, [inpCost]),
      el('td', {}, [inpQuality]),
      el('td', {}, [selQuota]),
      el('td', {}, [btnRemove]),
    );
    body.append(tr);
  });
}

function renderPolicy() {
  const range = document.getElementById('threshold-range');
  const num = document.getElementById('threshold-num');
  range.value = String(state.policy.quotaThreshold);
  num.value = String(state.policy.quotaThreshold);

  const effortCont = document.getElementById('effort-list');
  effortCont.textContent = '';
  for (const mod of MODES) {
    const sel = el('select');
    for (const eff of EFFORT_OPTIONS) sel.append(el('option', { value: eff, textContent: eff }));
    sel.value = state.policy.effort[mod.key] || 'medium';
    sel.addEventListener('change', (e) => {
      state.policy.effort[mod.key] = e.target.value;
    });
    effortCont.append(el('label', { className: 'effort-item' }, [
      el('span', { textContent: `Effort ${mod.title}:` }),
      sel,
    ]));
  }

  renderOrder();
}

function renderOrder() {
  const cont = document.getElementById('policy-order');
  cont.textContent = '';
  const availableIds = state.engines.map((m) => m.id).filter(Boolean);

  for (const mod of MODES) {
    cont.append(el('h3', { textContent: `Engine order · ${mod.title}`, style: 'margin-top: 16px;' }));
    const grid = el('div', { className: 'order-matrix' });

    for (const size of SIZES) {
      const list = state.policy.order[mod.key][size];
      const cell = el('div', { className: 'order-cell' });
      cell.append(el('div', { className: 'cell-title', textContent: size }));

      const ul = el('ul', { className: 'order-list' });
      list.forEach((engineId, i) => {
        const li = el('li', { className: 'order-item' });
        li.append(el('span', { className: 'item-id', textContent: engineId }));

        const btnUp = el('button', {
          type: 'button',
          textContent: '↑',
          title: 'Move up',
          onClick: () => {
            [list[i - 1], list[i]] = [list[i], list[i - 1]];
            renderOrder();
          },
        });
        if (i === 0) btnUp.disabled = true;

        const btnDown = el('button', {
          type: 'button',
          textContent: '↓',
          title: 'Move down',
          onClick: () => {
            [list[i], list[i + 1]] = [list[i + 1], list[i]];
            renderOrder();
          },
        });
        if (i === list.length - 1) btnDown.disabled = true;

        const btnX = el('button', {
          type: 'button',
          className: 'danger',
          textContent: '✕',
          title: 'Remove from list',
          onClick: () => {
            list.splice(i, 1);
            renderOrder();
          },
        });

        li.append(btnUp, btnDown, btnX);
        ul.append(li);
      });
      cell.append(ul);

      const missing = availableIds.filter((id) => !list.includes(id));
      const selAdd = el('select', { className: 'order-add' });
      selAdd.append(el('option', { value: '', textContent: missing.length ? '+ add engine…' : '(all already added)' }));
      for (const id of missing) {
        selAdd.append(el('option', { value: id, textContent: id }));
      }
      selAdd.disabled = missing.length === 0;
      selAdd.addEventListener('change', (e) => {
        if (!e.target.value) return;
        list.push(e.target.value);
        renderOrder();
      });
      cell.append(selAdd);

      grid.append(cell);
    }
    cont.append(grid);
  }
}

async function updatePreview() {
  const cont = document.getElementById('preview-list');
  cont.textContent = '';

  const results = await Promise.all(SIZES.map(async (size) => {
    const url = `/config/choice?size=${encodeURIComponent(size)}&mode=${encodeURIComponent(state.mode)}`;
    try {
      const r = await fetch(url, { cache: 'no-store' });
      const data = await r.json();
      return { size, ok: r.ok, data };
    } catch (e) {
      return { size, ok: false, data: { error: String(e) } };
    }
  }));

  for (const { size, ok, data } of results) {
    const row = el('div', { className: 'preview-row' });
    row.append(el('span', { className: 'size', textContent: size }));
    if (!ok) {
      row.append(el('span', { className: 'reason', textContent: `error: ${data.error || 'request failed'}` }));
    } else {
      const chosen = data.engine ? data.engine.id : 'main session';
      row.append(
        document.createTextNode('with current quota I would pick: '),
        el('span', { className: 'chosen', textContent: chosen }),
        el('span', { className: 'reason', textContent: ` (${data.reason})` }),
      );
    }
    cont.append(row);
  }
}

function buildPayload() {
  const localErrors = [];
  const profiles = {};
  for (const p of state.profiles) {
    const name = p.name.trim();
    if (!name) {
      localErrors.push('a profile is missing a name (key)');
      continue;
    }
    if (Object.hasOwn(profiles, name)) {
      localErrors.push(`duplicate profile name: "${name}"`);
      continue;
    }
    const entry = { type: p.type, label: p.label };
    if (p.type === 'claude-code') {
      entry.configDir = p.configDir && p.configDir.trim() ? p.configDir.trim() : null;
    } else {
      entry.executable = p.executable ? p.executable.trim() : '';
    }
    if (p.primary) entry.primary = true;
    profiles[name] = entry;
  }

  const engines = state.engines.map((m) => ({
    id: m.id.trim(),
    profile: m.profile,
    model: m.model,
    cost: Number(m.cost),
    quality: Number(m.quality),
    quota: m.quota ? m.quota : null,
  }));

  // Keys this page does not edit (roles, delegation, $schema, ...) are kept as they are.
  const cfg = {
    ...(state.original || {}),
    version: state.version,
    mode: state.mode,
    profiles,
    engines,
    policy: {
      quotaThreshold: Number(state.policy.quotaThreshold),
      effort: { ...state.policy.effort },
      order: normalizeOrder(state.policy.order),
      review: state.policy.review || 'primary',
    },
  };

  return { cfg, localErrors };
}

function renderAll() {
  document.getElementById('file-path').textContent = state.path
    ? `File: ${state.path}`
    : '';
  renderModes();
  renderProfiles();
  renderEngines();
  renderPolicy();
}

async function reloadFromServer() {
  clearResult();
  const r = await fetch('/config', { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  loadState(data);
  renderAll();
  await updatePreview();
}

async function saveToServer() {
  clearResult();
  const { cfg, localErrors } = buildPayload();
  if (localErrors.length > 0) {
    showResult('error', localErrors);
    return;
  }

  try {
    const r = await fetch('/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cfg),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const list = Array.isArray(data.errors) && data.errors.length
        ? data.errors
        : [data.error || `HTTP error ${r.status}`];
      showResult('error', list);
      return;
    }
    showResult('ok', ['Saved']);
    await updatePreview();
  } catch (e) {
    showResult('error', [`could not save: ${e.message || e}`]);
  }
}

function bindStaticEvents() {
  const range = document.getElementById('threshold-range');
  const num = document.getElementById('threshold-num');
  range.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.policy.quotaThreshold = v;
    num.value = String(v);
  });
  num.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v)) {
      state.policy.quotaThreshold = v;
      if (v >= 0 && v <= 100) range.value = String(v);
    }
  });

  document.getElementById('btn-add-profile').addEventListener('click', () => {
    let n = state.profiles.length + 1;
    while (state.profiles.some((p) => p.name === `profile-${n}`)) n++;
    state.profiles.push({
      uid: ++profileSeq,
      name: `profile-${n}`,
      type: 'claude-code',
      label: '',
      configDir: '',
      executable: '',
      primary: state.profiles.length === 0,
    });
    renderProfiles();
    renderEngines();
  });

  document.getElementById('btn-add-engine').addEventListener('click', () => {
    let n = state.engines.length + 1;
    while (state.engines.some((m) => m.id === `engine-${n}`)) n++;
    const firstProfile = state.profiles[0]?.name || '';
    const compat = familiesForProfile(firstProfile);
    state.engines.push({
      id: `engine-${n}`,
      profile: firstProfile,
      model: compat[0]?.key || '',
      cost: 1,
      quality: 3,
      quota: '',
    });
    renderEngines();
    renderOrder();
  });

  document.getElementById('btn-save').addEventListener('click', saveToServer);
  document.getElementById('btn-cancel').addEventListener('click', () => {
    reloadFromServer().catch((e) => showResult('error', [String(e.message || e)]));
  });
}

bindStaticEvents();
reloadFromServer().catch((e) => {
  showResult('error', [`failed to load: ${e.message || e}`]);
});
