/* D&D 5e Initiative Tracker — plain JS, no build step. */
(function () {
  'use strict';

  // ================================================================
  //  Polyfills for older tablet browsers
  // ================================================================
  if (!Array.prototype.flat) {
    Object.defineProperty(Array.prototype, 'flat', {
      configurable: true, writable: true,
      value: function flat(depth) {
        const d = depth === undefined ? 1 : Number(depth);
        return this.reduce((acc, v) => acc.concat(Array.isArray(v) && d > 0 ? v.flat(d - 1) : [v]), []);
      },
    });
  }
  [Element.prototype, Document.prototype, DocumentFragment.prototype].forEach((proto) => {
    if (proto.replaceChildren) return;
    proto.replaceChildren = function () {
      while (this.lastChild) this.removeChild(this.lastChild);
      for (let i = 0; i < arguments.length; i++) {
        const n = arguments[i];
        this.appendChild(typeof n === 'object' ? n : document.createTextNode(String(n)));
      }
    };
  });

  // Detect flexbox `gap` support (missing before Chrome 84) → CSS uses margins instead.
  (function () {
    const d = document.createElement('div');
    d.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden';
    d.appendChild(document.createElement('div'));
    d.appendChild(document.createElement('div'));
    document.body.appendChild(d);
    const ok = d.scrollHeight === 1;
    d.parentNode.removeChild(d);
    if (!ok) document.documentElement.classList.add('no-flexgap');
  })();

  // ================================================================
  //  Constants
  // ================================================================
  const TYPES = {
    pc:    { label: 'Player' },
    ally:  { label: 'Ally' },
    npc:   { label: 'NPC' },
    enemy: { label: 'Enemy' },
    other: { label: 'Lair / Other' },
  };
  const TYPE_KEYS = Object.keys(TYPES);
  const CONDITIONS = [
    'Blinded', 'Charmed', 'Deafened', 'Exhaustion', 'Frightened', 'Grappled',
    'Incapacitated', 'Invisible', 'Paralyzed', 'Petrified', 'Poisoned', 'Prone',
    'Restrained', 'Stunned', 'Unconscious', 'Concentrating', 'Hex',
  ];
  // Conditions that ask for an extra choice when added.
  const CONDITION_CHOICES = {
    Hex: { prompt: 'Hex — disadvantage on ability checks with:', choices: ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'] },
  };
  const FB_VERSION = '10.12.2';
  const APP_VERSION = 17; // bumped by tools/bump-version.ps1 together with version.json

  // ================================================================
  //  Small utilities
  // ================================================================
  const $ = (sel, root = document) => root.querySelector(sel);
  const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function el(tag, props, ...children) {
    const e = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k === 'style') e.style.cssText = v;
        else if (k === 'dataset') Object.assign(e.dataset, v);
        else if (k === 'value') e.value = v;
        else if (k === 'checked') e.checked = !!v;
        else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false || c === '') continue;
      e.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    }
    return e;
  }

  // Like replaceChildren, but accepts nested arrays and skips null/false.
  function fill(parent, ...children) {
    parent.replaceChildren();
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false || c === '') continue;
      parent.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    }
  }

  function cleanObj(o) {
    const r = {};
    for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== false && v !== '') r[k] = v;
    return r;
  }

  function cleanRoom(s) {
    return String(s || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'my-table';
  }

  const LS = {
    get(k, d) { try { const v = localStorage.getItem('it:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('it:' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
  };

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  function bumpName(name) {
    const m = /^(.*?)(\d+)$/.exec(name.trim());
    return m ? m[1] + (parseInt(m[2], 10) + 1) : name.trim() + ' 2';
  }
  function uniqueName(name) {
    const names = new Set(Object.values(state.combatants).map((c) => (c.name || '').toLowerCase()));
    let n = name;
    let guard = 0;
    while (names.has(n.toLowerCase()) && guard++ < 200) n = bumpName(n);
    return n;
  }

  const isTyping = (e) => e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);

  // ================================================================
  //  Device preferences (per device, not synced)
  // ================================================================
  const params = new URLSearchParams(location.search);
  if (params.has('dm')) LS.set('dm', params.get('dm') !== '0');
  if (params.has('room')) LS.set('room', cleanRoom(params.get('room')));
  if (params.has('room') || params.has('dm') || params.has('v')) {
    // Don't leave the table code in the address bar / bookmarks / history.
    params.delete('room'); params.delete('dm'); params.delete('v');
    const qs = params.toString();
    try { history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash); } catch (e) { /* ignore */ }
  }
  const MINI_MODE = params.get('mini') === '1';

  const prefs = {
    dm: LS.get('dm', null), // null = not chosen yet → ask on first visit
    // Room code: asked once per device (not stored in the public files).
    room: LS.get('room', null) || (window.DEFAULT_ROOM ? cleanRoom(window.DEFAULT_ROOM) : null),
    scale: LS.get('scale', 1),
    // Keep the screen on while the app is open (default: on for touch devices like the tablet).
    awake: LS.get('awake', matchMedia('(pointer: coarse)').matches),
  };

  // ================================================================
  //  Stores: Firebase (synced) or Local (this browser only)
  // ================================================================
  function setPath(obj, parts, val) {
    const stack = [];
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (typeof o[k] !== 'object' || o[k] === null) {
        if (val === null) return;
        o[k] = {};
      }
      stack.push([o, k]);
      o = o[k];
    }
    const last = parts[parts.length - 1];
    if (val === null) delete o[last]; else o[last] = val;
    for (let i = stack.length - 1; i >= 0; i--) {
      const [po, k] = stack[i];
      if (po[k] && typeof po[k] === 'object' && Object.keys(po[k]).length === 0) delete po[k];
      else break;
    }
  }

  class LocalStore {
    constructor(room) {
      this.key = 'it:room:' + room;
      this.data = this.read();
      window.addEventListener('storage', (e) => {
        if (e.key === this.key) { this.data = this.read(); this.emit(); }
      });
    }
    read() { try { return JSON.parse(localStorage.getItem(this.key)) || {}; } catch (e) { return {}; } }
    emit() { if (this.cb) this.cb(clone(this.data)); }
    subscribe(cb) { this.cb = cb; this.emit(); }
    onStatus(cb) { cb('local'); }
    update(paths) {
      for (const [p, v] of Object.entries(paths)) setPath(this.data, p.split('/'), v == null ? null : clone(v));
      try { localStorage.setItem(this.key, JSON.stringify(this.data)); } catch (e) { /* ignore */ }
      this.emit();
      return Promise.resolve();
    }
  }

  class FirebaseStore {
    constructor(config, room) {
      const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(config);
      this.db = firebase.database(app);
      this.ref = this.db.ref('rooms/' + room);
    }
    subscribe(cb, onErr) {
      this.ref.on('value', (snap) => cb(snap.val() || {}), (err) => onErr && onErr(err));
    }
    onStatus(cb) {
      let first = true;
      this.db.ref('.info/connected').on('value', (s) => {
        if (s.val()) cb('online');
        else cb(first ? 'connecting' : 'offline');
        first = false;
      });
    }
    update(paths) {
      return this.ref.update(clone(paths)).catch((err) => {
        toast('Sync error: ' + err.message);
        showBanner('Could not save to Firebase: ' + err.message + ' — check the database rules (SETUP.md).', 'error');
      });
    }
  }

  // ================================================================
  //  State
  // ================================================================
  let store = null;
  let state = normalize({});

  function normalize(raw) {
    raw = raw || {};
    return {
      combatants: raw.combatants || {},
      party: raw.party || {},
      settings: Object.assign({ turnTracking: false, hpTracking: false, hpAutoRemove: false, bloodied: false }, raw.settings),
      turn: Object.assign({ active: false, round: 1, currentId: null }, raw.turn),
      meta: raw.meta || {},
      savedConditions: raw.savedConditions || {},
    };
  }

  function allCombatants() {
    return Object.entries(state.combatants).map(([id, c]) =>
      Object.assign({ type: 'enemy' }, c, { id, conditions: c.conditions || {} }));
  }
  function placedList() {
    return allCombatants()
      .filter((c) => typeof c.init === 'number')
      .sort((a, b) => (a.order || 0) - (b.order || 0) || b.init - a.init || (a.created || 0) - (b.created || 0));
  }
  function pendingList() {
    return allCombatants()
      .filter((c) => typeof c.init !== 'number')
      .sort((a, b) => (a.created || 0) - (b.created || 0));
  }
  const isVisible = (c) => prefs.dm || !c.hidden;
  const trackingOn = () => !!state.settings.turnTracking;

  // ---------- HP (optional, table setting) ----------
  const hpOn = () => !!state.settings.hpTracking;
  const showHp = () => hpOn() && !!prefs.dm; // numbers are DM-only
  const canHaveHp = (c) => c.type !== 'pc' && c.type !== 'other';
  const hasHp = (c) => typeof c.maxHp === 'number' && c.maxHp > 0;
  const curHp = (c) => (typeof c.hp === 'number' ? c.hp : c.maxHp);
  const tempHp = (c) => (c.tempHp > 0 ? c.tempHp : 0);
  // Bloodied = below half HP. Per creature, the DM can keep it secret (hideBloodied):
  // players then never see blood on it; DM screens show it faded as a reminder.
  const isBloodied = (c) => hpOn() && !!state.settings.bloodied && hasHp(c) && curHp(c) < c.maxHp / 2
    && (!!prefs.dm || !c.hideBloodied);
  const bloodToggleShown = (c) => showHp() && !!state.settings.bloodied && canHaveHp(c);
  function setBloodSecret(id, secret) {
    store.update({ [`combatants/${id}/hideBloodied`]: secret || null });
    const c = state.combatants[id];
    if (c) toast(secret ? `Bloodied hidden from players for ${c.name}` : `Players can see when ${c.name} is bloodied`);
  }
  // Damage uses up temporary HP first (5e rules); healing never restores temporary HP.
  function changeHp(id, delta) {
    const c = state.combatants[id];
    if (!c || !hasHp(c)) return;
    const paths = {};
    if (delta < 0 && tempHp(c) > 0) {
      const absorbed = Math.min(tempHp(c), -delta);
      paths[`combatants/${id}/tempHp`] = tempHp(c) - absorbed > 0 ? tempHp(c) - absorbed : null;
      delta += absorbed;
    }
    const hp = Math.max(0, Math.min(c.maxHp, curHp(c) + delta));
    if (hp <= 0 && state.settings.hpAutoRemove) {
      removeCombatant(id, `${c.name} dropped to 0 HP — removed`);
      return;
    }
    paths[`combatants/${id}/hp`] = hp;
    store.update(paths);
  }
  function setTempHp(id, n) {
    store.update({ [`combatants/${id}/tempHp`]: n > 0 ? n : null });
  }
  // Changing max HP keeps the damage taken (20/20 → max 25 gives 25/25; 12/20 → max 25 gives 17/25).
  function changeMaxHp(id, max) {
    const c = state.combatants[id];
    if (!c || !(max > 0)) return;
    if (!hasHp(c)) { setMaxHp(id, max); return; }
    const hp = Math.max(0, Math.min(max, curHp(c) + (max - c.maxHp)));
    store.update({ [`combatants/${id}/maxHp`]: max, [`combatants/${id}/hp`]: hp });
  }
  function setMaxHp(id, max) {
    if (!(max > 0)) return;
    store.update({ [`combatants/${id}/maxHp`]: max, [`combatants/${id}/hp`]: max });
  }
  const combatActive = () => trackingOn() && !!state.turn.active;
  const isPartyMember = (c) => c.type === 'pc' || !!c.partyId;

  function turnInfo(list) {
    if (!combatActive()) return { current: null, next: null };
    const idx = list.findIndex((c) => c.id === state.turn.currentId);
    if (idx === -1) return { current: null, next: null };
    const current = isVisible(list[idx]) ? list[idx].id : null;
    let next = null;
    for (let k = 1; k < list.length; k++) {
      const c = list[(idx + k) % list.length];
      if (isVisible(c)) { next = c.id; break; }
    }
    return { current, next };
  }

  function orderPaths(ids, skip) {
    const p = {};
    ids.forEach((id, i) => { if (!skip || !skip.has(id)) p[`combatants/${id}/order`] = i; });
    return p;
  }

  // ================================================================
  //  Actions
  // ================================================================
  function snapshot() { return { combatants: clone(state.combatants), turn: clone(state.turn) }; }
  function restore(snap) {
    const c = snap.combatants && Object.keys(snap.combatants).length ? snap.combatants : null;
    store.update({ combatants: c, turn: snap.turn });
  }
  function undoable(label, fn) {
    const snap = snapshot();
    fn();
    toast(label, { action: 'Undo', onAction: () => restore(snap) });
  }

  // Ask the user where a tied combatant goes. Resolves to an index in `list` or null (cancel).
  function chooseSlot(list, n, name) {
    const lowerIdx = list.findIndex((c) => c.init < n);
    const defaultIdx = lowerIdx === -1 ? list.length : lowerIdx;
    const tied = list.filter((c) => c.init === n && isVisible(c));
    if (!tied.length) return Promise.resolve(defaultIdx);

    return new Promise((resolve) => {
      let done = false;
      const pick = (idx) => { done = true; closeModal(); resolve(idx); };
      const slots = [];
      for (let k = 0; k <= tied.length; k++) {
        let label, idx;
        if (k === 0) { label = `Before ${tied[0].name}`; idx = list.indexOf(tied[0]); }
        else if (k === tied.length) { label = `After ${tied[k - 1].name}`; idx = list.indexOf(tied[k - 1]) + 1; }
        else { label = `Between ${tied[k - 1].name} and ${tied[k].name}`; idx = list.indexOf(tied[k]); }
        slots.push(el('button', { class: 'btn slot-btn', onclick: () => pick(idx) }, label));
      }
      const m = openModal({
        title: `Tie at ${n}!`,
        body: el('div', { class: 'tie' },
          el('p', null, el('b', null, name || 'This one'), ' tied with ',
            tied.map((t) => t.name).join(', '), '. Who goes first?'),
          el('p', { class: 'muted small' }, 'Tip: compare DEX modifiers, or roll off.'),
          el('div', { class: 'slot-list' }, slots)),
        footer: [el('button', { class: 'btn', onclick: closeModal }, 'Cancel')],
      });
      m.onClose = () => { if (!done) resolve(null); };
    });
  }

  async function setInitiative(id, n) {
    const c = state.combatants[id];
    if (!c) return false;
    const list = placedList().filter((x) => x.id !== id);
    const idx = await chooseSlot(list, n, c.name);
    if (idx == null) return false;
    const ids = list.map((x) => x.id);
    ids.splice(idx, 0, id);
    const paths = orderPaths(ids);
    paths[`combatants/${id}/init`] = n;
    store.update(paths);
    return true;
  }

  function clearInitiative(id) {
    store.update({ [`combatants/${id}/init`]: null });
  }

  async function addCombatant(data) {
    const id = uid();
    const obj = cleanObj({
      name: data.name, type: data.type, hidden: !!data.hidden,
      partyId: data.partyId || null, created: Date.now(),
      hideBloodied: !!data.hideBloodied,
      maxHp: data.maxHp > 0 ? data.maxHp : null,
      hp: data.maxHp > 0 ? data.maxHp : null,
    });
    if (typeof data.init === 'number' && !isNaN(data.init)) {
      const list = placedList();
      const idx = await chooseSlot(list, data.init, data.name);
      if (idx == null) return null;
      const ids = list.map((c) => c.id);
      ids.splice(idx, 0, id);
      const paths = orderPaths(ids, new Set([id]));
      obj.init = data.init;
      obj.order = idx;
      paths[`combatants/${id}`] = obj;
      store.update(paths);
    } else {
      store.update({ [`combatants/${id}`]: obj });
    }
    return id;
  }

  function removeCombatant(id, label) {
    const c = state.combatants[id];
    if (!c) return;
    undoable(label || `Removed ${c.name}`, () => {
      const paths = { [`combatants/${id}`]: null };
      if (state.turn.active && state.turn.currentId === id) {
        const list = placedList();
        const i = list.findIndex((x) => x.id === id);
        const s = stepForward(list, i);
        paths['turn/currentId'] = list[s.n] && list[s.n].id !== id ? list[s.n].id : null;
        if (s.wraps) paths['turn/round'] = (state.turn.round || 1) + s.wraps;
      }
      store.update(paths);
    });
  }

  function duplicateCombatant(id) {
    const c = state.combatants[id];
    if (!c) return;
    const newId = uid();
    const obj = cleanObj({
      name: uniqueName(bumpName(c.name || 'Creature')), type: c.type, hidden: !!c.hidden, created: Date.now(),
      maxHp: hasHp(c) ? c.maxHp : null, hp: hasHp(c) ? c.maxHp : null, // copies start at full HP
      hideBloodied: !!c.hideBloodied,
    });
    if (typeof c.init === 'number') {
      const ids = placedList().map((x) => x.id);
      const idx = ids.indexOf(id) + 1;
      ids.splice(idx, 0, newId);
      const paths = orderPaths(ids, new Set([newId]));
      obj.init = c.init;
      obj.order = idx;
      paths[`combatants/${newId}`] = obj;
      store.update(paths);
    } else {
      store.update({ [`combatants/${newId}`]: obj });
    }
    toast(`Added ${obj.name}`);
  }

  // Save a manual reorder. If the creature whose turn it is gets moved (e.g. a player
  // delays to the end of the round), the turn passes to whoever was next in the
  // ORIGINAL order — it doesn't travel with the moved creature.
  function commitMove(movedId, newIds) {
    const oldIds = placedList().map((x) => x.id);
    if (newIds.join() === oldIds.join()) return;
    const paths = orderPaths(newIds);
    if (combatActive() && state.turn.currentId === movedId && oldIds.length > 1) {
      const oldList = placedList();
      const s = stepForward(oldList, oldIds.indexOf(movedId)); // next in the ORIGINAL order, skipping hidden
      const nextId = oldList[s.n].id;
      paths['turn/currentId'] = nextId;
      paths['turn/round'] = (state.turn.round || 1) + s.wraps;
      const moved = state.combatants[movedId];
      const next = state.combatants[nextId];
      if (moved && next && nextId !== movedId) toast(`${moved.name} delays — ${next.name}'s turn`);
    }
    store.update(paths);
  }

  function moveToEnd(id) {
    const ids = placedList().map((x) => x.id).filter((x) => x !== id);
    ids.push(id);
    commitMove(id, ids);
  }

  function sortByInitiative() {
    undoable('Sorted by initiative', () => {
      const list = placedList();
      const sorted = list.map((c, i) => ({ c, i })).sort((a, b) => b.c.init - a.c.init || a.i - b.i).map((x) => x.c.id);
      store.update(orderPaths(sorted));
    });
  }

  function partyMissing() {
    const present = new Set(Object.values(state.combatants).map((c) => c.partyId).filter(Boolean));
    return Object.entries(state.party).filter(([pid]) => !present.has(pid));
  }

  function addParty(only) {
    const missing = partyMissing().filter(([pid]) => !only || pid === only);
    if (!missing.length) { toast('Party is already in the encounter'); return; }
    const paths = {};
    let t = Date.now();
    for (const [pid, p] of missing) {
      paths[`combatants/${uid()}`] = { name: p.name, type: p.type || 'pc', partyId: pid, created: t++ };
    }
    store.update(paths);
  }

  function removeAllExceptPlayers() {
    undoable('Removed all except players', () => {
      const paths = {};
      for (const c of allCombatants()) if (!isPartyMember(c)) paths[`combatants/${c.id}`] = null;
      paths.turn = { active: false, round: 1 };
      store.update(paths);
    });
  }

  function newEncounter() {
    undoable('New encounter started', () => {
      const paths = {};
      for (const c of allCombatants()) {
        if (!isPartyMember(c)) paths[`combatants/${c.id}`] = null;
        else {
          paths[`combatants/${c.id}/init`] = null;
          paths[`combatants/${c.id}/order`] = null;
          paths[`combatants/${c.id}/conditions`] = null;
        }
      }
      paths.turn = { active: false, round: 1 };
      store.update(paths);
    });
  }

  function clearEverything() {
    undoable('Removed everyone', () => store.update({ combatants: null, turn: { active: false, round: 1 } }));
  }

  function clearAllConditions() {
    undoable('Cleared all conditions', () => {
      const paths = {};
      for (const c of allCombatants()) if (Object.keys(c.conditions).length) paths[`combatants/${c.id}/conditions`] = null;
      store.update(paths);
    });
  }

  function revealCombatant(id) {
    const c = state.combatants[id];
    if (!c) return;
    store.update({ [`combatants/${id}/hidden`]: null });
    toast(`${c.name} is now visible to players`, {
      action: 'Undo', onAction: () => store.update({ [`combatants/${id}/hidden`]: true }),
    });
  }

  // ---------- turn tracking ----------
  // Hidden creatures never get a "NOW" turn (that would give them away on the players'
  // screen). The DM screen shows them as NEXT as a reminder; advancing skips over them.
  function stepForward(list, idx) {
    let n = idx;
    let wraps = 0;
    const skipped = [];
    for (let k = 0; k < list.length; k++) {
      n++;
      if (n >= list.length) { n = 0; wraps++; }
      if (!list[n].hidden) return { n, wraps, skipped };
      skipped.push(list[n]);
    }
    // everyone is hidden → plain next
    n = idx + 1; wraps = 0;
    if (n >= list.length) { n = 0; wraps = 1; }
    return { n, wraps, skipped: [] };
  }
  function stepBack(list, idx) {
    let n = idx;
    let wraps = 0;
    for (let k = 0; k < list.length; k++) {
      n--;
      if (n < 0) { n = list.length - 1; wraps++; }
      if (!list[n].hidden) return { n, wraps };
    }
    n = idx - 1; wraps = 0;
    if (n < 0) { n = list.length - 1; wraps = 1; }
    return { n, wraps };
  }
  // Count down condition durations at the end of a creature's turn.
  function tickConditions(c, paths, ended) {
    for (const [cid, cd] of Object.entries(c.conditions || {})) {
      if (cd.rounds > 0) {
        const r = cd.rounds - 1;
        if (r <= 0) { paths[`combatants/${c.id}/conditions/${cid}`] = null; ended.push({ cond: condText(cd), c }); }
        else paths[`combatants/${c.id}/conditions/${cid}/rounds`] = r;
      }
    }
  }

  function startCombat() {
    const list = placedList();
    if (!list.length) { toast('Enter some initiative first'); return; }
    store.update({ turn: { active: true, round: 1, currentId: list[stepForward(list, -1).n].id } });
  }
  function endCombat() {
    store.update({ turn: { active: false, round: 1 } });
  }
  function setCurrent(id) {
    store.update({ 'turn/active': true, 'turn/currentId': id, 'turn/round': state.turn.round || 1 });
  }
  function nextTurn() {
    const list = placedList();
    if (!list.length) return;
    const t = state.turn;
    const idx = list.findIndex((c) => c.id === t.currentId);
    if (!t.active || idx === -1) {
      store.update({ turn: { active: true, round: t.active ? t.round || 1 : 1, currentId: list[stepForward(list, -1).n].id } });
      return;
    }
    const paths = {};
    const ended = [];
    tickConditions(list[idx], paths, ended);
    const s = stepForward(list, idx);
    s.skipped.forEach((c) => tickConditions(c, paths, ended)); // hidden creatures' turns pass too
    paths['turn/currentId'] = list[s.n].id;
    paths['turn/round'] = (t.round || 1) + s.wraps;
    store.update(paths);
    const shown = ended.filter((e) => isVisible(e.c));
    if (shown.length) toast(shown.map((e) => `${e.cond} ended on ${e.c.name}`).join(' · '));
  }
  function prevTurn() {
    const list = placedList();
    if (!list.length || !state.turn.active) return;
    const idx = list.findIndex((c) => c.id === state.turn.currentId);
    if (idx === -1) { store.update({ 'turn/currentId': list[stepForward(list, -1).n].id }); return; }
    const s = stepBack(list, idx);
    const round = (state.turn.round || 1) - s.wraps;
    if (round < 1) return;
    store.update({ 'turn/currentId': list[s.n].id, 'turn/round': round });
  }

  // ================================================================
  //  Rendering: main view
  // ================================================================
  let drag = null;
  let renderQueued = false;

  function condText(cd) {
    return cd.name + (cd.detail ? ` (${cd.detail})` : '') + (cd.level ? ' ' + cd.level : '');
  }
  function condChips(c, onclick) {
    return Object.entries(c.conditions).map(([cid, cd]) =>
      el('span', {
        class: 'chip' + (cd.name === 'Concentrating' ? ' chip-conc' : ''),
        onclick,
      }, condText(cd), cd.rounds > 0 && el('span', { class: 'chip-dur' }, '⏳' + cd.rounds)));
  }

  function renderRow(c, ti) {
    const isCur = ti.current === c.id;
    const isNext = ti.next === c.id;
    const openCond = (e) => { e.stopPropagation(); openConditions(c.id); };
    const down = hasHp(c) && curHp(c) <= 0;
    return el('div', {
      class: `row t-${c.type}${isCur ? ' current' : ''}${isNext ? ' next' : ''}${c.hidden ? ' is-hidden' : ''}`
        + `${isBloodied(c) ? ' bloodied' : ''}${isBloodied(c) && c.hideBloodied ? ' blood-private' : ''}${down && showHp() ? ' down' : ''}`,
      style: isBloodied(c) ? `--blood-img:${bloodImage(c.id)}` : null,
      dataset: { id: c.id },
    },
    el('div', { class: 'handle', title: 'Drag to reorder', onpointerdown: (e) => startDrag(e, c.id) }, '⠿'),
    el('button', { class: 'init', title: 'Change initiative', onclick: () => openKeypad(c.id) }, String(c.init)),
    el('div', { class: 'info', onclick: () => openEdit(c.id) },
      el('div', { class: 'name-line' },
        el('span', { class: 'name' }, c.name || '?'),
        c.hidden && revealButton(c.id),
        isCur && el('span', { class: 'tag now-tag' }, 'NOW'),
        isNext && el('span', { class: 'tag next-tag' }, 'NEXT')),
      Object.keys(c.conditions).length > 0 && el('div', { class: 'conds' }, condChips(c, openCond))),
    showHp() && canHaveHp(c)
      ? hpButton(c)
      : el('span'),
    el('button', { class: 'cond-btn', title: 'Conditions', onclick: openCond }, '✚'));
  }

  // ---------- bloodied effect: a unique drip pattern per creature ----------
  function idHash(id) {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    h ^= h >>> 13; h = Math.imul(h, 2654435761); h ^= h >>> 16;
    return h >>> 0;
  }
  const bloodCache = {};
  function bloodImage(id) {
    if (bloodCache[id]) return bloodCache[id];
    let seed = (idHash(id) % 2147483646) + 1;
    const r = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const f1 = (n) => Math.round(n * 10) / 10;
    const W = 1200;
    const band = 7;
    let d = `M0 0H${W}V${band}`;
    let x = W;
    // Walk right→left along a wavy edge, hanging smooth teardrop drips of varied size.
    while (x > 10) {
      const nx = Math.max(0, x - (16 + r() * 60));
      const e = band + r() * 4;
      d += ` Q${f1((x + nx) / 2)} ${f1(band + 5 * r())} ${f1(nx)} ${f1(e)}`;
      x = nx;
      if (x < 14) break;
      if (r() < 0.75) {
        const L = 8 + Math.pow(r(), 1.5) * 52;
        let bw = 2.6 + r() * 2.4;
        let nw = bw * (0.3 + r() * 0.15);
        const fl = bw * (1.6 + r() * 0.8);
        const cx = x - fl;
        bw = Math.min(bw, L * 0.24);
        nw = Math.min(nw, bw * 0.8);
        const bx = cx + (r() - 0.5) * 1.2;
        d += ` L${f1(cx + fl)} ${f1(e)}`
          + ` C${f1(cx + nw * 1.3)} ${f1(e)} ${f1(cx + nw)} ${f1(e + L * 0.12)} ${f1(cx + nw)} ${f1(e + L * 0.3)}`
          + ` C${f1(cx + nw)} ${f1(e + L * 0.55)} ${f1(bx + bw)} ${f1(e + L - bw * 2.4)} ${f1(bx + bw)} ${f1(e + L - bw)}`
          + ` C${f1(bx + bw)} ${f1(e + L - bw * 0.35)} ${f1(bx + bw * 0.55)} ${f1(e + L)} ${f1(bx)} ${f1(e + L)}`
          + ` C${f1(bx - bw * 0.55)} ${f1(e + L)} ${f1(bx - bw)} ${f1(e + L - bw * 0.35)} ${f1(bx - bw)} ${f1(e + L - bw)}`
          + ` C${f1(bx - bw)} ${f1(e + L - bw * 2.4)} ${f1(cx - nw)} ${f1(e + L * 0.55)} ${f1(cx - nw)} ${f1(e + L * 0.3)}`
          + ` C${f1(cx - nw)} ${f1(e + L * 0.12)} ${f1(cx - nw * 1.3)} ${f1(e)} ${f1(cx - fl)} ${f1(e)}`;
        x = cx - fl;
      }
    }
    d += ' L0 0Z';
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${W}' height='90' viewBox='0 0 ${W} 90'>`
      + `<path fill='#8f0a0a' fill-opacity='.92' d='${d}'/></svg>`;
    bloodCache[id] = 'url("data:image/svg+xml,' + encodeURIComponent(svg).replace(/'/g, '%27') + '")';
    return bloodCache[id];
  }

  function hpButton(c) {
    const has = hasHp(c);
    const pct = has ? Math.max(0, curHp(c)) / c.maxHp : 0;
    return el('button', {
      class: 'hp-btn' + (has ? '' : ' empty') + (has && pct < 0.5 ? ' low' : '') + (has && pct <= 0 ? ' zero' : ''),
      title: has ? 'Damage / heal' : 'Set HP',
      onclick: (e) => { e.stopPropagation(); openHp(c.id); },
    },
    has
      ? [el('span', { class: 'hp-num' }, (curHp(c) <= 0 ? '💀 ' : '❤ ') + curHp(c), el('span', { class: 'hp-max' }, '/' + c.maxHp),
        tempHp(c) > 0 && el('span', { class: 'hp-temp' }, ' +' + tempHp(c))),
        el('span', { class: 'hp-bar' }, el('span', { class: 'hp-fill', style: `width:${Math.round(pct * 100)}%` }))]
      : '❤ +HP');
  }

  // ---------- HP dialog (main window) ----------
  function openHp(id) {
    const c = state.combatants[id];
    if (!c) return;
    let val = '';
    const status = el('div', { class: 'hp-status' });
    const drawStatus = () => {
      const cc = state.combatants[id];
      if (!cc) { closeModal(); return; }
      fill(status, hasHp(cc)
        ? [el('span', { class: 'hp-big' }, String(curHp(cc))), el('span', { class: 'muted' }, ' / ' + cc.maxHp + ' HP'),
          tempHp(cc) > 0 && el('span', { class: 'hp-temp big' }, ` +${tempHp(cc)} temp`)]
        : el('span', { class: 'muted' }, 'No HP set yet — enter max HP below.'));
    };
    const amount = () => parseInt(val, 10);
    const act = (fn) => { const n = amount(); if (!(n >= 0) || isNaN(n)) return; fn(n); closeModal(); };
    const actPos = (fn) => act((n) => { if (n > 0) fn(n); });
    const kp = keypad(null, (v) => { val = v.replace('-', ''); }, () => actPos((n) => (hasHp(state.combatants[id]) ? changeHp(id, -n) : setMaxHp(id, n))));
    const has = hasHp(c);
    const m = openModal({
      title: typedTitle(c, 'HP'),
      cls: 'kp-modal',
      refresh: drawStatus,
      body: el('div', null, status, el('div', { class: 'muted small', style: 'margin:.3rem 0 .5rem' },
        has ? 'Enter an amount, then Damage or Heal (or set temp / max HP). Damage uses temp HP first.' : 'Enter the creature\'s max HP.'), kp.el,
        bloodToggleShown(c) && toggleRow('Keep bloodied secret', 'Players won’t see blood on this creature', !!c.hideBloodied,
          (v) => setBloodSecret(id, v))),
      footer: has
        ? [
          el('button', { class: 'btn', title: 'Set max HP to this amount', onclick: () => actPos((n) => changeMaxHp(id, n)) }, 'Max'),
          el('button', { class: 'btn temp', title: 'Set temporary HP to this amount (0 clears)', onclick: () => act((n) => setTempHp(id, n)) }, 'Temp'),
          el('button', { class: 'btn heal', onclick: () => actPos((n) => changeHp(id, n)) }, '＋ Heal'),
          el('button', { class: 'btn dmg', onclick: () => actPos((n) => changeHp(id, -n)) }, '− Damage'),
        ]
        : [
          el('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
          el('button', { class: 'btn primary', onclick: () => actPos((n) => setMaxHp(id, n)) }, 'Set max HP'),
        ],
    });
    m.keydown = kp.keydown;
    drawStatus();
  }

  function revealButton(id, small) {
    return el('button', {
      class: 'reveal-btn' + (small ? ' small' : ''), title: 'Hidden from players — click to reveal',
      onclick: (e) => { e.stopPropagation(); revealCombatant(id); },
    }, '🙈 Hidden', el('span', { class: 'reveal-action' }, 'Reveal'));
  }

  function renderPending(c) {
    return el('div', { class: `pending t-${c.type}${c.hidden ? ' is-hidden' : ''}` },
      el('button', { class: 'pending-main', onclick: () => openKeypad(c.id) },
        el('span', { class: 'pname' }, c.name || '?'),
        el('span', { class: 'ptap' }, 'tap to set')),
      c.hidden && el('div', { class: 'pending-reveal' }, revealButton(c.id, true)),
      el('button', { class: 'pending-more', title: 'Edit', onclick: () => openEdit(c.id) }, '⋯'));
  }

  function render() {
    if (drag) { renderQueued = true; return; }
    document.body.classList.toggle('dm', !!prefs.dm);
    const badge = $('#roleBadge');
    const tbl = $('#tableName');
    tbl.textContent = state.meta.name || prefs.room || '';
    tbl.classList.toggle('hidden', !prefs.room);
    badge.textContent = prefs.dm ? '🛡 DM screen' : '🎲 Players';
    badge.className = 'role-badge ' + (prefs.dm ? 'role-dm' : 'role-players');

    const placed = placedList();
    const pending = pendingList();
    const vPlaced = placed.filter(isVisible);
    const vPending = pending.filter(isVisible);
    const ti = turnInfo(placed);

    $('#roundBox').classList.toggle('hidden', !combatActive());
    $('#roundNum').textContent = state.turn.round || 1;

    $('#pendingSection').classList.toggle('hidden', !vPending.length);
    $('#pendingList').replaceChildren(...vPending.map(renderPending));
    $('#orderList').replaceChildren(...vPlaced.map((c) => renderRow(c, ti)));

    const empty = $('#emptyState');
    const isEmpty = !vPlaced.length && !vPending.length;
    empty.classList.toggle('hidden', !isEmpty);
    if (isEmpty) {
      const partyCount = Object.keys(state.party).length;
      empty.replaceChildren(
        el('div', { class: 'empty-icon' }, '🎲'),
        el('p', null, 'No one in the initiative yet.'),
        partyCount
          ? el('button', { class: 'btn primary', onclick: () => addParty() }, `Add the party (${partyCount})`)
          : el('p', { class: 'muted' }, 'Tip: save your players under “Party” so they can be added with one tap.'),
        el('button', { class: 'btn', onclick: () => openAdd() }, '＋ Add combatant'));
    }

    $('#turnControls').classList.toggle('hidden', !combatActive());
    $('#btnStart').classList.toggle('hidden', !(trackingOn() && !state.turn.active && vPlaced.length));

    if (modal && modal.refresh) modal.refresh();
    renderMini();

    // keep current turn in view
    if (ti.current) {
      const row = $(`#orderList .row[data-id="${ti.current}"]`);
      if (row && lastScrolledTo !== ti.current) { centerInView($('#main'), row, lastScrolledTo !== null); lastScrolledTo = ti.current; }
    }
  }
  let lastScrolledTo = null;

  // Scroll so `row` sits in the middle of `container`. Near the top/bottom of the list the
  // scroll position is clamped, so the row moves toward the edge instead.
  function centerInView(container, row, smooth) {
    const c = container.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const max = container.scrollHeight - container.clientHeight;
    const target = Math.max(0, Math.min(max, container.scrollTop + (r.top - c.top) - (c.height - r.height) / 2));
    if (Math.abs(target - container.scrollTop) < 2) return;
    try { container.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' }); }
    catch (e) { container.scrollTop = target; }
  }

  // ================================================================
  //  Drag & drop (pointer events: works for mouse and touch)
  // ================================================================
  function startDrag(e, id) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const row = handle.closest('.row');
    const list = $('#orderList');
    const rect = row.getBoundingClientRect();
    const ph = el('div', { class: 'row-placeholder', style: `height:${rect.height}px` });
    list.insertBefore(ph, row);
    Object.assign(row.style, {
      position: 'fixed', left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', zIndex: 50,
    });
    row.classList.add('dragging');
    drag = {
      id, row, ph, list, handle, raf: 0, remove: false,
      offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top,
      startX: e.clientX, x: e.clientX, y: e.clientY, width: rect.width,
    };
    $('#trashZone').classList.remove('hidden', 'active');
    try { handle.setPointerCapture(e.pointerId); } catch (e) { /* ignore */ }
    handle.addEventListener('pointermove', onDragMove);
    handle.addEventListener('pointerup', onDragEnd);
    handle.addEventListener('pointercancel', onDragEnd);
    drag.raf = requestAnimationFrame(autoScroll);
  }
  function onDragMove(e) {
    if (!drag) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    positionDrag();
  }
  // Drop on the trash strip at the right edge, or fling sideways off the list, to remove.
  function wantsRemove() {
    const t = $('#trashZone').getBoundingClientRect();
    const overTrash = drag.x >= t.left;
    const flung = Math.abs(drag.x - drag.startX) > Math.min(220, drag.width * 0.35);
    return overTrash || flung;
  }
  function positionDrag() {
    const { row, ph, list, offsetX, offsetY, x, y } = drag;
    row.style.top = (y - offsetY) + 'px';
    row.style.left = (x - offsetX) + 'px';
    drag.remove = wantsRemove();
    row.classList.toggle('will-remove', drag.remove);
    $('#trashZone').classList.toggle('active', drag.remove);
    if (drag.remove) return; // keep the placeholder where it was
    let before = null;
    for (const o of list.querySelectorAll('.row:not(.dragging)')) {
      const r = o.getBoundingClientRect();
      if (y < r.top + r.height / 2) { before = o; break; }
    }
    if (before) { if (ph.nextElementSibling !== before) list.insertBefore(ph, before); }
    else list.appendChild(ph);
  }
  function autoScroll() {
    if (!drag) return;
    const main = $('#main');
    const r = main.getBoundingClientRect();
    const m = 70;
    let dy = 0;
    if (!drag.remove) {
      if (drag.y < r.top + m) dy = -Math.ceil((r.top + m - drag.y) / 5);
      else if (drag.y > r.bottom - m) dy = Math.ceil((drag.y - (r.bottom - m)) / 5);
    }
    if (dy) { main.scrollBy(0, dy); positionDrag(); }
    drag.raf = requestAnimationFrame(autoScroll);
  }
  function onDragEnd() {
    const d = drag;
    if (!d) return;
    drag = null;
    cancelAnimationFrame(d.raf);
    d.handle.removeEventListener('pointermove', onDragMove);
    d.handle.removeEventListener('pointerup', onDragEnd);
    d.handle.removeEventListener('pointercancel', onDragEnd);
    $('#trashZone').classList.add('hidden');

    let nextEl = d.ph.nextElementSibling;
    while (nextEl && (nextEl === d.row || !nextEl.classList.contains('row'))) nextEl = nextEl.nextElementSibling;
    const beforeId = nextEl ? nextEl.dataset.id : null;
    d.ph.remove();
    d.row.removeAttribute('style');
    d.row.classList.remove('dragging', 'will-remove');

    if (d.remove) {
      removeCombatant(d.id); // has Undo, and passes the turn on if needed
    } else {
      const old = placedList().map((c) => c.id);
      const ids = old.filter((x) => x !== d.id);
      let idx = beforeId ? ids.indexOf(beforeId) : ids.length;
      if (idx < 0) idx = ids.length;
      ids.splice(idx, 0, d.id);
      commitMove(d.id, ids);
    }
    renderQueued = false;
    render();
  }

  // ================================================================
  //  Modals
  // ================================================================
  let modal = null;

  function openModal({ title, body, footer, cls, refresh, locked }) {
    closeModal(true);
    const box = el('div', { class: 'modal ' + (cls || '') },
      el('div', { class: 'modal-head' },
        el('h3', null, title),
        !locked && el('button', { class: 'icon-btn', title: 'Close', onclick: () => closeModal() }, '✕')),
      el('div', { class: 'modal-body' }, body),
      footer && el('div', { class: 'modal-foot' }, footer));
    const back = el('div', { class: 'backdrop' }, box);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) back.dataset.down = '1'; });
    back.addEventListener('click', (e) => { if (!locked && e.target === back && back.dataset.down) closeModal(); delete back.dataset.down; });
    $('#modalRoot').appendChild(back);
    modal = { back, refresh, onClose: null, keydown: null, locked: !!locked };
    return modal;
  }
  function closeModal() {
    if (!modal) return;
    const m = modal;
    modal = null;
    m.back.remove();
    if (m.onClose) m.onClose();
  }

  function typedTitle(c, text) {
    return el('span', { class: `title-typed t-${c.type || 'enemy'}` }, el('span', { class: 'dot' }), `${c.name || '?'} — ${text}`);
  }

  function typePicker(initial, onChange) {
    let cur = initial;
    const wrap = el('div', { class: 'seg' });
    const draw = () => wrap.replaceChildren(...TYPE_KEYS.map((k) =>
      el('button', {
        class: `seg-btn t-${k}${k === cur ? ' on' : ''}`, type: 'button',
        onclick: () => { cur = k; draw(); onChange(k); },
      }, TYPES[k].label)));
    draw();
    return wrap;
  }

  function toggleRow(label, desc, initial, onChange) {
    const input = el('input', { type: 'checkbox', checked: initial, onchange: () => onChange(input.checked) });
    return el('label', { class: 'toggle-row' },
      el('span', { class: 'toggle-text' }, el('span', { class: 'toggle-label' }, label), desc && el('span', { class: 'muted small' }, desc)),
      input, el('span', { class: 'switch' }));
  }

  function field(label, ...content) {
    return el('div', { class: 'field' }, el('div', { class: 'field-label' }, label), content);
  }

  // ---------- number keypad ----------
  function keypad(initial, onChange, onEnter) {
    let val = initial == null ? '' : String(initial);
    let fresh = true;
    const display = el('div', { class: 'kp-display' });
    const upd = () => {
      display.textContent = val === '' ? '–' : val;
      display.classList.toggle('empty', val === '');
      onChange(val);
    };
    const press = (k) => {
      if (k === '⌫') val = val.slice(0, -1);
      else if (k === '±') val = val.startsWith('-') ? val.slice(1) : '-' + val;
      else {
        if (fresh) val = val.startsWith('-') && val.length === 1 ? '-' : '';
        if (val.replace('-', '').length >= 2) return;
        val += k;
      }
      fresh = false;
      upd();
    };
    const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '±', '0', '⌫'];
    const grid = el('div', { class: 'kp-grid' }, keys.map((k) =>
      el('button', { class: 'kp-key' + (/\d/.test(k) ? '' : ' kp-fn'), type: 'button', onclick: () => press(k) }, k)));
    upd();
    return {
      el: el('div', { class: 'kp' }, display, grid),
      keydown(e) {
        if (/^\d$/.test(e.key)) { press(e.key); e.preventDefault(); }
        else if (e.key === 'Backspace') { press('⌫'); e.preventDefault(); }
        else if (e.key === '-') { press('±'); e.preventDefault(); }
        else if (e.key === 'Enter' && onEnter) { onEnter(); e.preventDefault(); }
      },
    };
  }

  function openKeypad(id) {
    const c = state.combatants[id];
    if (!c) return;
    let val = typeof c.init === 'number' ? String(c.init) : '';
    const nextPending = () => pendingList().filter(isVisible).find((p) => p.id !== id);
    const submit = async (goNext) => {
      const n = parseInt(val, 10);
      const np = goNext ? nextPending() : null;
      closeModal();
      if (isNaN(n)) return;
      const ok = await setInitiative(id, n);
      if (ok && np) openKeypad(np.id);
    };
    const kp = keypad(c.init, (v) => { val = v; }, () => submit(!!nextPending()));
    const np = nextPending();
    const m = openModal({
      title: typedTitle(Object.assign({}, c), 'initiative'),
      body: kp.el,
      cls: 'kp-modal',
      footer: [
        el('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
        typeof c.init === 'number' && el('button', { class: 'btn', onclick: () => { closeModal(); clearInitiative(id); } }, 'Clear'),
        el('button', { class: 'btn primary', onclick: () => submit(false) }, 'Set'),
        np && el('button', { class: 'btn primary', onclick: () => submit(true) }, 'Set & next ▶'),
      ],
    });
    m.keydown = kp.keydown;
  }

  // ---------- add combatant ----------
  function openAdd(prefill = {}) {
    let type = prefill.type || 'enemy';
    let hidden = !!prefill.hidden;
    let saveParty = false;
    let initVal = '';
    const name = el('input', {
      class: 'input', placeholder: 'Name (e.g. Goblin 1)', value: prefill.name || '',
      maxlength: 40, autocomplete: 'off', enterkeyhint: 'done',
    });
    const partyRow = toggleRow('Save to party', 'Remember for future sessions', false, (v) => { saveParty = v; });
    const syncPartyRow = () => { partyRow.style.display = type === 'pc' || type === 'ally' ? '' : 'none'; };
    // Max HP (DM screens with HP tracking on; not for players' characters)
    const hpInput = el('input', {
      class: 'input hp-input', type: 'number', inputmode: 'numeric', min: '1', max: '9999',
      placeholder: 'e.g. 7', value: prefill.maxHp ? String(prefill.maxHp) : '',
    });
    const hpField = field('Max HP', hpInput);
    let bloodSecret = !!prefill.hideBloodied;
    const bloodRow = toggleRow('Keep bloodied secret', 'Players won’t see blood on this creature', bloodSecret, (v) => { bloodSecret = v; });
    const syncBloodRow = () => { bloodRow.style.display = bloodToggleShown({ type }) ? '' : 'none'; };
    syncBloodRow();
    const syncHpField = () => { hpField.style.display = showHp() && canHaveHp({ type }) ? '' : 'none'; };
    const typeSel = typePicker(type, (t) => { type = t; syncPartyRow(); syncHpField(); syncBloodRow(); });
    syncPartyRow();
    syncHpField();

    const submit = async (another) => {
      const nm = name.value.trim();
      if (!nm) { name.focus(); name.classList.remove('shake'); void name.offsetWidth; name.classList.add('shake'); return; }
      const n = parseInt(initVal, 10);
      const maxHp = showHp() && canHaveHp({ type }) ? parseInt(hpInput.value, 10) : NaN;
      closeModal();
      let partyId = null;
      if (saveParty && (type === 'pc' || type === 'ally')) {
        partyId = uid();
        store.update({ [`party/${partyId}`]: { name: nm, type } });
      }
      await addCombatant({ name: nm, type, init: isNaN(n) ? null : n, hidden, partyId, maxHp: maxHp > 0 ? maxHp : null, hideBloodied: bloodSecret && bloodToggleShown({ type }) });
      // "Add & another": same type, hidden flag and HP; name bumped (Goblin 1 → Goblin 2)
      if (another) openAdd({ type, hidden, name: bumpName(nm), maxHp: maxHp > 0 ? maxHp : null, hideBloodied: bloodSecret });
    };
    const kp = keypad(null, (v) => { initVal = v; }, () => submit(false));
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); name.blur(); } });
    hpInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); hpInput.blur(); } });

    const m = openModal({
      title: 'Add combatant',
      cls: 'wide',
      body: el('div', { class: 'add-grid' },
        el('div', { class: 'add-left' },
          field('Name', name),
          field('Type', typeSel),
          hpField,
          bloodRow,
          prefs.dm && toggleRow('Hidden from players', 'Only visible on DM screens until revealed', hidden, (v) => { hidden = v; }),
          partyRow),
        el('div', { class: 'add-right' },
          field('Initiative', el('span', { class: 'muted small' }, 'Leave empty to enter later'), kp.el))),
      footer: [
        el('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
        el('button', { class: 'btn', onclick: () => submit(true) }, 'Add & another'),
        el('button', { class: 'btn primary', onclick: () => submit(false) }, 'Add'),
      ],
    });
    m.keydown = kp.keydown;
    if (matchMedia('(pointer: fine)').matches) { name.focus(); name.select(); }
  }

  // ---------- edit combatant ----------
  function openEdit(id) {
    const c = state.combatants[id];
    if (!c) return;
    let type = c.type || 'enemy';
    let hidden = !!c.hidden;
    let bloodSecret = !!c.hideBloodied;
    const name = el('input', { class: 'input', value: c.name || '', maxlength: 40, autocomplete: 'off', enterkeyhint: 'done' });
    const hpEditable = showHp() && canHaveHp(c);
    const maxIn = el('input', { class: 'input hp-input', type: 'number', inputmode: 'numeric', min: '1', value: hasHp(c) ? String(c.maxHp) : '' });
    const curIn = el('input', { class: 'input hp-input', type: 'number', inputmode: 'numeric', min: '0', value: hasHp(c) ? String(curHp(c)) : '' });
    const tmpIn = el('input', { class: 'input hp-input', type: 'number', inputmode: 'numeric', min: '0', value: tempHp(c) ? String(tempHp(c)) : '' });
    const save = () => {
      if (!state.combatants[id]) { closeModal(); return; }
      const nm = name.value.trim();
      const paths = {};
      if (nm && nm !== c.name) paths[`combatants/${id}/name`] = nm;
      if (type !== c.type) paths[`combatants/${id}/type`] = type;
      if (hidden !== !!c.hidden) paths[`combatants/${id}/hidden`] = hidden || null;
      if (bloodSecret !== !!c.hideBloodied) paths[`combatants/${id}/hideBloodied`] = bloodSecret || null;
      if (hpEditable) {
        const mx = parseInt(maxIn.value, 10);
        let cur = parseInt(curIn.value, 10);
        if (mx > 0) {
          if (isNaN(cur) || !hasHp(c)) cur = mx;
          cur = Math.max(0, Math.min(mx, cur));
          if (mx !== c.maxHp) paths[`combatants/${id}/maxHp`] = mx;
          if (cur !== curHp(c)) paths[`combatants/${id}/hp`] = cur;
          const tmp = parseInt(tmpIn.value, 10);
          const newTmp = tmp > 0 ? tmp : 0;
          if (newTmp !== tempHp(c)) paths[`combatants/${id}/tempHp`] = newTmp || null;
        } else if (!maxIn.value.trim() && hasHp(c)) {
          paths[`combatants/${id}/maxHp`] = null;
          paths[`combatants/${id}/hp`] = null;
        }
      }
      if (Object.keys(paths).length) store.update(paths);
      closeModal();
    };
    const act = (fn) => () => { save(); fn(); };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });

    const hasInit = typeof c.init === 'number';
    const canSaveParty = (type === 'pc' || type === 'ally') && !c.partyId;

    openModal({
      title: typedTitle(c, 'edit'),
      body: el('div', null,
        field('Name', name),
        field('Type', typePicker(type, (t) => { type = t; })),
        prefs.dm && toggleRow('Hidden from players', 'Only visible on DM screens', hidden, (v) => { hidden = v; }),
        bloodToggleShown(c) && toggleRow('Keep bloodied secret', 'Players won’t see blood on this creature', bloodSecret, (v) => { bloodSecret = v; }),
        hpEditable && el('div', { class: 'hp-edit-row' },
          field('Current HP', curIn), field('Max HP', maxIn), field('Temp HP', tmpIn)),
        field('Initiative',
          el('div', { class: 'inline' },
            el('span', { class: 'big-num' }, hasInit ? String(c.init) : 'not set'),
            el('button', { class: 'btn', onclick: act(() => openKeypad(id)) }, hasInit ? 'Change' : 'Set'))),
        el('div', { class: 'action-list' },
          el('button', { class: 'btn', onclick: act(() => openConditions(id)) }, '✚ Conditions'),
          el('button', { class: 'btn', onclick: act(() => duplicateCombatant(id)) }, '⧉ Duplicate'),
          hasInit && el('button', { class: 'btn', onclick: act(() => moveToEnd(id)) }, '⤓ Move to end of round'),
          hasInit && trackingOn() && el('button', { class: 'btn', onclick: act(() => setCurrent(id)) }, '▶ Make it their turn'),
          canSaveParty && el('button', {
            class: 'btn',
            onclick: act(() => {
              const pid = uid();
              store.update({ [`party/${pid}`]: { name: name.value.trim() || c.name, type }, [`combatants/${id}/partyId`]: pid });
              toast('Saved to party');
            }),
          }, '★ Save to party'),
          el('button', { class: 'btn danger', onclick: () => { closeModal(); removeCombatant(id); } }, '🗑 Remove'))),
      footer: [
        el('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
        el('button', { class: 'btn primary', onclick: save }, 'Save'),
      ],
    });
  }

  // ---------- conditions ----------
  function stepper(value, fmt, onChange, min = 0, max = 99) {
    return el('span', { class: 'stepper' },
      el('button', { class: 'step-btn', type: 'button', onclick: () => onChange(Math.max(min, value - 1)) }, '−'),
      el('span', { class: 'step-val' }, fmt(value)),
      el('button', { class: 'step-btn', type: 'button', onclick: () => onChange(Math.min(max, value + 1)) }, '+'));
  }

  function openConditions(id) {
    if (!state.combatants[id]) return;
    let duration = 0;
    let pendingChoice = null; // condition name waiting for its extra choice (e.g. Hex → ability)
    let manageSaved = false;
    const applied = el('div', { class: 'applied' });
    const grid = el('div', { class: 'cond-grid' });
    const choiceBox = el('div', { class: 'choice-box hidden' });
    const durBox = el('div', { class: 'dur-box' });
    const manageBtn = el('button', { class: 'btn small' });
    const custom = el('input', { class: 'input', placeholder: 'Custom (e.g. Blessed, Marked)', maxlength: 30, enterkeyhint: 'done' });
    const fmtRounds = (r) => (r > 0 ? `${r} rnd` : '∞');
    const base = `combatants/${id}/conditions`;

    const add = (nm, detail) => {
      nm = nm.trim();
      if (!nm) return;
      store.update({
        [`${base}/${uid()}`]: cleanObj({
          name: nm,
          detail: detail || null,
          rounds: trackingOn() && duration > 0 ? duration : null,
          level: nm === 'Exhaustion' ? 1 : null,
        }),
      });
    };
    const savedList = () => Object.entries(state.savedConditions)
      .sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
    const isKnown = (nm) => CONDITIONS.some((x) => x.toLowerCase() === nm.toLowerCase())
      || savedList().some(([, s]) => (s.name || '').toLowerCase() === nm.toLowerCase());
    const addCustom = (save) => {
      const nm = custom.value.trim();
      if (!nm) { custom.focus(); return; }
      add(nm);
      if (save && !isKnown(nm)) {
        store.update({ [`savedConditions/${uid()}`]: { name: nm } });
        toast(`“${nm}” saved to the condition list`);
      }
      custom.value = '';
    };
    custom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(false); } });
    manageBtn.addEventListener('click', () => { manageSaved = !manageSaved; refresh(); });

    function refresh() {
      const c = state.combatants[id];
      if (!c) { closeModal(); return; }
      const conds = Object.entries(c.conditions || {});
      fill(applied,
        conds.length ? null : el('div', { class: 'muted small' }, 'No conditions.'),
        conds.map(([cid, cd]) => el('div', { class: 'applied-row' },
          el('span', { class: 'chip' + (cd.name === 'Concentrating' ? ' chip-conc' : '') }, condText(Object.assign({}, cd, { level: null }))),
          cd.name === 'Exhaustion' && stepper(cd.level || 1, (v) => 'Lvl ' + v,
            (v) => store.update({ [`${base}/${cid}/level`]: v }), 1, 6),
          trackingOn() && stepper(cd.rounds || 0, fmtRounds,
            (v) => store.update({ [`${base}/${cid}/rounds`]: v > 0 ? v : null })),
          el('span', { class: 'spacer' }),
          el('button', { class: 'icon-btn', title: 'Remove', onclick: () => store.update({ [`${base}/${cid}`]: null }) }, '✕'))));

      const have = new Map(conds.map(([cid, cd]) => [cd.name, cid]));
      const toggle = (nm) => {
        if (have.has(nm)) { store.update({ [`${base}/${have.get(nm)}`]: null }); return; }
        if (CONDITION_CHOICES[nm]) { pendingChoice = pendingChoice === nm ? null : nm; refresh(); return; }
        add(nm);
      };
      const saved = savedList();
      fill(grid,
        CONDITIONS.map((nm) => el('button', {
          class: 'cond-opt' + (have.has(nm) ? ' on' : '') + (pendingChoice === nm ? ' choosing' : ''), type: 'button',
          onclick: () => toggle(nm),
        }, nm)),
        saved.map(([sid, s]) => el('button', {
          class: 'cond-opt saved' + (have.has(s.name) && !manageSaved ? ' on' : '') + (manageSaved ? ' deleting' : ''), type: 'button',
          title: manageSaved ? 'Delete from saved list' : 'Saved condition',
          onclick: () => {
            if (!manageSaved) { toggle(s.name); return; }
            store.update({ [`savedConditions/${sid}`]: null });
            toast(`Removed “${s.name}” from saved conditions`, {
              action: 'Undo', onAction: () => store.update({ [`savedConditions/${sid}`]: { name: s.name } }),
            });
          },
        }, manageSaved ? '✕ ' + s.name : '★ ' + s.name)));

      const ch = pendingChoice && CONDITION_CHOICES[pendingChoice];
      choiceBox.classList.toggle('hidden', !ch);
      fill(choiceBox, ch && [
        el('div', { class: 'choice-prompt' }, ch.prompt),
        el('div', { class: 'inline' },
          ch.choices.map((opt) => el('button', {
            class: 'btn choice-btn', type: 'button',
            onclick: () => { const nm = pendingChoice; pendingChoice = null; add(nm, opt); refresh(); },
          }, opt)),
          el('button', { class: 'btn small', type: 'button', onclick: () => { pendingChoice = null; refresh(); } }, 'Cancel')),
      ]);

      manageBtn.classList.toggle('hidden', !saved.length);
      manageBtn.textContent = manageSaved ? 'Done managing' : `Manage saved (${saved.length})`;
      fill(durBox, trackingOn()
        ? el('div', { class: 'inline' }, el('span', { class: 'muted' }, 'Duration for new conditions:'),
          stepper(duration, fmtRounds, (v) => { duration = v; refresh(); }))
        : null);
    }

    const c = state.combatants[id];
    openModal({
      title: typedTitle(c, 'conditions'),
      cls: 'wide',
      refresh,
      body: el('div', null,
        applied, durBox, grid, choiceBox,
        el('div', { class: 'inline' }, custom,
          el('button', { class: 'btn', onclick: () => addCustom(false) }, 'Add'),
          el('button', { class: 'btn', title: 'Add, and keep it in the list for next time', onclick: () => addCustom(true) }, 'Add & save ★')),
        el('div', { class: 'inline', style: 'margin-top:.5rem' }, manageBtn),
        trackingOn() && el('p', { class: 'muted small' }, 'Durations count down at the end of this creature\'s turn.')),
      footer: [el('button', { class: 'btn primary', onclick: () => closeModal() }, 'Done')],
    });
    refresh();
  }

  // ---------- party ----------
  function openParty() {
    const list = el('div', { class: 'party-list' });
    let type = 'pc';
    const name = el('input', { class: 'input', placeholder: 'Character name', maxlength: 40, autocomplete: 'off', enterkeyhint: 'done' });
    const addBtn = el('button', { class: 'btn primary' }, 'Save');
    const addMember = () => {
      const nm = name.value.trim();
      if (!nm) return;
      store.update({ [`party/${uid()}`]: { name: nm, type } });
      name.value = '';
      name.focus();
    };
    addBtn.addEventListener('click', addMember);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addMember(); } });
    const allBtn = el('button', { class: 'btn primary', onclick: () => { addParty(); closeModal(); } }, 'Add all to encounter');

    function refresh() {
      const present = new Set(Object.values(state.combatants).map((c) => c.partyId).filter(Boolean));
      const entries = Object.entries(state.party).sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
      fill(list,
        entries.length ? null : el('p', { class: 'muted' }, 'No saved characters yet. Add your players below.'),
        entries.map(([pid, p]) => el('div', { class: `party-row t-${p.type || 'pc'}` },
          el('span', { class: 'dot' }),
          el('span', { class: 'party-name' }, p.name),
          present.has(pid)
            ? el('span', { class: 'muted small' }, 'in encounter')
            : el('button', { class: 'btn small', onclick: () => addParty(pid) }, 'Add'),
          el('button', {
            class: 'icon-btn', title: 'Delete from party',
            onclick: () => { if (confirm(`Remove ${p.name} from the saved party?`)) store.update({ [`party/${pid}`]: null }); },
          }, '✕'))));
      const missing = partyMissing().length;
      allBtn.disabled = !missing;
      allBtn.textContent = missing ? `Add all to encounter (${missing})` : 'Everyone is in the encounter';
    }

    openModal({
      title: 'Saved party',
      refresh,
      body: el('div', null,
        list,
        el('div', { class: 'field-label' }, 'Add a character'),
        el('div', { class: 'inline' }, name, addBtn),
        el('div', { class: 'seg-mini' }, typePicker('pc', (t) => { type = t; }))),
      footer: [el('button', { class: 'btn', onclick: () => closeModal() }, 'Close'), allBtn],
    });
    refresh();
  }

  // ---------- encounter menu ----------
  function openEncounterMenu() {
    const item = (icon, label, desc, fn, cls) => el('button', {
      class: 'menu-item ' + (cls || ''), onclick: () => { closeModal(); fn(); },
    }, el('span', { class: 'menu-icon' }, icon), el('span', null, el('span', { class: 'menu-label' }, label), desc && el('span', { class: 'muted small' }, desc)));
    const missing = partyMissing().length;
    openModal({
      title: 'Encounter',
      body: el('div', { class: 'menu' },
        missing > 0 && item('★', `Add saved party (${missing})`, 'Adds players who aren\'t in yet', () => addParty()),
        item('⇅', 'Sort by initiative', 'Undo manual drag-and-drop changes', sortByInitiative),
        trackingOn() && !state.turn.active && item('▶', 'Start combat', 'Round 1, first in order', startCombat),
        trackingOn() && state.turn.active && item('■', 'Stop turn tracking', 'Clears round & current turn', endCombat),
        item('✚', 'Clear all conditions', null, clearAllConditions),
        item('⚑', 'Remove all except players', 'Keeps players and saved party members', removeAllExceptPlayers),
        item('↻', 'New encounter', 'Remove non-players and reset players\' initiative', newEncounter),
        item('🗑', 'Remove everyone', null, clearEverything, 'danger-text')),
      footer: [el('button', { class: 'btn', onclick: () => closeModal() }, 'Close')],
    });
  }

  // ---------- role (DM / players) ----------
  function setRole(dm) {
    prefs.dm = dm;
    LS.set('dm', dm);
    if (pipWin && !pipWin.closed) pipWin.document.body.classList.toggle('dm', dm);
    render();
    toast(dm ? 'This device is now the DM screen — hidden enemies are visible' : 'This device is now the players\' screen');
  }

  function roleCard(dm, onPicked) {
    const on = prefs.dm === dm;
    return el('button', {
      class: `role-card ${dm ? 'role-dm' : 'role-players'}${on ? ' on' : ''}`,
      onclick: () => {
        if (prefs.dm !== dm) setRole(dm);
        if (onPicked) onPicked();
      },
    },
    el('span', { class: 'role-icon' }, dm ? '🛡' : '🎲'),
    el('span', { class: 'role-name' }, dm ? 'Dungeon Master' : 'Players'),
    el('span', { class: 'small' }, dm
      ? 'Sees hidden enemies and can hide / reveal them. Don\'t pick this on the players\' tablet.'
      : 'Hidden enemies are never shown on this device.'),
    on && el('span', { class: 'role-current' }, '✓ current'));
  }

  function roleButtons(onPicked) {
    return el('div', { class: 'role-cards' }, roleCard(false, onPicked), roleCard(true, onPicked));
  }

  function openRoleChooser() {
    const m = openModal({
      title: 'Who is using this device?',
      body: el('div', null,
        roleButtons(() => closeModal()),
        el('p', { class: 'muted small' }, 'Saved on this device only. You can change it any time by tapping the badge at the top.')),
    });
    // If closed without choosing on first visit, default to the safe option.
    m.onClose = () => { if (prefs.dm === null) setRole(false); };
  }

  // ---------- table (room) code ----------
  function askRoomCode() {
    return new Promise((resolve) => {
      const input = el('input', {
        class: 'input room-input', placeholder: 'e.g. owlbear-pancakes-77', autocomplete: 'off',
        autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go',
      });
      const err = el('div', { class: 'small danger-text' });
      const go = () => {
        const raw = input.value.trim();
        if (raw.length < 4) { err.textContent = 'Please enter at least 4 characters.'; input.focus(); return; }
        const r = cleanRoom(raw);
        LS.set('room', r);
        closeModal();
        resolve(r);
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      openModal({
        title: '🔑 Enter your table code',
        locked: true,
        body: el('div', null,
          el('p', null, 'Every device that enters the same code shares the same initiative table.'),
          input, err,
          el('p', { class: 'muted small' },
            'First time? Make up a code that\'s hard to guess and enter the same one on the tablet and the PC. ',
            'Not case-sensitive. You\'re only asked once per device — change it later in ⚙ Settings.')),
        footer: [el('button', { class: 'btn primary', onclick: go }, 'Join table')],
      });
      setTimeout(() => input.focus(), 50);
    });
  }

  // ---------- tables (switch between parties) ----------
  // List of tables this device has used — kept on this device only.
  function knownTables() { return LS.get('tables', []); }
  function rememberTable(code, name) {
    const list = knownTables();
    const i = list.findIndex((t) => t.code === code);
    if (i >= 0) { if (name !== undefined) list[i].name = name; }
    else list.unshift({ code, name: name || '' });
    LS.set('tables', list.slice(0, 30));
  }
  function forgetTable(code) { LS.set('tables', knownTables().filter((t) => t.code !== code)); }
  function tableLabel(t) { return t.name || t.code; }
  function switchTable(code) {
    code = cleanRoom(code);
    rememberTable(code);
    if (code === prefs.room) { closeModal(); return; }
    LS.set('room', code);
    location.href = location.pathname;
  }

  function openTables() {
    const nameInput = el('input', {
      class: 'input', value: state.meta.name || '', maxlength: 40, autocomplete: 'off',
      placeholder: 'Nickname, e.g. Thursday group', enterkeyhint: 'done',
    });
    const saveName = () => {
      const nm = nameInput.value.trim();
      store.update({ 'meta/name': nm || null });
      rememberTable(prefs.room, nm);
      toast(nm ? `Table named “${nm}”` : 'Table name cleared');
      render();
    };
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveName(); nameInput.blur(); } });

    const codeInput = el('input', {
      class: 'input', placeholder: 'Table code', autocomplete: 'off', autocapitalize: 'none',
      autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go',
    });
    const join = () => {
      if (codeInput.value.trim().length < 4) { toast('Code must be at least 4 characters'); return; }
      switchTable(codeInput.value);
    };
    codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); join(); } });

    const others = knownTables().filter((t) => t.code !== prefs.room);
    const list = el('div', { class: 'table-list' });
    const drawList = () => fill(list,
      knownTables().filter((t) => t.code !== prefs.room).length ? null : el('p', { class: 'muted small' }, 'No other tables on this device yet.'),
      knownTables().filter((t) => t.code !== prefs.room).map((t) => el('div', { class: 'table-row' },
        el('button', { class: 'table-pick', onclick: () => switchTable(t.code) },
          el('span', { class: 'table-name' }, tableLabel(t)),
          t.name && el('span', { class: 'muted small' }, t.code)),
        el('button', {
          class: 'icon-btn', title: 'Forget on this device (the table itself is kept)',
          onclick: () => { forgetTable(t.code); drawList(); },
        }, '✕'))));
    drawList();

    openModal({
      title: '🗂 Tables',
      body: el('div', null,
        el('h4', null, 'Current table'),
        el('div', { class: 'muted small', style: 'margin-bottom:.8rem' }, 'Code: ', el('code', null, prefs.room)),
        field('Name (shown on all devices at this table)', el('div', { class: 'inline' }, nameInput,
          el('button', { class: 'btn', onclick: saveName }, 'Save'))),
        el('h4', null, others.length ? 'Switch to' : 'Other tables'),
        list,
        el('h4', null, 'Join or create a table'),
        el('div', { class: 'inline' }, codeInput, el('button', { class: 'btn primary', onclick: join }, 'Join')),
        el('p', { class: 'muted small' },
          'A new code creates a new, empty table. Each device switches on its own — remember to switch the tablet too.')),
      footer: [el('button', { class: 'btn', onclick: () => closeModal() }, 'Close')],
    });
  }

  // ---------- settings ----------
  function openSettings() {
    const shareUrl = location.origin + location.pathname + '?room=' + encodeURIComponent(prefs.room);
    const synced = store instanceof FirebaseStore;
    openModal({
      title: 'Settings',
      body: el('div', null,
        el('h4', null, 'Table (shared by all devices)'),
        toggleRow('Turn tracking', 'Highlight current & next, round counter, condition durations', trackingOn(),
          (v) => store.update({ 'settings/turnTracking': v })),
        toggleRow('HP tracking', 'DM screens can track HP of enemies & NPCs. Players never see the numbers.', hpOn(),
          (v) => { store.update({ 'settings/hpTracking': v }); openSettings(); }),
        hpOn() && el('div', { class: 'sub-settings' },
          toggleRow('Remove at 0 HP', 'Creatures are removed automatically when they drop to 0 (with Undo)',
            !!state.settings.hpAutoRemove, (v) => store.update({ 'settings/hpAutoRemove': v })),
          toggleRow('Show “bloodied” to players', 'Blood appears on creatures below half HP',
            !!state.settings.bloodied, (v) => store.update({ 'settings/bloodied': v }))),
        el('h4', null, 'This device'),
        field('Who uses this device?', roleButtons(() => openSettings())),
        toggleRow('Keep screen awake', 'Stops the screen from turning off while this app is open', prefs.awake, (v) => {
          prefs.awake = v; LS.set('awake', v);
          if (v) keepAwake.enable(); else keepAwake.disable();
        }),
        field('Text size',
          el('div', { class: 'inline' },
            ...[0.85, 1, 1.15, 1.3].map((s) => el('button', {
              class: 'btn small' + (Math.abs(prefs.scale - s) < 0.01 ? ' primary' : ''),
              onclick: () => { prefs.scale = s; LS.set('scale', s); applyScale(); openSettings(); },
            }, { 0.85: 'S', 1: 'M', 1.15: 'L', 1.3: 'XL' }[s])))),
        el('h4', null, 'Sync'),
        el('p', { class: 'small' }, synced
          ? '✅ Synced through Firebase. Every device using the same room sees the same table.'
          : '⚠ Local mode: data stays in this browser only. Fill in firebase-config.js to sync devices (see SETUP.md).'),
        field('Table',
          el('div', { class: 'inline' },
            el('span', { class: 'table-current' }, state.meta.name || prefs.room),
            el('button', { class: 'btn', onclick: openTables }, 'Change / rename…'))),
        el('p', { class: 'muted small' }, 'Shortcut link that joins this table directly (keep it private): ',
          el('code', { class: 'select-all' }, shareUrl)),
        el('h4', null, 'Tips'),
        el('ul', { class: 'small tips' },
          el('li', null, 'Mini view (⧉): in Chrome on a PC it opens a small window that stays on top of other windows.'),
          el('li', null, 'Tablet: Chrome menu ⋮ → “Add to Home screen” to open it like an app.'),
          el('li', null, 'Keyboard (PC): A = add, N / → = next turn, P / ← = previous turn.')),
        el('p', { class: 'muted small' }, `Version ${APP_VERSION}`)),
      footer: [el('button', { class: 'btn primary', onclick: () => closeModal() }, 'Done')],
    });
  }

  function applyScale() {
    document.documentElement.style.setProperty('--scale', prefs.scale);
    if (pipWin && !pipWin.closed) pipWin.document.documentElement.style.setProperty('--scale', prefs.scale);
  }

  // ================================================================
  //  Mini view (Document Picture-in-Picture = always on top in Chrome)
  // ================================================================
  let pipWin = null;
  const pipSupported = 'documentPictureInPicture' in window;
  let miniHpEdit = null; // id of the creature whose HP editor is open in the mini view
  let miniHpVal = '';

  function miniHpEditor(c) {
    const has = hasHp(c);
    const input = el('input', {
      class: 'mini-hp-input', type: 'number', inputmode: 'numeric', min: '0',
      placeholder: has ? 'amount' : 'max HP', value: miniHpVal,
    });
    const done = () => { miniHpEdit = null; miniHpVal = ''; renderMini(); };
    // kind: 'dmg' | 'heal' | 'temp' | 'max'
    const apply = (kind) => {
      const n = parseInt(input.value, 10);
      if (isNaN(n) || n < 0 || (n === 0 && kind !== 'temp')) { input.focus(); return; }
      if (!hasHp(state.combatants[c.id] || {})) setMaxHp(c.id, n);
      else if (kind === 'dmg') changeHp(c.id, -n);
      else if (kind === 'heal') changeHp(c.id, n);
      else if (kind === 'temp') setTempHp(c.id, n);
      else if (kind === 'max') changeMaxHp(c.id, n);
      done();
    };
    input.addEventListener('input', () => { miniHpVal = input.value; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); apply('dmg'); } // Enter = damage (most common)
      else if (e.key === 'Escape') { e.preventDefault(); done(); }
    });
    return el('div', { class: 'mini-hp-editor' }, input,
      has
        ? [el('button', { class: 'mini-btn dmg', title: 'Damage (Enter) — uses temp HP first', onclick: () => apply('dmg') }, '− Dmg'),
          el('button', { class: 'mini-btn heal', title: 'Heal', onclick: () => apply('heal') }, '+ Heal'),
          el('button', { class: 'mini-btn temp', title: 'Set temporary HP (0 clears)', onclick: () => apply('temp') }, 'Temp'),
          el('button', { class: 'mini-btn', title: 'Set max HP', onclick: () => apply('max') }, 'Max'),
          bloodToggleShown(c) && el('button', {
            class: 'mini-btn blood-toggle' + (c.hideBloodied ? ' secret' : ''),
            title: c.hideBloodied ? 'Bloodied is secret — click to let players see it' : 'Players see when bloodied — click to keep it secret',
            onclick: () => { setBloodSecret(c.id, !c.hideBloodied); },
          }, c.hideBloodied ? '🩸 secret' : '🩸 shown')]
        : el('button', { class: 'mini-btn primary', onclick: () => apply('max') }, 'Set max'),
      el('button', { class: 'mini-btn', title: 'Close', onclick: done }, '✕'));
  }

  function miniContent() {
    const placed = placedList();
    const ti = turnInfo(placed);
    const vis = placed.filter(isVisible);
    const pendingCount = pendingList().filter(isVisible).length;
    const active = combatActive();
    return el('div', { class: 'mini' },
      el('div', { class: 'mini-head' },
        el('span', { class: 'mini-title' }, active ? `Round ${state.turn.round || 1}` : 'Initiative'),
        el('span', { class: 'spacer' }),
        active && el('button', { class: 'mini-btn', title: 'Previous turn', onclick: prevTurn }, '◀'),
        active && el('button', { class: 'mini-btn primary', title: 'Next turn', onclick: nextTurn }, 'Next ▶'),
        trackingOn() && !state.turn.active && vis.length > 0 && el('button', { class: 'mini-btn primary', onclick: startCombat }, 'Start')),
      el('div', { class: 'mini-list' }, vis.map((c) => [el('div', {
        class: `mini-row t-${c.type}${ti.current === c.id ? ' current' : ''}${ti.next === c.id ? ' next' : ''}${c.hidden ? ' is-hidden' : ''}`
          + `${isBloodied(c) ? ' bloodied' : ''}`,
        dataset: { id: c.id },
      },
      el('span', { class: 'mini-init' }, String(c.init)),
      el('span', { class: 'mini-name' }, c.name),
      c.hidden && el('button', { class: 'mini-reveal', title: 'Reveal to players', onclick: () => revealCombatant(c.id) }, '🙈 Reveal'),
      el('span', { class: 'mini-conds' }, Object.values(c.conditions).map((cd) =>
        el('span', { class: 'mini-chip' }, condText(cd) + (cd.rounds > 0 ? ` ${cd.rounds}` : '')))),
      showHp() && canHaveHp(c) && el('button', {
        class: 'mini-hp' + (hasHp(c) && curHp(c) < c.maxHp / 2 ? ' low' : '') + (miniHpEdit === c.id ? ' open' : ''),
        title: 'Damage / heal',
        onclick: () => { miniHpEdit = miniHpEdit === c.id ? null : c.id; miniHpVal = ''; renderMini(); },
      }, hasHp(c)
        ? [`${curHp(c) <= 0 ? '💀' : '❤'} ${curHp(c)}/${c.maxHp}`, tempHp(c) > 0 && el('span', { class: 'hp-temp' }, ` +${tempHp(c)}`)]
        : '❤ +HP')),
      miniHpEdit === c.id && miniHpEditor(c)])),
      pendingCount > 0 && el('div', { class: 'mini-note' }, `${pendingCount} waiting for initiative`),
      !vis.length && !pendingCount && el('div', { class: 'mini-note' }, 'No combatants yet'));
  }

  function renderMini() {
    const targets = [];
    if (pipWin && !pipWin.closed) targets.push(pipWin.document.getElementById('mini-root'));
    if (MINI_MODE) targets.push($('#miniRoot'));
    for (const root of targets) {
      if (!root) continue;
      root.replaceChildren(miniContent());
      const cur = root.querySelector('.mini-row.current');
      if (cur) centerInView(root.querySelector('.mini-list'), cur, false);
      const hpIn = root.querySelector('.mini-hp-input');
      if (hpIn) {
        const editor = hpIn.parentNode;
        if (!cur || editor.getBoundingClientRect().bottom > root.querySelector('.mini-list').getBoundingClientRect().bottom) {
          editor.scrollIntoView({ block: 'nearest' });
        }
        hpIn.focus();
      }
    }
  }

  async function openPip() {
    if (!pipSupported) {
      const url = location.pathname + '?mini=1&room=' + encodeURIComponent(prefs.room);
      window.open(url, 'initiative-mini', 'width=320,height=520');
      return;
    }
    if (pipWin && !pipWin.closed) { pipWin.close(); pipWin = null; return; }
    try {
      pipWin = await window.documentPictureInPicture.requestWindow({ width: 300, height: 440 });
    } catch (err) {
      toast('Could not open mini view: ' + err.message);
      return;
    }
    const doc = pipWin.document;
    for (const ss of document.styleSheets) {
      try {
        const css = [...ss.cssRules].map((r) => r.cssText).join('\n');
        doc.head.appendChild(Object.assign(doc.createElement('style'), { textContent: css }));
      } catch (e) {
        if (ss.href) doc.head.appendChild(Object.assign(doc.createElement('link'), { rel: 'stylesheet', href: ss.href }));
      }
    }
    doc.title = 'Initiative';
    doc.body.className = 'mini-body' + (prefs.dm ? ' dm' : '');
    doc.documentElement.style.setProperty('--scale', prefs.scale);
    doc.body.appendChild(Object.assign(doc.createElement('div'), { id: 'mini-root' }));
    doc.addEventListener('keydown', globalKeys);
    pipWin.addEventListener('pagehide', () => { pipWin = null; });
    renderMini();
  }

  // ================================================================
  //  Keep screen awake (only while this page is open and visible)
  //  1) Screen Wake Lock API (Chrome 84+, needs https)
  //  2) Fallback for older browsers: a tiny invisible muted "video"
  //     drawn from a canvas — playing video keeps Android screens on.
  // ================================================================
  const keepAwake = (function () {
    let lock = null;
    let video = null;
    let wanted = false;
    function makeVideo() {
      const c = document.createElement('canvas');
      c.width = 2; c.height = 2;
      const g = c.getContext('2d');
      let i = 0;
      const draw = () => { g.fillStyle = (i++ % 2) ? '#000' : '#111'; g.fillRect(0, 0, 2, 2); };
      draw();
      setInterval(() => { if (wanted) draw(); }, 1000);
      const v = document.createElement('video');
      v.muted = true;
      v.setAttribute('muted', '');
      v.setAttribute('playsinline', '');
      v.srcObject = c.captureStream(1);
      v.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:.01;pointer-events:none;';
      document.body.appendChild(v);
      return v;
    }
    async function enable() {
      wanted = true;
      if (document.visibilityState !== 'visible') return;
      if ('wakeLock' in navigator) {
        if (lock) return;
        try {
          lock = await navigator.wakeLock.request('screen');
          lock.addEventListener('release', () => { lock = null; });
          return;
        } catch (e) { /* fall through to video */ }
      }
      try {
        if (!video) video = makeVideo();
        if (video.paused) await video.play();
      } catch (e) { /* needs a tap first; retried on next tap */ }
    }
    function disable() {
      wanted = false;
      if (lock) { lock.release().catch(() => {}); lock = null; }
      if (video) video.pause();
    }
    // The browser drops the lock when the tab is hidden; take it again when we're back.
    document.addEventListener('visibilitychange', () => { if (wanted && document.visibilityState === 'visible') enable(); });
    return { enable, disable };
  })();

  // ================================================================
  //  Auto-update: browsers may keep old copies of the files for a while.
  //  Ask the server (bypassing the cache) for the latest version number.
  // ================================================================
  async function checkForUpdate() {
    if (location.protocol === 'file:') return;
    try {
      const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      const latest = (await r.json()).version;
      if (!(latest > APP_VERSION)) return;
      const key = 'it:reloadedFor';
      if (sessionStorage.getItem(key) === String(latest)) {
        showBanner('A new version is available. If it doesn\'t load, close the app fully and reopen it.', 'warn');
        return;
      }
      sessionStorage.setItem(key, String(latest));
      // A new URL makes the browser fetch a fresh page instead of its cached copy.
      location.replace(location.pathname + '?v=' + latest);
    } catch (e) { /* offline — try again later */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });

  // ================================================================
  //  Toasts, banner, sync status
  // ================================================================
  function toast(msg, opts = {}) {
    const ms = opts.ms || (opts.action ? 6000 : 3000);
    const t = el('div', { class: 'toast' }, el('span', null, msg),
      opts.action && el('button', { class: 'toast-btn', onclick: () => { opts.onAction(); t.remove(); } }, opts.action));
    $('#toastRoot').appendChild(t);
    setTimeout(() => t.classList.add('out'), ms);
    setTimeout(() => t.remove(), ms + 400);
  }

  function showBanner(msg, kind, dismissKey) {
    const b = $('#banner');
    b.className = 'banner ' + (kind || '');
    b.replaceChildren(el('span', null, msg),
      el('button', { class: 'icon-btn', title: 'Dismiss', onclick: () => { b.classList.add('hidden'); if (dismissKey) LS.set(dismissKey, true); } }, '✕'));
  }

  function setSync(status) {
    const d = $('#syncDot');
    d.className = 'sync-dot ' + status;
    d.title = {
      online: 'Synced', offline: 'Offline — changes will sync when reconnected',
      connecting: 'Connecting…', local: 'Local mode (not synced)',
    }[status] || status;
  }

  // ================================================================
  //  Keyboard
  // ================================================================
  function globalKeys(e) {
    if (modal) {
      if (e.key === 'Escape') { if (!modal.locked) closeModal(); return; }
      if (modal.keydown && !isTyping(e)) modal.keydown(e);
      return;
    }
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'a') { e.preventDefault(); openAdd(); }
    else if (combatActive() && (k === 'n' || k === 'arrowright')) { e.preventDefault(); nextTurn(); }
    else if (combatActive() && (k === 'p' || k === 'arrowleft')) { e.preventDefault(); prevTurn(); }
  }

  // ================================================================
  //  Boot
  // ================================================================
  async function boot() {
    window.__appStarted = true;
    checkForUpdate();
    applyScale();
    if (MINI_MODE) {
      document.body.classList.add('mini-body', 'mini-mode');
      $('#app').classList.add('hidden');
      $('#miniRoot').classList.remove('hidden');
      document.title = 'Initiative (mini)';
    }

    $('#btnAdd').addEventListener('click', () => openAdd());
    $('#btnParty').addEventListener('click', openParty);
    $('#btnEncounter').addEventListener('click', openEncounterMenu);
    $('#btnSettings').addEventListener('click', openSettings);
    $('#btnPip').addEventListener('click', openPip);
    $('#btnNext').addEventListener('click', nextTurn);
    $('#btnPrev').addEventListener('click', prevTurn);
    $('#btnStart').addEventListener('click', startCombat);
    $('#roleBadge').addEventListener('click', openRoleChooser);
    $('#tableName').addEventListener('click', openTables);
    document.addEventListener('keydown', globalKeys);
    if (prefs.awake && !MINI_MODE) {
      keepAwake.enable();
      // Some browsers only allow it after a tap — re-check on every tap (cheap no-op when already on).
      document.addEventListener('pointerdown', () => { if (prefs.awake) keepAwake.enable(); }, true);
    }
    if (!pipSupported && matchMedia('(pointer: coarse)').matches) $('#btnPip').classList.add('hidden');

    render();
    if (!prefs.room) prefs.room = await askRoomCode();
    rememberTable(prefs.room);

    const cfg = window.FIREBASE_CONFIG;
    if (cfg && cfg.apiKey && cfg.databaseURL) {
      try {
        await loadScript(`https://www.gstatic.com/firebasejs/${FB_VERSION}/firebase-app-compat.js`);
        await loadScript(`https://www.gstatic.com/firebasejs/${FB_VERSION}/firebase-database-compat.js`);
        store = new FirebaseStore(cfg, prefs.room);
      } catch (err) {
        showBanner('Could not reach Firebase (' + err.message + '). Running in local mode on this device only.', 'error');
        store = new LocalStore(prefs.room);
      }
    } else {
      store = new LocalStore(prefs.room);
      if (!LS.get('hideLocalBanner', false)) {
        showBanner('Local mode: not synced between devices yet. Fill in firebase-config.js (see SETUP.md).', 'warn', 'hideLocalBanner');
      }
    }
    store.onStatus(setSync);
    store.subscribe((raw) => {
      state = normalize(raw);
      const known = knownTables().find((t) => t.code === prefs.room);
      if (known && (known.name || '') !== (state.meta.name || '')) rememberTable(prefs.room, state.meta.name || '');
      render();
    }, (err) => {
      showBanner('Sync error: ' + err.message + ' — check the Firebase database rules (SETUP.md).', 'error');
    });
    if (prefs.dm === null && !MINI_MODE) openRoleChooser();
  }

  boot();
})();
