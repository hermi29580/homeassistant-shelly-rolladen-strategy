/*!
 * Shelly Rollladen Dashboard – Strategy + Cards für Home Assistant
 * ------------------------------------------------------------------
 * Erkennt Shelly 2PM (Plus 2PM, Pro 2PM, 2PM Gen3/Gen4, Wave 2PM) und
 * optional Shelly 2.5 im Cover-Modus automatisch und baut daraus ein
 * Dashboard im Layout der Homematic-Raumklima-Strategy: ein Abschnitt pro
 * Etage, darin eine Kachel pro Rollladen, oben ein Übersichtsbanner.
 *
 * Enthält:
 *   - Dashboard-Strategy:  strategy: { type: custom:shelly-covers }
 *   - View-Strategy:       (gleicher Name, für eine einzelne Ansicht)
 *   - custom:shelly-cover-card       Rollladen-Kachel (Position, Auf/Stopp/Ab, Leistung)
 *   - custom:shelly-cover-hero-card  Übersicht / Bereichs-Steuerung
 *
 * Keine Abhängigkeiten (kein HACS, kein card-mod nötig).
 */
(() => {
  const VERSION = "2.0.0";

  // ---------------------------------------------------------------- helpers
  const F = { OPEN: 1, CLOSE: 2, SET_POSITION: 4, STOP: 8, SET_TILT_POSITION: 128 };
  const has = (so, f) => ((so?.attributes?.supported_features ?? 0) & f) !== 0;

  // Plus 2PM, Pro 2PM, 2PM Gen3, 2PM Gen4, Wave 2PM (Modellname oder Modell-ID)
  const RE_2PM = /\b2PM\b|SNSW-[01]02P16EU|SPSW-\d02PE16EU|S3SW-002P16EU|S4SW-002P16EU/i;
  const RE_25 = /SHSW-25|Shelly 2\.5/i;

  const isUnavail = (so) => !so || so.state === "unavailable" || so.state === "unknown";
  const isMoving = (so) => so?.state === "opening" || so?.state === "closing";

  function position(so) {
    if (!so) return 0;
    const p = so.attributes?.current_position;
    if (typeof p === "number") return Math.max(0, Math.min(100, Math.round(p)));
    return so.state === "closed" ? 0 : 100;
  }

  function stateLabel(so) {
    if (!so) return "Nicht gefunden";
    const pos = position(so);
    switch (so.state) {
      case "opening": return "Öffnet …";
      case "closing": return "Schließt …";
      case "closed": return "Geschlossen";
      case "open": return pos > 0 && pos < 100 ? "Teilweise offen" : "Offen";
      case "unavailable": return "Nicht erreichbar";
      case "unknown": return "Unbekannt";
      default: return so.state;
    }
  }

  function relTime(iso) {
    if (!iso) return "";
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return "gerade eben";
    const m = Math.round(s / 60);
    if (m < 60) return `vor ${m} Min.`;
    const h = Math.round(m / 60);
    if (h < 24) return `vor ${h} Std.`;
    const d = Math.round(h / 24);
    return `vor ${d} ${d === 1 ? "Tag" : "Tagen"}`;
  }

  const fmtNum = (v, digits = 1) =>
    Number(v).toLocaleString("de-DE", { maximumFractionDigits: digits });
  const fmtTime = (iso) =>
    new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const num = (hass, id) => {
    const v = parseFloat(hass.states[id]?.state);
    return Number.isFinite(v) ? v : null;
  };

  function skyMode(hass) {
    const sun = hass.states["sun.sun"];
    if (!sun) {
      const h = new Date().getHours();
      return h >= 7 && h < 20 ? "day" : "night";
    }
    const el = sun.attributes?.elevation ?? 0;
    if (sun.state === "above_horizon") return el < 8 ? "dusk" : "day";
    return el > -6 ? "dusk" : "night";
  }

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const fire = (node, type, detail) =>
    node.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  const haptic = (node) => fire(node, "haptic", "light");
  const moreInfo = (node, entityId) => fire(node, "hass-more-info", { entityId });

  // ------------------------------------------------------------- detection
  function detectCovers(hass, cfg = {}) {
    const entities = hass.entities || {};
    const devices = hass.devices || {};
    const exclude = new Set(cfg.exclude || []);
    const out = new Map();

    const add = (id, reg, dev) => {
      if (out.has(id) || exclude.has(id) || !hass.states[id]) return;
      out.set(id, {
        entity_id: id,
        device_id: reg?.device_id || null,
        area_id: reg?.area_id || dev?.area_id || null,
      });
    };

    for (const reg of Object.values(entities)) {
      const id = reg.entity_id;
      if (!id?.startsWith("cover.") || reg.hidden) continue;
      const dev = reg.device_id ? devices[reg.device_id] : undefined;
      const shelly = reg.platform === "shelly" || /shelly/i.test(dev?.manufacturer || "");
      if (!shelly) continue;
      const model = [dev?.model, dev?.model_id, dev?.hw_version].filter(Boolean).join(" ");
      const ok =
        cfg.include_all_shelly === true ||
        RE_2PM.test(model) ||
        (cfg.include_shelly_25 !== false && RE_25.test(model));
      if (ok) add(id, reg, dev);
    }
    for (const id of cfg.include || []) {
      const reg = entities[id];
      add(id, reg, reg?.device_id ? devices[reg.device_id] : undefined);
    }
    return [...out.values()];
  }

  // Leistung / Energie / Temperatur / Spannung desselben Geräts finden
  function findCompanions(hass, coverId) {
    const reg = hass.entities?.[coverId];
    if (!reg?.device_id) return {};
    const objId = coverId.split(".")[1];
    const sibs = Object.values(hass.entities).filter(
      (e) => e.device_id === reg.device_id && e.entity_id.startsWith("sensor.") && !e.hidden
    );
    const pick = (dc) => {
      const c = sibs.filter((e) => hass.states[e.entity_id]?.attributes?.device_class === dc);
      if (!c.length) return undefined;
      return (c.find((e) => e.entity_id.includes(objId)) || c[0]).entity_id;
    };
    return {
      power_entity: pick("power"),
      energy_entity: pick("energy"),
      temperature_entity: pick("temperature"),
      voltage_entity: pick("voltage"),
    };
  }

  function displayName(hass, c) {
    const full = hass.states[c.entity_id]?.attributes?.friendly_name || c.entity_id;
    const area = c.area_id ? hass.areas?.[c.area_id]?.name : "";
    if (area && full.toLowerCase().startsWith(area.toLowerCase())) {
      const rest = full.slice(area.length).replace(/^[\s\-–:]+/, "");
      if (rest) return rest;
    }
    return full;
  }

  function floorIcon(level) {
    if (level == null) return "mdi:home";
    if (level < 0) return "mdi:home-floor-negative-1";
    if (level <= 3) return `mdi:home-floor-${level}`;
    return "mdi:home";
  }

  function groupCovers(hass, covers, mode = "area") {
    const groups = new Map();
    for (const c of covers) {
      const area = c.area_id ? hass.areas?.[c.area_id] : undefined;
      const floor = area?.floor_id ? hass.floors?.[area.floor_id] : undefined;
      let g;
      if (mode === "none") {
        g = { key: "all", name: "Alle Rollläden", icon: "mdi:window-shutter", order: 0 };
      } else if (mode === "floor") {
        g = floor
          ? { key: floor.floor_id, name: floor.name, icon: floor.icon || floorIcon(floor.level), order: floor.level ?? 50 }
          : { key: "_none", name: "Ohne Etage", icon: "mdi:home-outline", order: 999 };
      } else {
        g = area
          ? { key: area.area_id, name: area.name, icon: area.icon || "mdi:texture-box", order: floor?.level ?? 50 }
          : { key: "_none", name: "Ohne Bereich", icon: "mdi:help-box-outline", order: 999 };
      }
      if (!groups.has(g.key)) groups.set(g.key, { ...g, covers: [] });
      groups.get(g.key).covers.push(c);
    }
    const list = [...groups.values()];
    list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "de"));
    for (const g of list)
      g.covers.sort((a, b) => displayName(hass, a).localeCompare(displayName(hass, b), "de"));
    return list;
  }

  // ===================================================== shelly-cover-card
  // Kachel im Stil der Homematic-Raumklima-Strategy
  const TILE_CSS = `
    :host { display:block; height:100%; }
    ha-card {
      --sc-move: var(--state-cover-opening-color, #ffb300);
      height:100%; box-sizing:border-box; position:relative; overflow:hidden;
      padding:14px 16px; cursor:pointer;
      display:flex; flex-direction:column; justify-content:space-between; gap:6px;
    }
    ha-card.faehrt::before { content:""; position:absolute; left:0; top:0; bottom:0; width:3px; background:var(--sc-move); }
    .kopf { display:flex; align-items:center; gap:10px; min-width:0; }
    .ico { flex:none; width:32px; height:32px; border-radius:50%; display:flex; align-items:center; justify-content:center;
           background: rgba(var(--rgb-primary-color, 3, 169, 244), 0.15); color: var(--primary-color); --mdc-icon-size:18px; }
    .name { flex:1 1 auto; min-width:0; font-size:15px; font-weight:500; color:var(--primary-text-color);
            white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .mitte { display:flex; justify-content:space-between; align-items:center; gap:8px; }
    .ist { font-size:32px; font-weight:300; line-height:1; color:var(--primary-text-color); white-space:nowrap; font-variant-numeric:tabular-nums; }
    .ist .einheit { font-size:15px; vertical-align:top; margin-left:2px; opacity:.6; }
    .info { text-align:right; font-size:11px; line-height:14px; white-space:nowrap; color:var(--secondary-text-color); }
    .fuss { display:flex; justify-content:space-between; align-items:center; font-size:13px; color:var(--secondary-text-color); min-height:28px; }
    .btns { display:flex; gap:4px; }
    .btn { all:unset; box-sizing:border-box; width:32px; height:28px; border-radius:8px; display:flex; align-items:center; justify-content:center;
           cursor:pointer; color:var(--primary-text-color); --mdc-icon-size:18px;
           background: color-mix(in srgb, var(--primary-text-color) 6%, transparent); transition: background .2s; }
    .btn:hover { background: rgba(var(--rgb-primary-color, 3, 169, 244), 0.18); }
    .btn:focus-visible { outline:2px solid var(--primary-color); }
    .btn.aktiv { background: color-mix(in srgb, var(--sc-move) 30%, transparent); }
    .btn[disabled] { opacity:.3; pointer-events:none; }
    .wert { display:flex; align-items:center; gap:4px; line-height:16px; }
    .wert ha-icon { --mdc-icon-size:16px; display:flex; }
    .wert.heiss { color: var(--warning-color, #ff9800); }
    .hit { padding:7px 0; margin:-7px 0; cursor:ew-resize; touch-action:none; }
    .hit.aus { cursor:default; }
    .bar { height:4px; border-radius:2px; background:var(--divider-color); overflow:hidden; }
    .fill { height:100%; width:0; background:var(--primary-color); transition: width .5s; }
    .fill.zu { background: var(--disabled-text-color); }
    .fill.faehrt { background: var(--sc-move); }
    .ziehen .fill { transition:none; }
  `;

  class ShellyCoverCard extends HTMLElement {
    static getStubConfig(hass) {
      const c = detectCovers(hass)[0];
      return { entity: c?.entity_id || Object.keys(hass.states).find((e) => e.startsWith("cover.")) || "" };
    }

    setConfig(config) {
      if (!config?.entity) throw new Error('shelly-cover-card: "entity" (cover.*) fehlt');
      this._config = { ...config };
      this._comp = null;
      this._sig = null;
      if (!this.shadowRoot) this._build();
      if (this._hass) this._render();
    }

    set hass(hass) { this._hass = hass; this._render(); }
    getCardSize() { return 3; }
    getGridOptions() { return { columns: this._config?.spalten || 6, rows: 3, min_rows: 3 }; }

    _build() {
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = `<style>${TILE_CSS}</style>
        <ha-card>
          <div class="kopf"><span class="ico"><ha-icon></ha-icon></span><span class="name"></span></div>
          <div class="mitte"><div class="ist"><span class="pos"></span><span class="einheit">%</span></div><div class="info"></div></div>
          <div class="fuss">
            <span class="btns">
              <button class="btn" data-a="open_cover" title="Öffnen"><ha-icon icon="mdi:arrow-up"></ha-icon></button>
              <button class="btn" data-a="stop_cover" title="Stopp"><ha-icon icon="mdi:stop"></ha-icon></button>
              <button class="btn" data-a="close_cover" title="Schließen"><ha-icon icon="mdi:arrow-down"></ha-icon></button>
            </span>
            <span class="wert"></span>
          </div>
          <div class="hit" title="Tippen oder ziehen, um die Position zu setzen"><div class="bar"><div class="fill"></div></div></div>
        </ha-card>`;
      const $ = (q) => root.querySelector(q);
      this._el = { card: $("ha-card"), ico: $(".ico ha-icon"), name: $(".name"), pos: $(".pos"), info: $(".info"),
        wert: $(".wert"), hit: $(".hit"), fill: $(".fill"), btns: [...root.querySelectorAll(".btn")] };

      this._el.card.addEventListener("click", () => moreInfo(this, this._config.entity));
      this._el.btns.forEach((b) => b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this._call(b.dataset.a);
      }));
      this._el.wert.addEventListener("click", (ev) => {
        if (!this._comp?.power_entity) return;
        ev.stopPropagation();
        moreInfo(this, this._comp.power_entity);
      });
      this._bindBar();
    }

    // Balken antippen oder ziehen → Position setzen
    _bindBar() {
      const { hit, card } = this._el;
      const posAt = (ev) => {
        const r = hit.getBoundingClientRect();
        return Math.round((Math.min(Math.max(ev.clientX - r.left, 0), r.width) / r.width) * 20) * 5;
      };
      const preview = (p) => {
        this._el.fill.style.width = `${p}%`;
        this._el.pos.textContent = String(p);
      };
      hit.addEventListener("click", (ev) => ev.stopPropagation());
      hit.addEventListener("pointerdown", (ev) => {
        const so = this._hass?.states[this._config.entity];
        if (isUnavail(so) || !has(so, F.SET_POSITION)) return;
        ev.stopPropagation();
        ev.preventDefault();
        hit.setPointerCapture(ev.pointerId);
        this._drag = posAt(ev);
        card.classList.add("ziehen");
        preview(this._drag);
      });
      hit.addEventListener("pointermove", (ev) => {
        if (this._drag == null) return;
        this._drag = posAt(ev);
        preview(this._drag);
      });
      const end = (commit) => {
        if (this._drag == null) return;
        const p = this._drag;
        this._drag = null;
        card.classList.remove("ziehen");
        if (commit) this._call("set_cover_position", { position: p });
        this._sig = null;
        this._render();
      };
      hit.addEventListener("pointerup", () => end(true));
      hit.addEventListener("pointercancel", () => end(false));
    }

    _call(service, data = {}) {
      haptic(this);
      this._hass.callService("cover", service, { entity_id: this._config.entity, ...data });
    }

    _render() {
      const hass = this._hass, cfg = this._config;
      if (!hass || !cfg || !this._el || this._drag != null) return;
      if (!this._comp) {
        const found = findCompanions(hass, cfg.entity);
        this._comp = { power_entity: cfg.power_entity === false ? undefined : cfg.power_entity ?? found.power_entity };
      }
      const so = hass.states[cfg.entity];
      const sig = [so, hass.states[this._comp.power_entity], Math.floor(Date.now() / 60000)];
      if (this._sig && sig.every((v, i) => v === this._sig[i])) return;
      this._sig = sig;

      const e = this._el;
      const pos = position(so);
      const unavail = isUnavail(so);
      const moving = isMoving(so);

      e.card.classList.toggle("faehrt", moving);
      e.ico.setAttribute("icon", cfg.icon ||
        (unavail ? "mdi:window-shutter-alert" : pos > 0 ? "mdi:window-shutter-open" : "mdi:window-shutter"));
      e.name.textContent = cfg.name || so?.attributes?.friendly_name || cfg.entity;
      e.pos.textContent = unavail ? "–" : String(pos);

      const info = [so ? stateLabel(so) : `${cfg.entity} nicht gefunden`];
      if (so && !unavail) info.push(relTime(so.last_changed));
      if (so && has(so, F.SET_TILT_POSITION) && so.attributes.current_tilt_position != null)
        info.push(`Lamellen ${Math.round(so.attributes.current_tilt_position)} %`);
      e.info.innerHTML = info.map((z) => `<div>${esc(z)}</div>`).join("");

      const [up, stop, down] = e.btns;
      up.disabled = unavail || !has(so, F.OPEN) || (pos >= 100 && !moving);
      down.disabled = unavail || !has(so, F.CLOSE) || (pos <= 0 && !moving);
      stop.disabled = unavail || !has(so, F.STOP);
      up.classList.toggle("aktiv", so?.state === "opening");
      down.classList.toggle("aktiv", so?.state === "closing");

      const w = this._comp.power_entity && !unavail ? num(hass, this._comp.power_entity) : null;
      e.wert.classList.toggle("heiss", w !== null && w > 2);
      e.wert.innerHTML = w === null ? "" : `<ha-icon icon="mdi:flash"></ha-icon><span>${fmtNum(w, w < 10 ? 1 : 0)} W</span>`;

      e.hit.classList.toggle("aus", unavail || !has(so, F.SET_POSITION));
      e.fill.style.width = `${unavail ? 0 : pos}%`;
      e.fill.className = `fill${moving ? " faehrt" : pos === 0 ? " zu" : ""}`;
    }
  }

  // ================================================ shelly-cover-hero-card
  const HERO_CSS = `
    :host { display:block; }
    ha-card { display:block; overflow:hidden; position:relative; height:100%; box-sizing:border-box; }
    /* ---- Banner ---- */
    ha-card.hero { color:#fff; border:none; background: var(--grad); transition: background 1.5s; isolation:isolate; }
    .hero.day   { --grad: linear-gradient(135deg,#2f80ed 0%,#56ccf2 100%); }
    .hero.dusk  { --grad: linear-gradient(135deg,#41295a 0%,#c0567f 55%,#ff9966 100%); }
    .hero.night { --grad: linear-gradient(135deg,#0f2027 0%,#203a43 50%,#2c5364 100%); }
    .blob { position:absolute; border-radius:50%; filter:blur(40px); opacity:.45; z-index:-1; pointer-events:none; }
    .b1 { width:220px; height:220px; right:-60px; top:-80px; background:#fff59d; animation: drift 14s ease-in-out infinite; }
    .b2 { width:180px; height:180px; left:-50px; bottom:-90px; background:#b388ff; animation: drift 18s ease-in-out infinite reverse; }
    .night .b1 { background:#5c6bc0; } .dusk .b1 { background:#ffcc80; }
    .content { position:relative; padding:20px 20px 16px; display:flex; flex-direction:column; gap:16px; }
    .row { display:flex; align-items:center; gap:16px; }
    .txt { flex:1; min-width:0; }
    .greet { font-size:13px; opacity:.85; letter-spacing:.04em; text-transform:uppercase; font-weight:600; }
    .title { font-size:26px; font-weight:750; letter-spacing:-.02em; line-height:1.15; margin-top:2px; }
    .stats { margin-top:6px; font-size:14px; opacity:.95; display:flex; flex-wrap:wrap; gap:4px 12px; align-items:center; }
    .stats span { display:inline-flex; align-items:center; gap:4px; }
    .stats ha-icon, .sun ha-icon { --mdc-icon-size:16px; }
    .sun { margin-top:6px; font-size:12.5px; opacity:.8; display:flex; align-items:center; gap:5px; }
    .ring { position:relative; width:92px; height:92px; flex:0 0 92px; }
    .ring svg { width:100%; height:100%; transform: rotate(-90deg); }
    .ring circle { fill:none; stroke-width:8; stroke-linecap:round; }
    .ring .track { stroke: rgba(255,255,255,.22); }
    .ring .val { stroke:#fff; transition: stroke-dashoffset 1s cubic-bezier(.4,0,.2,1); filter: drop-shadow(0 0 6px rgba(255,255,255,.6)); }
    .ring-txt { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; line-height:1; }
    .ring-txt b { font-size:24px; font-weight:800; font-variant-numeric:tabular-nums; }
    .ring-txt span { font-size:10.5px; opacity:.8; margin-top:3px; }
    .bars { display:flex; gap:6px; align-items:flex-end; flex-wrap:wrap; }
    .bar { position:relative; flex:1 1 14px; max-width:26px; min-width:12px; height:42px; border-radius:6px; overflow:hidden; cursor:pointer;
      background: linear-gradient(180deg, rgba(255,255,255,.55), rgba(255,255,255,.25)); box-shadow: inset 0 0 0 1.5px rgba(255,255,255,.45); transition: transform .15s; }
    .bar:hover { transform: translateY(-3px); }
    .bar i { position:absolute; left:0; right:0; top:0; height:0; transition: height .9s cubic-bezier(.4,0,.2,1);
      background: repeating-linear-gradient(180deg, rgba(15,20,45,.62) 0 3px, rgba(15,20,45,.78) 3px 4px); }
    .bar.moving { box-shadow: inset 0 0 0 2px #ffd54f, 0 0 12px rgba(255,213,79,.7); animation: glowp 1.1s infinite; }
    .bar.off { opacity:.35; }
    .actions { display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; }
    .act { all:unset; box-sizing:border-box; cursor:pointer; display:flex; flex-direction:column; align-items:center; gap:4px; padding:10px 4px;
      border-radius:14px; font-size:12px; font-weight:600; text-align:center; transition: transform .12s, background .2s;
      background: rgba(255,255,255,.16); border:1px solid rgba(255,255,255,.25); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
    .act:hover { background: rgba(255,255,255,.28); }
    .act:active { transform: scale(.94); }
    .act ha-icon { --mdc-icon-size:22px; }

    .scenes { display:flex; flex-wrap:wrap; gap:8px; }
    .scenes[hidden] { display:none; }
    .scene { all:unset; box-sizing:border-box; cursor:pointer; display:inline-flex; align-items:center; gap:6px; padding:7px 12px 7px 9px;
      border-radius:999px; font-size:13px; font-weight:600; background: rgba(255,255,255,.14); border:1px solid rgba(255,255,255,.25);
      transition: background .2s, transform .12s; }
    .scene:hover { background: rgba(255,255,255,.26); }
    .scene:active { transform: scale(.95); }
    .scene ha-icon { --mdc-icon-size:18px; }

    /* ---- Kompakt (Etagen-/Raum-Kopfzeile) ---- */
    ha-card.compact { background:transparent; box-shadow:none; border:none; }
    .c-wrap { display:flex; align-items:center; gap:12px; padding:6px 2px 2px; }
    .c-icon { width:32px; flex:0 0 32px; display:grid; place-items:center; color: var(--secondary-text-color); }
    .c-icon ha-icon { --mdc-icon-size:22px; }
    .large .c-icon { width:36px; flex-basis:36px; color: var(--primary-text-color); }
    .large .c-icon ha-icon { --mdc-icon-size:26px; }
    .large .c-title { font-size:22px; font-weight:500; }
    .large { border-bottom:1px solid var(--divider-color); padding-bottom:8px; }
    .c-txt { flex:1; min-width:0; }
    .c-title { font-size:16px; font-weight:500; color:var(--primary-text-color); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .c-sub { font-size:12.5px; color:var(--secondary-text-color); display:flex; align-items:center; gap:8px; }
    .c-meter { width:46px; height:5px; border-radius:99px; background: color-mix(in srgb, var(--primary-text-color) 12%, transparent); overflow:hidden; }
    .c-meter i { display:block; height:100%; width:0; background: var(--c-tint); border-radius:99px; transition: width .8s; }
    .c-btn { all:unset; cursor:pointer; width:34px; height:34px; border-radius:10px; display:grid; place-items:center;
      color:var(--primary-text-color); background: color-mix(in srgb, var(--primary-text-color) 7%, transparent); transition: transform .12s, background .2s; }
    .c-btn:hover { background: color-mix(in srgb, var(--primary-color) 20%, transparent); }
    .c-btn:active { transform: scale(.9); }
    .c-btn ha-icon { --mdc-icon-size:20px; }

    @keyframes drift { 0%,100% { transform: translate(0,0) } 50% { transform: translate(-30px,20px) } }
    @keyframes glowp { 0%,100% { opacity:1 } 50% { opacity:.6 } }
    @media (max-width: 420px) { .title { font-size:22px; } .ring { width:76px; height:76px; flex-basis:76px; } }
    @media (prefers-reduced-motion: reduce) { * { animation:none !important; transition:none !important; } }
  `;

  class ShellyCoverHeroCard extends HTMLElement {
    static getStubConfig() { return { title: "Rollläden" }; }

    setConfig(config) {
      this._config = { shade_position: 30, ...config };
      this._scenes = (config.scenes || []).map((sc) => (typeof sc === "string" ? { entity: sc } : sc)).filter((sc) => sc?.entity);
      this._built = false;
      this._ids = null;
      this._sig = null;
      if (this._hass) this._render();
    }
    set hass(hass) { this._hass = hass; this._render(); }
    getCardSize() { return this._config?.compact ? 1 : 4; }
    getGridOptions() { return { columns: "full", rows: "auto" }; }
    getLayoutOptions() { return { grid_columns: "full", grid_rows: "auto" }; }

    _resolve() {
      const cfg = this._config, hass = this._hass;
      this._ids = cfg.entities?.length ? [...cfg.entities] : detectCovers(hass, cfg).map((c) => c.entity_id);
      this._power = this._ids.map((id) => findCompanions(hass, id).power_entity).filter(Boolean);
    }

    _build() {
      const root = this.shadowRoot || this.attachShadow({ mode: "open" });
      const cfg = this._config;
      if (cfg.compact) {
        root.innerHTML = `<style>${HERO_CSS}</style>
          <ha-card class="compact"><div class="c-wrap${cfg.size === "large" ? " large" : ""}">
            <div class="c-icon"><ha-icon icon="${cfg.icon || "mdi:window-shutter"}"></ha-icon></div>
            <div class="c-txt"><div class="c-title"></div><div class="c-sub"><span class="c-meter"><i></i></span><span class="c-stat"></span></div></div>
            <button class="c-btn" data-a="open" title="Alle öffnen"><ha-icon icon="mdi:arrow-up"></ha-icon></button>
            <button class="c-btn" data-a="stop" title="Alle stoppen"><ha-icon icon="mdi:stop"></ha-icon></button>
            <button class="c-btn" data-a="close" title="Alle schließen"><ha-icon icon="mdi:arrow-down"></ha-icon></button>
          </div></ha-card>`;
      } else {
        const bars = this._ids.map((id) => `<div class="bar" data-id="${id}"><i></i></div>`).join("");
        root.innerHTML = `<style>${HERO_CSS}</style>
          <ha-card class="hero day">
            <div class="blob b1"></div><div class="blob b2"></div>
            <div class="content">
              <div class="row">
                <div class="txt">
                  <div class="greet"></div>
                  <div class="title"></div>
                  <div class="stats"></div>
                  <div class="sun"><ha-icon icon="mdi:weather-sunset"></ha-icon><span></span></div>
                </div>
                <div class="ring"><svg viewBox="0 0 92 92"><circle class="track" cx="46" cy="46" r="38"/><circle class="val" cx="46" cy="46" r="38"/></svg>
                  <div class="ring-txt"><b></b><span>Ø offen</span></div></div>
              </div>
              <div class="bars">${bars}</div>
              <div class="actions">
                <button class="act" data-a="open"><ha-icon icon="mdi:window-shutter-open"></ha-icon>Alle auf</button>
                <button class="act" data-a="shade"><ha-icon icon="mdi:sun-angle-outline"></ha-icon>Beschatten</button>
                <button class="act" data-a="close"><ha-icon icon="mdi:window-shutter"></ha-icon>Alle zu</button>
                <button class="act" data-a="stop"><ha-icon icon="mdi:stop-circle-outline"></ha-icon>Stopp</button>
              </div>
              <div class="scenes"${this._scenes.length ? "" : " hidden"}>${this._scenes
                .map((sc, i) => `<button class="scene" data-scene="${i}"><ha-icon icon="${sc.icon || "mdi:palette-outline"}"></ha-icon><span></span></button>`).join("")}</div>
            </div>
          </ha-card>`;
        root.querySelectorAll(".scene").forEach((b) => b.addEventListener("click", () => this._runScene(this._scenes[b.dataset.scene])));
        root.querySelectorAll(".bar").forEach((b) => b.addEventListener("click", () => moreInfo(this, b.dataset.id)));
      }
      root.querySelectorAll("[data-a]").forEach((b) => b.addEventListener("click", () => this._action(b.dataset.a)));
      this._root = root;
      this._built = true;
    }

    _runScene(sc) {
      const id = sc.entity;
      const domain = id.split(".")[0];
      haptic(this);
      if (domain === "scene" || domain === "script") this._hass.callService(domain, "turn_on", { entity_id: id });
      else if (domain === "automation") this._hass.callService("automation", "trigger", { entity_id: id });
      else if (domain === "button" || domain === "input_button") this._hass.callService(domain, "press", { entity_id: id });
      else this._hass.callService("homeassistant", "turn_on", { entity_id: id });
    }

    _action(a) {
      const hass = this._hass;
      const ids = this._ids.filter((id) => !isUnavail(hass.states[id]));
      if (!ids.length) return;
      haptic(this);
      if (a === "open") hass.callService("cover", "open_cover", { entity_id: ids });
      else if (a === "close") hass.callService("cover", "close_cover", { entity_id: ids });
      else if (a === "stop") hass.callService("cover", "stop_cover", { entity_id: ids });
      else if (a === "shade") {
        const pos = ids.filter((id) => has(hass.states[id], F.SET_POSITION));
        if (pos.length) hass.callService("cover", "set_cover_position", { entity_id: pos, position: Number(this._config.shade_position) });
      }
    }

    _render() {
      if (!this._config || !this._hass) return;
      if (!this._ids) this._resolve();
      if (!this._built) this._build();
      const hass = this._hass, cfg = this._config, root = this._root;
      const sig = [...this._ids, ...this._power, ...this._scenes.map((sc) => sc.entity), "sun.sun"].map((id) => hass.states[id]);
      sig.push(Math.floor(Date.now() / 60000));
      if (this._sig && sig.every((v, i) => v === this._sig[i])) return;
      this._sig = sig;

      const sos = this._ids.map((id) => hass.states[id]);
      const avail = sos.filter((s) => !isUnavail(s));
      const open = avail.filter((s) => position(s) > 0).length;
      const moving = avail.filter(isMoving).length;
      const offline = sos.length - avail.length;
      const avg = avail.length ? Math.round(avail.reduce((a, s) => a + position(s), 0) / avail.length) : 0;
      const power = this._power.reduce((a, id) => a + (num(hass, id) || 0), 0);

      if (cfg.compact) {
        const tint = moving ? "#ffb300" : "var(--primary-color)";
        root.querySelector(".c-wrap").style.setProperty("--c-tint", tint);
        root.querySelector(".c-title").textContent = cfg.title || "Rollläden";
        root.querySelector(".c-meter i").style.width = `${avg}%`;
        let s = `${open}/${avail.length} offen · Ø ${avg} %`;
        if (moving) s += ` · ${moving} fährt`;
        if (offline) s += ` · ${offline} offline`;
        root.querySelector(".c-stat").textContent = s;
        return;
      }

      const mode = skyMode(hass);
      root.querySelector("ha-card").className = `hero ${mode}`;
      const h = new Date().getHours();
      root.querySelector(".greet").textContent =
        h < 5 ? "Gute Nacht" : h < 11 ? "Guten Morgen" : h < 18 ? "Guten Tag" : h < 22 ? "Guten Abend" : "Gute Nacht";
      root.querySelector(".title").textContent = cfg.title || "Rollläden";

      const parts = [`<span><ha-icon icon="mdi:window-shutter-open"></ha-icon>${open} von ${avail.length} offen</span>`];
      if (moving) parts.push(`<span><ha-icon icon="mdi:swap-vertical"></ha-icon>${moving} in Bewegung</span>`);
      if (this._power.length) parts.push(`<span><ha-icon icon="mdi:flash"></ha-icon>${fmtNum(power, 0)} W</span>`);
      if (offline) parts.push(`<span><ha-icon icon="mdi:lan-disconnect"></ha-icon>${offline} offline</span>`);
      root.querySelector(".stats").innerHTML = parts.join("");

      const sun = hass.states["sun.sun"];
      const sunEl = root.querySelector(".sun");
      if (sun?.attributes?.next_setting) {
        const up = sun.state === "above_horizon";
        sunEl.hidden = false;
        sunEl.querySelector("ha-icon").setAttribute("icon", up ? "mdi:weather-sunset-down" : "mdi:weather-sunset-up");
        sunEl.querySelector("span").textContent = up
          ? `Sonnenuntergang ${fmtTime(sun.attributes.next_setting)}`
          : `Sonnenaufgang ${fmtTime(sun.attributes.next_rising)}`;
      } else sunEl.hidden = true;

      const C = 2 * Math.PI * 38;
      const val = root.querySelector(".val");
      val.style.strokeDasharray = `${C}`;
      val.style.strokeDashoffset = `${C * (1 - avg / 100)}`;
      root.querySelector(".ring-txt b").textContent = `${avg}%`;

      root.querySelectorAll(".bar").forEach((b) => {
        const so = hass.states[b.dataset.id];
        const p = position(so);
        b.querySelector("i").style.height = `${100 - p}%`;
        b.classList.toggle("moving", isMoving(so));
        b.classList.toggle("off", isUnavail(so));
        b.title = `${so?.attributes?.friendly_name || b.dataset.id}: ${isUnavail(so) ? "offline" : p + " %"}`;
      });

      root.querySelectorAll(".scene").forEach((b) => {
        const sc = this._scenes[b.dataset.scene];
        const so = hass.states[sc.entity];
        b.querySelector("span").textContent = sc.name || so?.attributes?.friendly_name || sc.entity;
        if (!sc.icon && so?.attributes?.icon) b.querySelector("ha-icon").setAttribute("icon", so.attributes.icon);
      });

      const shadeBtn = root.querySelector('[data-a="shade"]');
      shadeBtn.title = `Alle auf ${cfg.shade_position} % fahren`;
    }
  }

  // ============================================================ strategies
  const EMPTY_VIEW = (cfg) => ({
    title: cfg.title || "Rollläden",
    cards: [{
      type: "markdown",
      content:
        "## 🪟 Keine Shelly 2PM Rollläden gefunden\n\n" +
        "Die Strategy sucht `cover.*`-Entitäten der **Shelly-Integration**, deren Gerätemodell ein *2PM* ist " +
        "(Plus 2PM, Pro 2PM, 2PM Gen3/Gen4) – Shelly 2.5 wird ebenfalls erkannt.\n\n" +
        "- Ist das Gerät im **Cover-/Rollladen-Modus** (nicht Switch)?\n" +
        "- Läuft es über die native Shelly-Integration (nicht MQTT)?\n" +
        "- Alternativ: `include_all_shelly: true` oder Entitäten unter `include:` eintragen.",
    }],
  });

  const FLOOR_ICONS = { "-1": "mdi:home-floor-negative-1", 0: "mdi:home-floor-0", 1: "mdi:home-floor-1",
                        2: "mdi:home-floor-2", 3: "mdi:home-floor-3" };

  // Layout wie die Homematic-Raumklima-Strategy:
  // ein Abschnitt pro Etage (oben → unten), Standard-Überschrift, Kacheln 2 pro Zeile
  function overviewView(hass, cfg) {
    const opt = { spalten: 6, max_spalten: 3, etagen_aufsteigend: false, ausschliessen: [], banner: true, ...cfg };
    const skip = new Set(opt.ausschliessen);
    const covers = detectCovers(hass, { ...opt, exclude: [...(opt.exclude || []), ...opt.ausschliessen] })
      .filter((c) => !skip.has(c.area_id));
    if (!covers.length) return EMPTY_VIEW(opt);

    const sections = [];
    if (opt.banner !== false) {
      const hero = { type: "custom:shelly-cover-hero-card", title: opt.title || "Rollläden",
        entities: covers.map((c) => c.entity_id), shade_position: opt.shade_position ?? 30 };
      if (opt.scenes) hero.scenes = opt.scenes;
      sections.push({ type: "grid", column_span: opt.max_spalten, cards: [hero] });
    }

    // Covers je Bereich
    const byArea = new Map();
    for (const c of covers) {
      const k = c.area_id || "_none";
      if (!byArea.has(k)) byArea.set(k, []);
      byArea.get(k).push(c);
    }

    const tiles = (areaId) => {
      const list = byArea.get(areaId) || [];
      const area = hass.areas?.[areaId];
      return list
        .map((c) => ({ c, sub: displayName(hass, c) }))
        .sort((x, y) => x.sub.localeCompare(y.sub, "de"))
        .map(({ c, sub }) => {
          // Raumname wie bei Homematic; bei mehreren Rollläden im Raum mit Zusatz
          let name = area?.name || sub;
          if (area && list.length > 1 && sub.toLowerCase() !== area.name.toLowerCase()) name = `${area.name} · ${sub}`;
          const card = { type: "custom:shelly-cover-card", entity: c.entity_id, name, spalten: opt.spalten,
            grid_options: { columns: opt.spalten, rows: 3 } };
          if (area?.icon) card.icon = area.icon;
          const pw = findCompanions(hass, c.entity_id).power_entity;
          if (pw) card.power_entity = pw;
          return card;
        });
    };

    const areas = Object.values(hass.areas || {}).sort((a, b) => a.name.localeCompare(b.name, "de"));
    const section = (title, icon, areaList, extra = []) => {
      const cards = [...areaList.flatMap((a) => tiles(a.area_id)), ...extra];
      return cards.length ? { type: "grid", cards: [{ type: "heading", heading: title, icon }, ...cards] } : null;
    };

    const floors = Object.values(hass.floors || {}).sort((a, b) => (b.level ?? -99) - (a.level ?? -99));
    if (opt.etagen_aufsteigend) floors.reverse();
    for (const f of floors)
      sections.push(section(f.name, f.icon || FLOOR_ICONS[f.level] || "mdi:layers",
        areas.filter((a) => a.floor_id === f.floor_id)));
    sections.push(section("Weitere Räume", "mdi:home",
      areas.filter((a) => !a.floor_id || !hass.floors?.[a.floor_id]), tiles("_none")));

    return { type: "sections", max_columns: opt.max_spalten, sections: sections.filter(Boolean) };
  }

  function techView(hass, cfg) {
    const skip = new Set(cfg.ausschliessen || []);
    const covers = detectCovers(hass, { ...cfg, exclude: [...(cfg.exclude || []), ...skip] })
      .filter((c) => !skip.has(c.area_id));
    if (!covers.length) return EMPTY_VIEW(cfg);
    const sections = [];
    const power = covers.map((c) => findCompanions(hass, c.entity_id).power_entity).filter(Boolean);
    const temps = covers.map((c) => findCompanions(hass, c.entity_id).temperature_entity).filter(Boolean);
    const graphs = [];
    if (power.length) graphs.push({ type: "history-graph", title: "Leistung (24 h)", hours_to_show: 24, entities: power });
    if (temps.length) graphs.push({ type: "history-graph", title: "Gerätetemperatur (24 h)", hours_to_show: 24, entities: temps });
    if (graphs.length) sections.push({ type: "grid", column_span: 2, cards: [{ type: "heading", heading: "Verlauf", icon: "mdi:chart-line" }, ...graphs] });

    const order = (id) => ["cover", "sensor", "binary_sensor", "button", "update", "switch"].indexOf(id.split(".")[0]) + 1 || 99;
    const seen = new Set();
    for (const g of groupCovers(hass, covers, "area")) {
      for (const c of g.covers) {
        if (c.device_id && seen.has(c.device_id)) continue;
        if (c.device_id) seen.add(c.device_id);
        const dev = c.device_id ? hass.devices?.[c.device_id] : undefined;
        const ents = c.device_id
          ? Object.values(hass.entities).filter((e) => e.device_id === c.device_id && !e.hidden && hass.states[e.entity_id])
              .map((e) => e.entity_id).sort((a, b) => order(a) - order(b) || a.localeCompare(b))
          : [c.entity_id];
        const model = [dev?.model, dev?.sw_version && `FW ${dev.sw_version}`].filter(Boolean).join(" · ");
        sections.push({ type: "grid", cards: [
          { type: "heading", heading: dev?.name_by_user || dev?.name || displayName(hass, c), icon: "mdi:chip",
            heading_style: "title" },
          { type: "entities", title: model || undefined, state_color: true, show_header_toggle: false, entities: ents },
        ] });
      }
    }
    return { type: "sections", max_columns: cfg.max_spalten ?? 3, sections };
  }

  class ShellyCoversViewStrategy extends HTMLElement {
    static async generate(config, hass) {
      return config.mode === "tech" ? techView(hass, config) : overviewView(hass, config);
    }
  }

  class ShellyCoversDashboardStrategy extends HTMLElement {
    static async generate(config, hass) {
      const { type, ...cfg } = config;
      const views = [{
        title: cfg.title || "Rollläden", path: "rolllaeden", icon: "mdi:window-shutter",
        strategy: { type: "custom:shelly-covers", ...cfg, mode: "overview" },
      }];
      if (cfg.tech_view !== false) {
        views.push({ title: "Technik", path: "technik", icon: "mdi:chip",
          strategy: { type: "custom:shelly-covers", ...cfg, mode: "tech" } });
      }
      return { title: cfg.title || "Rollläden", views };
    }
  }

  // ========================================================== registration
  const define = (name, cls) => { if (!customElements.get(name)) customElements.define(name, cls); };
  define("shelly-cover-card", ShellyCoverCard);
  define("shelly-cover-hero-card", ShellyCoverHeroCard);
  define("ll-strategy-view-shelly-covers", ShellyCoversViewStrategy);
  define("ll-strategy-dashboard-shelly-covers", ShellyCoversDashboardStrategy);

  window.customCards = window.customCards || [];
  window.customCards.push(
    { type: "shelly-cover-card", name: "Shelly Rollladen", description: "Rollladen-Kachel mit Position, Auf/Stopp/Ab und Leistung", preview: true },
    { type: "shelly-cover-hero-card", name: "Shelly Rollladen Übersicht", description: "Banner oder Bereichs-Kopfzeile mit Gruppensteuerung", preview: true }
  );

  console.info(`%c SHELLY-COVERS %c v${VERSION} `,
    "background:#2f80ed;color:#fff;font-weight:700;border-radius:4px 0 0 4px;padding:2px 4px",
    "background:#56ccf2;color:#06243d;font-weight:700;border-radius:0 4px 4px 0;padding:2px 4px");

  // für Tests
  window.__shellyCovers = { detectCovers, findCompanions, groupCovers, overviewView, techView };
})();
