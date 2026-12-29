(function () {
  let IDS = {};
  let DEVICE_ID = null;
  // Looked up when drawn: the device registry may still be loading when the config is applied.
  const vehicleLabel = () => {
    const device = DEVICE_ID ? BeastRegistry.getDevice(DEVICE_ID) : null;
    return device?.name_by_user || device?.name || "Elbil";
  };

  function applyConfig() {
    const config = BeastConfig.get("panels.car") || {};
    DEVICE_ID = config.sourceDevice || null;
    IDS = {
      battery: config.battery, range: config.range, shiftState: config.shiftState, chargerPower: config.chargerPower,
      chargingFinish: config.chargingFinishAt, charging: config.charging, pluggedIn: config.pluggedIn,
      doors: config.doorsOpen, windows: config.windowsOpen, locationTracker: config.locationTracker,
      lock: config.lock, odometer: config.odometer, insideTemp: config.insideTemp, outsideTemp: config.outsideTemp,
      chargingFinishAt: config.chargingFinishAt, energyAdded: config.energyAdded, tpmsFl: config.tpmsFl,
      tpmsFr: config.tpmsFr, tpmsRl: config.tpmsRl, tpmsRr: config.tpmsRr,
      chargeMode: config.chargeMode
    };
  }

  // Smart charging (e.g. EV Ledger's charge plans): the plan select's siblings on the same device, found by translation
  // key, with the English entity ID suffixes as the fallback when the registry has no keys.
  const SMART_ROLES = { charge_status: "sensor._charge_status", next_charge_start: "sensor._next_charge_start",
    next_charge_end: "sensor._next_charge_end", planned_cost: "sensor._planned_charge_cost" };
  const SMART_LABELS = { smart: "Billigst", fixed: "Fast tid", price_cap: "Prisloft", now: "Lad nu", off: "Pause", manual: "Manuel" };
  // EV Ledger 2.x renamed two of the choices. It is recognised the same way as in EV Ledger's own card.
  function isV2(ids) {
    const version = stateOf(ids?.charge_status)?.attributes?.server_version
      || stateOf("update.ev_ledger_server_ev_ledger_server_docker")?.attributes?.installed_version || "";
    return String(version).startsWith("2.");
  }
  const smartLabel = (key, v2) => (v2 && { smart: "Smart", off: "Stop" }[key]) || SMART_LABELS[key];
  // The buttons: the default plan (what runs when the cable goes in, and what other plans return to), Charge now and Pause.
  function smartModes(defaultMode) {
    const base = SMART_LABELS[defaultMode] ? defaultMode : "smart";
    return base === "now" ? ["now", "smart", "off"] : base === "off" ? ["smart", "now", "off"] : [base, "now", "off"];
  }
  const SMART_STATUS = {
    plan_only: "Kun plan", manual: "Manuel", disconnected: "Ikke tilsluttet", other_car: "Anden bil i laderen",
    unknown: "Ukendt", charging: "Lader", stopped_externally: "Stoppet af bil/app", not_responding: "Laderen svarer ikke",
    paused: "På pause", starting: "Starter", done: "Mål nået", waiting: "Venter på billig strøm",
    awaiting_confirmation: "Venter på bekræftelse",
    // EV Ledger 2.x
    idle: "Ingen plan", not_plugged: "Ikke sat til", waiting_cheap: "Venter på billig strøm", target_reached: "Færdig",
    charging_now: "Lader nu", scheduled_charging: "Lader nu", user_started: "Lader nu", deadline_guard: "Lader nu",
    cheap_price_override: "Lader nu", emergency_min_soc: "Lader nu (lavt batteri)", solar_charging: "Lader på solstrøm",
    waiting_solar: "Venter på solstrøm", waiting_cheap_or_solar: "Venter på sol eller billig strøm",
    fuse_overload_protection: "Venter på strøm i huset"
  };
  let smartArmed = null;
  let smartArmTimer = null;
  const subscribed = new Set();

  function smartIds() {
    const mode = IDS.chargeMode;
    if (!mode) return null;
    const ids = { mode };
    const meta = BeastRegistry.getEntityMeta?.(mode);
    if (meta?.deviceId) {
      BeastRegistry.getDeviceEntityIds(meta.deviceId).forEach((id) => {
        const other = BeastRegistry.getEntityMeta(id);
        if (other?.platform === meta.platform && SMART_ROLES[other.translationKey]) ids[other.translationKey] = id;
      });
    }
    const object = mode.split(".")[1] || "";
    const prefix = object.endsWith("_charge_mode") ? object.slice(0, -"_charge_mode".length) : object;
    Object.entries(SMART_ROLES).forEach(([role, pattern]) => {
      if (ids[role]) return;
      const [domain, end] = pattern.split("._");
      ids[role] = `${domain}.${prefix}_${end}`;
    });
    return ids;
  }

  function clock(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString(window.HASmartdashI18n?.locale || "da-DK", { hour: "2-digit", minute: "2-digit" });
  }

  function buildSmartCharge(ids) {
    if (!ids || !stateOf(ids.mode)) return "";
    const mode = stateOf(ids.mode)?.state;
    const statusKey = stateOf(ids.charge_status)?.state;
    const statusText = stateOf(ids.charge_status)?.attributes?.status_text;
    const v2 = isV2(ids);
    const start = clock(stateOf(ids.next_charge_start)?.state);
    const end = clock(stateOf(ids.next_charge_end)?.state);
    const cost = Number(stateOf(ids.planned_cost)?.state);
    const unit = stateOf(ids.planned_cost)?.attributes?.unit_of_measurement || "kr";
    const plan = start && end ? `${start}–${end}${Number.isFinite(cost) ? ` · ${cost.toFixed(2).replace(".", ",")} ${escapeHtml(unit)}` : ""}` : escapeHtml(statusText || "Ingen planlagt opladning");
    const defaultMode = stateOf(ids.mode)?.attributes?.default_mode;
    const buttons = smartModes(defaultMode).map((key) => {
      const armed = smartArmed === key;
      const isDefault = key === defaultMode;
      return `<button type="button" class="beast-security-action-btn${mode === key ? " is-active" : ""}${armed ? " is-armed" : ""}${isDefault ? " is-default" : ""}" data-car-mode="${key}" aria-pressed="${mode === key}"${isDefault ? ' title="Standardplan"' : ""}>${armed ? "Tryk igen" : smartLabel(key, v2)}</button>`;
    }).join("");
    const temporary = SMART_LABELS[defaultMode] && mode && mode !== defaultMode && mode !== "manual";
    const defaultLine = SMART_LABELS[defaultMode]
      ? `<div class="beast-car-smart-default"><span>Standardplan</span><strong>${smartLabel(defaultMode, v2)}</strong>${temporary ? `<span>tilbage hertil efter</span><strong>${smartLabel(mode, v2) || escapeHtml(mode)}</strong>` : ""}</div>`
      : "";
    return `
      <div class="beast-car-smart">
        <div class="beast-car-smart-head"><span>Smart opladning</span><strong>${escapeHtml(SMART_STATUS[statusKey] || statusKey || "–")}</strong></div>
        <div class="beast-car-smart-plan">${plan}</div>
        ${defaultLine}
        <div class="beast-car-smart-actions">${buttons}</div>
      </div>
    `;
  }

  // Changing the plan can start or stop charging, so it takes a second tap within 4 seconds.
  function chooseMode(mode, ids) {
    if (!ids) return;
    // With EV Ledger 2.x a stop leaves the select unchanged, so Smart and Charge now can be sent again to lift it.
    const lift = (mode === "smart" || mode === "now") && stateOf(ids.charge_status)?.state === "paused" && isV2(ids);
    if (stateOf(ids.mode)?.state === mode && !lift) return;
    if (smartArmed !== mode) {
      smartArmed = mode;
      window.clearTimeout(smartArmTimer);
      smartArmTimer = window.setTimeout(() => { smartArmed = null; render(); }, 4000);
      render();
      return;
    }
    smartArmed = null;
    window.clearTimeout(smartArmTimer);
    callService("select", "select_option", ids.mode, { option: mode }).then(() => window.setTimeout(render, 400));
    render();
  }

  function subscribeSmart(ids, callback) {
    Object.values(ids || {}).forEach((id) => {
      if (!id || subscribed.has(id)) return;
      subscribed.add(id);
      BeastHaSocket.subscribeEntity(id, callback);
    });
  }

  let containerEl = null;

  function callService(domain, service, entityId, data = {}) {
    return BeastAuth.haFetch(`/api/services/${domain}/${service}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entity_id: entityId, ...data })
    }).catch((error) => BeastCore.log(`Bil: kommando fejlede (${error.message}).`));
  }

  function stateOf(id) {
    return BeastHaSocket.getState(id);
  }

  function num(id, decimals = 0) {
    const s = stateOf(id);
    return s && Number.isFinite(Number(s.state)) ? Number(s.state).toFixed(decimals) : "–";
  }

  // Tyre pressure in bar, as on Home Assistant's own Tesla card, converted from the unit the sensor reports
  // (Tesla integrations report psi).
  const PRESSURE_TO_BAR = { bar: 1, psi: 0.0689476, kpa: 0.01, pa: 0.00001, hpa: 0.001, mbar: 0.001 };

  function pressureBar(id) {
    const s = stateOf(id);
    const value = Number(s?.state);
    const factor = PRESSURE_TO_BAR[String(s?.attributes?.unit_of_measurement || "psi").toLowerCase()];
    return s && Number.isFinite(value) && factor ? value * factor : NaN;
  }

  function buildTpms() {
    const wheels = [
      { id: IDS.tpmsFl, label: "For venstre", position: "fl" },
      { id: IDS.tpmsFr, label: "For højre", position: "fr" },
      { id: IDS.tpmsRl, label: "Bag venstre", position: "rl" },
      { id: IDS.tpmsRr, label: "Bag højre", position: "rr" }
    ].map((wheel) => ({ ...wheel, pressure: pressureBar(wheel.id) }));
    const valid = wheels.filter((wheel) => Number.isFinite(wheel.pressure));
    const highest = valid.length ? Math.max(...valid.map((wheel) => wheel.pressure)) : null;
    return `
      <div class="beast-tesla-tpms">
        <div class="beast-tesla-tpms-head">
          <div>
            <span>Dæktryk</span>
            <strong>${vehicleLabel()}</strong>
          </div>
          <small>Live · bar</small>
        </div>
        <div class="beast-tesla-stage">
          <div class="beast-tesla-car">
            <i class="beast-tesla-glass"></i>
            <i class="beast-tesla-roof"></i>
            <span class="beast-tesla-mark">T</span>
          </div>
          ${wheels.map((wheel) => {
            const low = highest !== null && Number.isFinite(wheel.pressure) && highest - wheel.pressure >= 0.17;
            return `
              <div class="beast-tesla-wheel beast-tesla-wheel--${wheel.position}${low ? " is-low" : ""}">
                <i></i>
                <span><small>${wheel.label}</small><strong>${Number.isFinite(wheel.pressure) ? wheel.pressure.toFixed(1) : "–"} <em>bar</em></strong></span>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
  }

  function render() {
    if (!containerEl) return;
    const batteryValue = Number(stateOf(IDS.battery)?.state);
    const batteryLevel = Number.isFinite(batteryValue) ? Math.max(0, Math.min(100, Math.round(batteryValue))) : 0;
    const batteryPct = Number.isFinite(batteryValue) ? String(batteryLevel) : "–";
    const rangeKm = num(IDS.range, 0);
    const lockState = stateOf(IDS.lock);
    const locked = lockState && lockState.state === "locked";
    const charging = stateOf(IDS.charging)?.state === "on";
    const pluggedIn = stateOf(IDS.pluggedIn)?.state === "on";
    const doorsOpen = stateOf(IDS.doors)?.state === "on";
    const windowsOpen = stateOf(IDS.windows)?.state === "on";
    const tracker = stateOf(IDS.locationTracker);
    const locationLabel = tracker ? (tracker.state === "home" ? "Hjemme" : tracker.state) : "–";
    const shift = stateOf(IDS.shiftState)?.state || "P";
    const shiftLabel = { P: "Parkeret", D: "Kører", R: "Bakker", N: "Frigear" }[shift] || shift;
    const chargerPower = num(IDS.chargerPower, 1);
    const finishState = stateOf(IDS.chargingFinishAt);
    const smart = smartIds();
    const finishLabel = finishState && finishState.state && !Number.isNaN(Date.parse(finishState.state))
      ? new Date(finishState.state).toLocaleTimeString(window.HASmartdashI18n?.locale || "da-DK", { hour: "2-digit", minute: "2-digit" }) : null;

    containerEl.innerHTML = `
      <button type="button" class="beast-page-edit-trigger" id="beastCarLayoutEdit" aria-label="Rediger billayout">⋮</button><div class="beast-car-top">
        <div class="beast-car-battery">
          <div class="beast-car-liquid-battery${charging ? " is-charging" : ""}" style="--battery-level:${batteryLevel}%; --battery-hue:${Math.round(batteryLevel * 1.2)}" role="img" aria-label="Batteri ${batteryPct} procent">
            <i class="beast-car-battery-terminal"></i>
            <div class="beast-car-battery-liquid">
              <i class="beast-car-liquid-wave"></i>
              <i class="beast-car-bubble is-one"></i>
              <i class="beast-car-bubble is-two"></i>
              <i class="beast-car-bubble is-three"></i>
              <i class="beast-car-bubble is-four"></i>
              <i class="beast-car-bubble is-five"></i>
              <i class="beast-car-bubble is-six"></i>
              <i class="beast-car-bubble is-seven"></i>
              <i class="beast-car-bubble is-eight"></i>
              <i class="beast-car-bubble is-nine"></i>
              <i class="beast-car-bubble is-ten"></i>
            </div>
            <span class="beast-car-battery-value"><strong>${batteryPct}</strong><small>%</small></span>
            ${charging ? `<span class="beast-car-battery-charging">${BeastCore.icon("bolt", { size: 18 })} Oplader</span>` : ""}
          </div>
          <span class="beast-car-battery-range">${rangeKm} km rækkevidde</span>
        </div>
      </div>
      <div class="beast-stat-grid">
        ${BeastCore.statTile({ icon: "car", label: "Status", value: escapeHtml(shiftLabel) })}
        ${BeastCore.statTile({ icon: "home", label: "Lokation", value: escapeHtml(locationLabel) })}
        ${BeastCore.statTile({
          icon: "bolt", label: "Opladning",
          value: charging ? `${chargerPower}<small>kW</small>` : (pluggedIn ? "Tilsluttet" : "Ikke tilsluttet"),
          meta: charging && finishLabel ? `Færdig kl. ${finishLabel}` : ""
        })}
        ${BeastCore.statTile({ icon: "chevron-right", label: "Kilometertal", value: `${num(IDS.odometer, 0)}<small>km</small>` })}
        ${BeastCore.statTile({ icon: "thermometer", label: "Temp inde / ude", value: `${num(IDS.insideTemp, 1)}° / ${num(IDS.outsideTemp, 1)}°` })}
        ${BeastCore.statTile({
          icon: locked ? "lock" : "unlock",
          label: "Døre & ruder",
          value: doorsOpen ? "Åbne" : "Lukkede",
          // The lock is shown, not operated: the car's own controls belong in Home Assistant's own car page.
          meta: [locked ? "Låst" : "Ulåst", windowsOpen ? "Ruder åbne" : "Ruder lukket"].join(" · "),
          id: "beastCarDoorTile"
        })}
        ${buildSmartCharge(smart)}
        ${buildTpms()}
      </div>
    `;
    wireCarLayout();
    containerEl.querySelectorAll("[data-car-mode]").forEach((button) => {
      button.addEventListener("click", () => chooseMode(button.dataset.carMode, smart));
    });

  }

  function wireCarLayout() {
    const layout = BeastConfig.get("pageLayouts.car.carLayout") || {};
    const hidden = new Set(Array.isArray(layout.hidden) ? layout.hidden : []);
    containerEl.querySelector(".beast-car-top")?.classList.toggle("is-layout-hidden", hidden.has("battery"));
    containerEl.querySelector(".beast-stat-grid")?.classList.toggle("is-layout-hidden", hidden.has("details"));
    BeastNativePageEditor.mount({ section:"car", label:"Bil", root:()=>containerEl, host:()=>containerEl, trigger:"#beastCarLayoutEdit", cards:()=>[
      { id:"battery", label:"Batteri og rækkevidde", selector:".beast-car-top", enabled:!hidden.has("battery"), desktop:{x:1,y:1,w:4,h:12} },
      { id:"details", label:"Status, opladning og dæktryk", selector:":scope > .beast-stat-grid", enabled:!hidden.has("details"), desktop:{x:5,y:1,w:8,h:12} }
    ] });
  }

  function openCarLayout(layout) {
    const hidden = new Set(Array.isArray(layout.hidden) ? layout.hidden : []);
    const items = [["battery", "Batteri og rækkevidde"], ["details", "Status, opladning og dæktryk"]];
    const overlay = document.createElement("div"); overlay.className = "beast-modal-overlay";
    overlay.innerHTML = `<div class="beast-modal beast-car-layout-modal"><div class="beast-modal-header"><h3>Rediger billayout</h3><button type="button" class="beast-modal-close" data-close>×</button></div><div class="beast-modal-body"><div class="beast-car-layout-list">${items.map(([id,label]) => `<label><input type="checkbox" data-car-section="${id}" ${hidden.has(id) ? "" : "checked"}><strong>${label}</strong></label>`).join("")}</div><button type="button" class="beast-btn beast-btn-primary" data-save-car-layout>Gem layout</button></div></div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest("[data-close]")) return overlay.remove();
      if (!event.target.closest("[data-save-car-layout]")) return;
      const nextHidden = items.filter(([id]) => !overlay.querySelector(`[data-car-section="${id}"]`).checked).map(([id]) => id);
      BeastConfig.set("pageLayouts.car.carLayout", { ...layout, hidden: nextHidden }); overlay.remove(); render();
    });
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function init(root) {
    applyConfig();
    containerEl = root;
    containerEl.classList.add("beast-car-panel");
    containerEl.innerHTML = `<p class="beast-music-empty">Henter…</p>`;

    BeastHaSocket.onStatusChange((status) => { if (status === "connected") render(); });
    const debouncedRender = BeastCore.stableUpdater(containerEl, render, 300);
    Object.values(IDS).forEach((id) => { if (id) { subscribed.add(id); BeastHaSocket.subscribeEntity(id, debouncedRender); } });
    subscribeSmart(smartIds(), debouncedRender);
    // The registry may load after the panel: subscribe to the plan's siblings again once it has.
    Promise.resolve(BeastRegistry.ensureLoaded?.()).then(() => { subscribeSmart(smartIds(), debouncedRender); render(); }).catch(() => {});
  }

  BeastCore.registerPanel("car", "beastCarZone", init);
})();
