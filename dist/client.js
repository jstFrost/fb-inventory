"use strict";
// fh-inventory (client): the inventory window. F2 opens it, the page closes with F2/Esc.
// Needs nothing but ArcaneMP. hmp-lib (controls and keys) and fh-target (options on players and drops) are used when present.
(() => {
  const RESOURCE = "fh-inventory";
  const URL = "fw://resources/fh-inventory/dist/index.html";
  const soft = (name) => { try { const api = Imports.get(name); return api && Object.keys(api).length ? api : null; } catch (_) { return null; } };
  const input = () => { const lib = soft("hmp-lib"); return lib && lib.input; };

  // Key bindings outlive their resource: they are removed when it stops.
  const binds = [];
  const bindKey = (key, fn) => { try { Key.bind(key, "down", fn); binds.push([key, fn]); } catch (error) { console.error(`[fh-inventory] cannot bind ${key}: ${error && error.message}`); } };

  let view = -1;
  let ready = false;
  let visible = false;
  let lease = null;
  let pending = null;

  const parse = (raw) => {
    if (raw && typeof raw === "object") return raw;
    try { return JSON.parse(String(raw || "{}")); } catch (_) { return {}; }
  };
  // When the player last moved. The inventory freezes the character while it is open, so "still" means: no movement for STILL_MS before the item was used.
  const STILL_MS = 8000;
  let lastMoveAt = Date.now(), lastPos = null;
  setInterval(() => {
    try {
      const p = LocalPlayer.getPosition();
      if (p && lastPos && Math.hypot(p.x - lastPos.x, p.y - lastPos.y) > 8) lastMoveAt = Date.now();   // > 40 cm/s
      lastPos = p ? { x: p.x, y: p.y } : null;
    } catch (_) {}
  }, 500);
  const toServer = (event) => (raw) => {
    if (event === "use" && raw && typeof raw === "object") raw = { ...raw, still: Date.now() - lastMoveAt > STILL_MS };
    const payload = raw && typeof raw === "object" ? JSON.stringify(raw) : String(raw || "{}");
    try { Events.emitServer(`fh-inventory:${event}`, payload); } catch (_) {}
  };

  function sendHood(ok) {
    if (view < 0 || !ready || !visible) return;
    let up = false;
    try { up = LocalPlayer.isHoodUp() === true; } catch (_) {}
    try { Web.emit(view, "hoodState", { up, ok }); } catch (_) {}
  }

  function ensureView() {
    if (view >= 0) return view;
    try { view = Web.createView(URL, { visible: false }); } catch (_) { view = -1; }
    if (view < 0) return view;
    Web.on(view, "ready", () => { ready = true; if (visible && pending) { Web.emit(view, "model", pending); sendHood(true); } });
    // Hood button: LocalPlayer.setHood raises/lowers the hood of the worn garment (false if nothing worn has one).
    Web.on(view, "hood", (raw) => {
      let ok = false;
      try { ok = LocalPlayer.setHood(parse(raw).up === true) !== false; } catch (error) { console.error(`[fh-inventory] setHood failed: ${error && error.message}`); }
      sendHood(ok);
      setTimeout(() => sendHood(true), 350);
    });
    for (const name of ["move", "split", "use", "equip", "unequip", "deposit", "withdraw", "give", "drop", "pickup"]) Web.on(view, name, toServer(name));
    Web.on(view, "close", () => hide(true));
    return view;
  }
  // The character stands still while the window is open.
  function lockControls(held) {
    try {
      if (held && !lease) {
        const keys = input();
        if (keys && keys.controls) lease = keys.controls.acquire({ resource: RESOURCE, id: "inventory" });
        else { Game.lockControls(true); lease = { release: () => Game.lockControls(false) }; }
      } else if (!held && lease) { lease.release(); lease = null; }
    } catch (error) { console.error(`[fh-inventory] controls: ${error && error.message}`); lease = null; }
  }
  function show(raw) {
    pending = parse(raw);
    if (ensureView() < 0) return Game.notify("[inventory] The inventory is not available.");
    if (!visible) {
      visible = true;
      Web.showView(view);
      Web.focusView(view);
      lockControls(true);
      try { Events.emit("fh-hud:cover", JSON.stringify({ held: true })); } catch (_) {}
    }
    if (ready) { Web.emit(view, "model", pending); sendHood(true); }
  }
  function hide(notifyServer) {
    if (!visible) return;
    visible = false;
    if (view >= 0) Web.hideView(view);
    lockControls(false);
    try { Events.emit("fh-hud:cover", JSON.stringify({ held: false })); } catch (_) {}
    if (notifyServer) { try { Events.emitServer("fh-inventory:closed", "{}"); } catch (_) {} }
  }

  Events.on("fh-inventory:show", show);
  Events.on("fh-inventory:close", () => hide(false));
  Events.on("fh-inventory:error", (raw) => {
    const e = parse(raw);
    if (visible && ready) Web.emit(view, "actionError", e);
    else Game.notify(`[inventory] ${e.message || "Action failed."}`);
  });

  const askOpen = () => { try { Events.emitServer("fh-inventory:open", "{}"); } catch (_) {} };
  const keys = input();
  if (keys && keys.shortcuts) keys.shortcuts.register({ resource: RESOURCE, id: "open-inventory", key: "f2", state: "down", priority: 10, handler: askOpen });
  else bindKey("f2", askOpen);

  // Hotbar: only bound when the server says it is on (keys 1-5 are often the spell bar's).
  let hotbarBound = false;
  Events.on("fh-inventory:config", (raw) => {
    const hotbar = Number(parse(raw).hotbar) || 0;
    if (!hotbar || hotbarBound) return;
    hotbarBound = true;
    for (let n = 1; n <= Math.min(5, hotbar); n++) bindKey(String(n), () => { if (!visible) Events.emitServer("fh-inventory:hotbar", JSON.stringify({ slot: n })); });
  });

  // fh-target, when present: give an item to the player you look at, pick up what you look at.
  const target = soft("fh-target");
  try {
    if (target && target.addGlobalPlayer) target.addGlobalPlayer([{ name: "fh-inventory-give", label: "Give item", icon: "hand", distance: 300,
      onSelect: (d) => { try { Events.emitServer("fh-inventory:open", JSON.stringify({ focus: d.entity ? d.entity.id : null })); } catch (_) {} } }], { resource: RESOURCE });
  } catch (error) { console.error(`[fh-inventory] fh-target unavailable: ${error && error.message}`); }

  // Ground drops and stash points, told by the server.
  let drops = [], stashes = [], stashPrompts = false;
  Events.on("fh-inventory:drops", (raw) => {
    drops = Array.isArray(parse(raw).drops) ? parse(raw).drops : [];
    try {
      if (!target || !target.addEntity) return;
      target.removeOption("fh-inventory-pickup");
      for (const d of drops) target.addEntity("worldObject", d.netId, [{ name: "fh-inventory-pickup", label: "Pick up", icon: "box", distance: 300, onSelect: askOpen }], { resource: RESOURCE });
    } catch (_) {}
  });
  Events.on("fh-inventory:stashes", (raw) => {
    const v = parse(raw);
    stashes = Array.isArray(v.points) ? v.points : [];
    stashPrompts = v.prompts === true;   // only when no interaction resource draws them
  });
  // A small "F2" hint near a stash or something on the ground, for servers without fh-target / hmp-interact.
  let hint = "";
  setInterval(() => {
    let next = "", at = null;
    try {
      const p = !visible && (stashPrompts || !target) && LocalPlayer.getPosition();
      if (p) {
        const stash = stashPrompts && stashes.find((s) => Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z) <= s.radius);
        const drop = !target && drops.find((d) => Math.hypot(p.x - d.x, p.y - d.y, p.z - 90 - d.z) <= 250);
        if (stash) { next = "Open stash"; at = stash; } else if (drop) { next = "Items on the ground"; at = drop; }
      }
      if (next === hint) return;
      if (next) Hud.showPrompt("F2", next, at.x, at.y, at.z + 40); else Hud.hidePrompt();
      hint = next;
    } catch (_) {}
  }, 500);

  Events.on("resourceStop", (name) => {
    if (name !== RESOURCE) return;
    for (const [key, fn] of binds) { try { Key.unbind(key, "down", fn); } catch (_) {} }
    binds.length = 0;
    lockControls(false);
    if (hint) { try { Hud.hidePrompt(); } catch (_) {} }
  });
  // The page is created ahead of time, so the first opening is instant.
  setTimeout(() => { ensureView(); try { Events.emitServer("fh-inventory:hello", "{}"); } catch (_) {} }, 1500);

  // Eating and drinking: the game's own partial-body abilities, so the player can keep walking while they eat.
  const ABL = "/Game/Pawn/Student/Abilities/";
  const ANIMS = {
    eat_small: ABL + "Interactions/PartialBody/ABL_EatFoodSmall.ABL_EatFoodSmall_C",
    eat_large: ABL + "Interactions/PartialBody/ABL_EatFoodLarge.ABL_EatFoodLarge_C",
    eat_candy: ABL + "Interactions/PartialBody/ABL_EatCandy.ABL_EatCandy_C",
    eat_food: ABL + "PartialBody/UseInventoryItem/Food/ABL_EatFood.ABL_EatFood_C",
    drink_beer: ABL + "Interactions/PartialBody/ABL_DrinkBeer.ABL_DrinkBeer_C",
    drink_tea: ABL + "Interactions/PartialBody/ABL_DrinkTea.ABL_DrinkTea_C",
    drink_water: ABL + "Interactions/PartialBody/ABL_DrinkWater.ABL_DrinkWater_C",
    drink_potion: ABL + "PartialBody/UseInventoryItem/Potion/ABL_DrinkPotion.ABL_DrinkPotion_C",
  };
  // The clip is short, so it is played several times (bites) with a pause between; the first one waits a moment so the closing inventory window cannot cut it.
  let animRun = 0;
  function playOnce(path, first) {
    const other = first === "PartialBody" ? "FullBody" : "PartialBody";
    for (const channel of [first, other]) {
      try { if (LocalPlayer.playAbility(path, channel)) return `ok:${channel}`; } catch (error) { return `error:${(error && error.message) || error}`; }
    }
    return "false";
  }
  Events.on("fh-inventory:anim", (raw) => {
    const v = parse(raw);
    // a single animation clip of the game for a set time (set in the item's `clip` / `clipMs`)
    if (v.clip) {
      const ms = Math.max(500, Math.min(30000, Number(v.clipMs) || 3500));
      const base = String(v.clip).replace(/^\/?(Game\/)?/, "");
      const path = `/Game/${base}.${base.split("/").pop()}`;
      const run = ++animRun;
      try { Events.emit("fh-hud:pauseSweep", JSON.stringify({ ms: ms + 2000 })); } catch (_) {}
      let result = "false";
      try { result = LocalPlayer.playClip(path, { loop: false, hold: false }) ? "ok" : "false"; } catch (error) { result = `error:${(error && error.message) || error}`; }
      try { Events.emitServer("fh-inventory:animResult", JSON.stringify({ anim: base, result: `clip/${result}` })); } catch (_) {}
      setTimeout(() => { if (run === animRun) { try { LocalPlayer.stopEmote(); } catch (_) {} } }, ms);
      return;
    }
    const name = String(v.anim || ""), path = ANIMS[name];
    const times = Math.max(1, Math.min(8, Math.trunc(Number(v.times)) || 1)), gap = Math.max(300, Math.min(6000, Number(v.gapMs) || 1700));
    const run = ++animRun;
    // the HUD must not hide native pieces while the ability runs (it can cancel it): ask it to hold off
    try { Events.emit("fh-hud:pauseSweep", JSON.stringify({ ms: (Number(v.startMs) || 0) + 6000 })); } catch (_) {}
    let n = 0;
    const step = () => {
      if (run !== animRun) return;   // a newer meal replaces this one
      // A partial-body ability does not show while the character is in its upright idle state.
      // The game's short "base to pick flowers" clip (a small bend forward) is played first to get it out of that state; then the ability starts.
      const prelude = path && v.prelude !== false;
      // two versions of the clip exist: the adult "hamlets" one carries a flowers prop, the kid one ("PickFlowers") does not, so that one is the default
      const M = v.body === "female" ? "F" : "M";
      const clip = v.preludeClip === "hamlet" ? `/Game/Animation/Human/Stations/Silver/Hamlets/HU${M}_STN_STND_FS_FlowerPick_Tr_Base2Pick_anm`
        : `/Game/Animation/Human/Kid/Stations/Child/KID${M}_STN_STND_FS_PickFlowers_Tr_Base2PickFlowers_anm`;
      let preluded = false;
      if (prelude) { try { preluded = !!LocalPlayer.playClip(`${clip}.${clip.split("/").pop()}`, { loop: false, hold: false, rate: Math.max(0.1, Math.min(4, Number(v.preludeRate) || 1)) }); } catch (_) {} }
      const play = () => {
        if (run !== animRun) return;
        if (preluded) { try { LocalPlayer.playClip(""); } catch (_) {} }   // clear the bend, the ability follows
        const channel = v.channel === "PartialBody" || v.channel === "FullBody" ? v.channel : "PartialBody";
        const result = path ? `${preluded ? "prelude" : "direct"}/${playOnce(path, channel)}` : "unknown-anim";
        if (n === 0) { try { Events.emitServer("fh-inventory:animResult", JSON.stringify({ anim: name, result })); } catch (_) {} }
        if (++n < times && path && !/\/false$/.test(result)) setTimeout(step, gap);
      };
      if (preluded) setTimeout(play, Math.max(300, Math.min(4000, Number(v.preludeMs) || 1300))); else play();
    };
    setTimeout(step, Math.max(0, Math.min(5000, Number.isFinite(Number(v.startMs)) ? Number(v.startMs) : 300)));
  });

  console.info("[fh-inventory] F2 = inventory");
})();
