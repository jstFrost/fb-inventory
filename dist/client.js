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
  const toServer = (event) => (raw) => {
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

  // Eating and drinking: the clip the server picked (the item is already in the hand). It is a whole-body clip,
  // so it starts once the window has closed and stops as soon as the player walks, instead of sliding along.
  const START_MS = 300, MOVE_CM = 30;
  let meal = 0, watcher = null;
  Events.on("fh-inventory:anim", (raw) => {
    const v = parse(raw), clip = String(v.clip || "");
    if (!clip.startsWith("/Game/")) return;
    const ms = Math.max(500, Math.min(30000, Number(v.clipMs) || 4000));
    const run = ++meal;
    clearInterval(watcher);
    setTimeout(() => {
      if (run !== meal) return;   // a newer meal replaces this one
      // the HUD must not hide native pieces while the clip runs: ask it to hold off
      try { Events.emit("fh-hud:pauseSweep", JSON.stringify({ ms: ms + 2000 })); } catch (_) {}
      let ok = false, result = "false";
      try { ok = LocalPlayer.playClip(clip, { loop: false, hold: false }) === true; result = ok ? "ok" : "false"; } catch (error) { result = `error:${(error && error.message) || error}`; }
      try { Events.emitServer("fh-inventory:animResult", JSON.stringify({ anim: clip.split(".").pop(), result })); } catch (_) {}
      if (!ok) return;
      let from = null;
      try { from = LocalPlayer.getPosition(); } catch (_) {}
      const started = Date.now();
      watcher = setInterval(() => {
        let p = null;
        try { p = LocalPlayer.getPosition(); } catch (_) {}
        const moved = !!(from && p) && Math.hypot(p.x - from.x, p.y - from.y) > MOVE_CM;
        if (!moved && Date.now() - started < ms) return;
        clearInterval(watcher);
        try { LocalPlayer.stopEmote(); } catch (_) {}
        if (moved) { try { Events.emitServer("fh-inventory:mealStopped", "{}"); } catch (_) {} }
      }, 150);
    }, START_MS);
  });

  // Brooms: only the broom in the inventory's broom slot can be flown. The server says which one (null: none).
  // Until it has said anything nothing is held back. Another broom is put back in the game's storage; a rider on a
  // broom that may not fly is landed (the normal way first, then at once).
  let flyable;          // undefined until the server speaks, then an item id or null
  let landingSince = 0, warned = 0;
  const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
  function ground() {
    if (!landingSince) landingSince = Date.now();
    try { if (Date.now() - landingSince < 2500) Broom.dismount(true); else Broom.dismount(); } catch (_) {}
    if (Date.now() - warned > 5000) { warned = Date.now(); Game.notify("[inventory] Put a broom in your broom slot to fly."); }
  }
  function checkBroom() {
    if (flyable === undefined) return;
    try {
      const mounted = Broom.isMounted() === true;
      const held = Broom.inventory();
      const active = held ? held.equippedId : null;
      if (!mounted) landingSince = 0;
      if (!flyable) {
        if (mounted) return ground();
        if (active) Broom.unequip();
      } else if (held && !same(active, flyable)) {
        if (mounted) return ground();
        Broom.equip(flyable);
      }
    } catch (_) {}
  }
  Events.on("fh-inventory:broom", (raw) => { flyable = parse(raw).itemId || null; checkBroom(); });
  setInterval(checkBroom, 700);

  console.info("[fh-inventory] F2 = inventory");
})();
