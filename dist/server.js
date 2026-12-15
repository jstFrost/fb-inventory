"use strict";
// fh-inventory (server): a slot inventory in the style of ox_inventory for ArcaneMP.
// It needs nothing but ArcaneMP. Other resources are used only when they are there:
//   hrp-inventario + hmp-core  -> custom items, stashes and saving stay with them
//   hmp-core                   -> one bag per character instead of one per account
//   hmp-interact, hmp-admin, fh-lib, fh-hud, fh-target, hmp-emotes -> prompts, permissions, extras
// The client only names a bag slot; the server checks everything else.

const fs = require("node:fs");
const path = require("node:path");
const util = require("./lib/util.js");
const createNative = require("./lib/native.js");
const createBuiltin = require("./lib/builtin.js");
const createHrp = require("./lib/hrp.js");
const { lower, messageOf, parsePayload, intIn, clampInt, text } = util;
const { GEAR_TYPES, gearTypeOf, isCoin } = createNative;

const logger = {
  info: (m) => console.log(`[fh-inventory] ${m}`),
  warn: (m) => console.warn(`[fh-inventory] ${m}`),
  error: (m) => console.error(`[fh-inventory] ${m}`),
};
const files = util.createFiles({ fs, path, logger });
const soft = (name) => {
  try { const api = Imports.get(name); return api && Object.keys(api).length ? api : null; } catch (_) { return null; }
};

// ---- configuration
const CONFIG_FILE = path.resolve(process.cwd(), process.env.FH_INVENTORY_CONFIG || "data/fh-inventory.json");
const DEFAULTS = {
  backend: "auto",           // "auto" and "builtin": the built-in store. "hrp": the hrp-inventario service, only if you run it.
  slots: 40,
  maxWeight: 60,             // built-in store only; 0 = no limit
  commands: ["inventory", "inv", "bag"],
  hotbar: false,             // true: keys 1-5 use bag slots 1-5
  giveDistance: 300,         // cm
  pickupDistance: 250,       // cm
  maxDrops: 300,
  maxDropsPerPlayer: 20,
  dropLifetimeMinutes: 720,
  dropModel: "/Game/Environment/BanditCamps/Interactables/SM_Int_BCProps_Barrel_001_W.SM_Int_BCProps_Barrel_001_W",
  dropScale: 0.35,
  allowClothingTransfer: true,
  lockedKinds: ["tool"],     // game item kinds that cannot be given, dropped or stored
  autoDress: true,           // a new character wears the clothes it was given, instead of finding them in the bag
  startingGear: [],          // built-in store: GearIDs a new player receives already worn, e.g. "Head_034_Basic"
  startingItems: [],         // built-in store: [{ "name": "apple", "amount": 3 }] ("name" may be a game item id)
  admins: [],                // accountIds allowed to use /giveitem and /stashpoint (hmp-admin is honoured too)
  stashSlots: 150,
  stashRadius: 200,
  staffOnlyStashPoints: true,
  // Custom items. Fields: name, label, description, category, weight, maxStack, usable, consumable
  items: [],
  // food and drink. anim: eat | drink | drink_beer (the game's own clip, male and female versions).
  // prop: the mesh held in the hand meanwhile. Optional: socket, offset {x,y,z,pitch,yaw,roll,scale}, clipMs, delayMs.
  food: [
    { name: "apple", label: "Apple", description: "A crisp red apple.", hunger: 10, weight: 0.15, maxStack: 20, category: "Food", anim: "eat", prop: "/Game/Environment/BanditCamps/Bandit_Camp_Shared_Props/Food/SM_BCProps_Apple_A.SM_BCProps_Apple_A" },
    { name: "bread", label: "Loaf of Bread", description: "A fresh, crusty loaf.", hunger: 25, weight: 0.5, maxStack: 10, category: "Food", anim: "eat", prop: "/Game/Cinematics/Props/Meshes/SM_CCL_Food_Bread_B.SM_CCL_Food_Bread_B" },
    { name: "pumpkin_pasty", label: "Pumpkin Pasty", description: "Flaky pastry filled with spiced pumpkin.", hunger: 20, weight: 0.3, maxStack: 10, category: "Food", anim: "eat", prop: "/Game/Environment/Hogsmeade/Common/Meshes/Food/SM_HM_Pastry_A.SM_HM_Pastry_A" },
    { name: "butterbeer", label: "Butterbeer", description: "Warm, sweet and foamy.", hunger: 15, thirst: 20, weight: 0.4, maxStack: 10, category: "Drinks", anim: "drink_beer", prop: "/Game/Gameplay/InventoryObjects/Food/Meshes/SM_HM_ButterBeer.SM_HM_ButterBeer" },
    { name: "water_bottle", label: "Bottle of Water", description: "Cool water from the castle well.", thirst: 35, weight: 0.5, maxStack: 10, category: "Drinks", anim: "drink", prop: "/Game/Gameplay/InventoryObjects/Potions/Meshes/SM_DrinkBottleA.SM_DrinkBottleA" },
    { name: "pumpkin_juice", label: "Pumpkin Juice", description: "A chilled goblet of pumpkin juice.", hunger: 5, thirst: 25, weight: 0.4, maxStack: 10, category: "Drinks", anim: "drink", prop: "/Game/Environment/Hogwarts/Meshes/Food/SM_HW_Dishes_Goblet_A.SM_HW_Dishes_Goblet_A" },
  ],
};
function loadConfig() {
  let saved = null;
  try { saved = files.read(CONFIG_FILE); } catch (error) { logger.error(`Cannot read ${CONFIG_FILE}: ${messageOf(error)}`); return { ...DEFAULTS }; }
  if (!saved) { try { files.write(CONFIG_FILE, DEFAULTS, true); } catch (_) {} return { ...DEFAULTS }; }
  return { ...DEFAULTS, ...saved };
}
const config = loadConfig();
const list = (v) => (Array.isArray(v) ? v : []);
const SLOTS = clampInt(config.slots, 10, 120, 40);
const STASH_SLOTS = clampInt(config.stashSlots, 10, 500, 150);
const HOTBAR = config.hotbar === true ? 5 : 0;
const GIVE_DISTANCE = clampInt(config.giveDistance, 50, 5000, 300);
const PICKUP_DISTANCE = clampInt(config.pickupDistance, 50, 5000, 250);
const MAX_AMOUNT = 100000;
const MAX_STACKS_PER_DROP = 24;
const LOCKED = new Set(list(config.lockedKinds).map(lower));
const DATA_DIR = path.resolve(process.cwd(), "data/fh-inventory");

// ---- players
const allPlayers = () => { try { return PlayerManager.getAll() || []; } catch (_) { return []; } };
const playerById = (id) => allPlayers().find((p) => p.id === id) || null;
const vwOf = (p) => (p.virtualWorld != null ? p.virtualWorld : typeof p.getVirtualWorld === "function" ? p.getVirtualWorld() : 0);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const positionOf = (p) => {
  const q = p && p.position;
  return q && [q.x, q.y, q.z].every(Number.isFinite) ? q : null;
};
const characterOf = (player) => {
  const core = soft("hmp-core");
  if (!core || !core.characters) return null;
  try { return core.characters.active(player) || null; } catch (_) { return null; }
};
const safeKey = (v) => String(v).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
// Whose bag this is: the character when hmp-core runs, else the account ArcaneMP has verified.
function ownerOf(player) {
  if (!player) return null;
  const core = soft("hmp-core");
  if (core && core.characters) {
    const ch = characterOf(player);
    return ch ? { key: safeKey(`c${ch.id}`), charId: ch.id, name: ch.name || player.nickname || `#${player.id}` } : null;
  }
  return player.accountId ? { key: safeKey(`a${player.accountId}`), charId: null, name: player.nickname || `#${player.id}` } : null;
}
const nameOf = (player) => (ownerOf(player) || {}).name || player.nickname || `#${player.id}`;

function toast(player, type, description) {
  const lib = soft("fh-lib");
  try {
    if (lib && lib.notify) lib.notify(player, { type, description });
    else player.sendChat && player.sendChat(`[inventory] ${description}`);
  } catch (_) {}
}
const send = (player, event, payload) => { try { player.emit(event, JSON.stringify(payload)); } catch (_) {} };

// ---- store
const wantsHrp = config.backend === "hrp";   // only when asked for: a resource named hrp-inventario may be just a compatibility layer
const native = createNative({
  catalog: () => (typeof InventoryCatalog !== "undefined" ? InventoryCatalog : null),
  setTimeout, clearTimeout,
  // hrp-inventario's client hides the game's own "item added" banners when asked
  before: (player) => { if (wantsHrp) send(player, "hrp-inventario:quiet", { ms: 8000 }); },
});
const emit = (name, ...args) => { try { Events.emit(name, ...args); } catch (_) {} };
const context = { config, dir: DATA_DIR, files, path, logger, native, soft, owner: ownerOf, setTimeout, clearTimeout, emit, slots: SLOTS, stashSlots: STASH_SLOTS };
const store = wantsHrp ? createHrp(context) : createBuiltin(context);

const lock = util.createLocks();
const limiter = util.createLimiter({ limit: 30, windowMs: 3000, now: () => Date.now() });
const playerKey = (player) => `p:${player.id}`;

const openFor = new Set();
const focusOf = new Map();    // playerId -> player chosen with fh-target
const stashOpen = new Map();  // playerId -> stash point name
const layouts = new Map();    // playerId -> { key, map: Map(itemKey -> [[slot, amount]]) }

// ---- hooks: other resources can refuse an action
const hooks = new Map();
function registerHook(event, fn) {
  if (typeof fn !== "function") throw new TypeError("a hook is a function");
  const set = hooks.get(event) || new Set();
  set.add(fn);
  hooks.set(event, set);
  return () => set.delete(fn);
}
async function allowed(event, payload) {
  for (const fn of hooks.get(event) || []) {
    let ok;
    try { ok = await fn(payload); } catch (error) { logger.warn(`A '${event}' hook failed, action allowed: ${messageOf(error)}`); continue; }
    if (ok === false) throw new Error("You cannot do that here.");
  }
}

// ---- clothing shop fittings
// Pieces lent for a fitting are in the game inventory so they show on the body, but never in the bag.
const fittingHidden = new Map();  // playerId -> Set(itemId)
const fitting = Object.freeze({
  set(playerId, ids) { if (Array.isArray(ids) && ids.length) fittingHidden.set(playerId, new Set(ids.map(String))); else fittingHidden.delete(playerId); return true; },
  clear(playerId) { return fittingHidden.delete(playerId); },
});
const isLent = (player, itemId) => Boolean(fittingHidden.get(player.id) && fittingHidden.get(player.id).has(itemId));

// ---- the model: what the player sees
const keyOf = (row) => (row.source === "custom" ? `c:${row.name}:${JSON.stringify(row.metadata || {})}` : `n:${row.itemId}:${row.variation || ""}`);
function nativeRows(player) {
  return native.rows(player).filter((r) => !isCoin(r) && !isLent(player, r.itemId) && r.count > 0).map((r) => {
    const gear = r.kind === "gear" || Boolean(gearTypeOf(r.itemId));
    const known = store.fromNative(r.itemId);
    const info = native.describe(r.itemId, known);
    const def = native.definition(r.itemId);
    return {
      source: "native", name: r.itemId, itemId: r.itemId, variation: r.variation || "", amount: r.count, ...info, weight: 0,
      kind: r.kind || info.kind, gearType: gear ? gearTypeOf(r.itemId) : null, equipped: r.equipped === true,
      identified: r.identified === true, stats: r.stats || null, appearanceOverride: r.appearanceOverride || "", metadata: {},
      usable: !gear && (known && known.usable !== undefined ? known.usable === true : /potion|plant|consum/i.test(`${(def && def.itemType) || ""} ${info.category} ${r.itemId}`)),
    };
  });
}
async function layoutOf(player) {
  const owner = ownerOf(player);
  let entry = layouts.get(player.id);
  if (entry && entry.key === owner.key) return entry;
  const saved = await store.layout(player);
  entry = { key: owner.key, map: new Map(Object.entries(saved || {}).filter(([, v]) => Array.isArray(v) || Number.isInteger(v))) };
  layouts.set(player.id, entry);
  return entry;
}
const saveLayout = (player, entry) => { try { store.saveLayout(player, Object.fromEntries(entry.map)); } catch (error) { logger.warn(`Layout not saved: ${messageOf(error)}`); } };
const partAt = (map, key, slot) => (map.get(key) || []).find((p) => p[0] === slot) || null;
const keyAt = (map, slot) => { for (const [key, parts] of map) if (parts.some((p) => p[0] === slot)) return key; return null; };
function firstFree(map) {
  const taken = new Set([...map.values()].flat().map((p) => p[0]));
  for (let s = 1; s <= SLOTS; s++) if (!taken.has(s)) return s;
  return null;
}
function dropEmpty(map, key) {
  const parts = (map.get(key) || []).filter((p) => p[1] > 0);
  if (parts.length) map.set(key, parts); else map.delete(key);
}
function takeFromSlot(player, item, amount) {
  const entry = layouts.get(player.id);
  const part = entry && partAt(entry.map, item.key, item.slot);
  if (!part) return;
  part[1] -= amount;
  dropEmpty(entry.map, item.key);
  saveLayout(player, entry);
}

// ---- the wand slot
// Not one of the game's gear slots: the wand stays one of our items, and the layout says which one is in the slot.
const WAND_SLOT = 1000;
const isWand = (item) => item.source === "custom" && item.name === "wand";
const lastWand = new Map(); // playerId -> what the slot held when it was last read
const inWandSlot = (entry, key) => (entry.map.get(key) || []).some((p) => p[0] === WAND_SLOT);

// ---- the broom slot
// Same idea for the game's brooms: they stay in the game's inventory, the layout says which one is in the slot,
// and the client lets only that one be flown (fh-inventory:broom).
const BROOM_SLOT = 1001;
const isBroom = (item) => item.source === "native" && !item.gearType && /^broom/i.test(item.itemId || "");
const lastBroom = new Map(); // playerId -> the broom the client was last told about
// The two slots that are ours rather than the game's: equipment name -> place in the layout and what fits there.
const OWN_SLOTS = { wand: { at: WAND_SLOT, name: "Wand", fits: isWand }, broom: { at: BROOM_SLOT, name: "Broom", fits: isBroom } };
const inOwnSlot = (entry, key, at) => (entry.map.get(key) || []).some((p) => p[0] === at);
function toldBroom(player, item, force) {
  const itemId = item ? item.itemId : null;
  if (!force && lastBroom.get(player.id) === itemId) return;
  lastBroom.set(player.id, itemId);
  send(player, "fh-inventory:broom", { itemId });
}
function toldWand(player, owner, item) {
  const metadata = item ? item.metadata || {} : null;
  const state = `${owner}:${JSON.stringify(metadata)}`;
  const before = lastWand.get(player.id);
  lastWand.set(player.id, state);
  // An empty slot seen for the first time is not a change.
  if (before === state || (before === undefined && !item)) return;
  emit("fh-inventory:wandChanged", player, metadata);
}

async function bagOf(player) {
  if (!ownerOf(player)) throw new Error("Choose a character first.");
  const [custom, entry] = [await store.custom(player), await layoutOf(player)];
  const equipment = {};
  const groups = new Map();
  for (const row of [...custom.rows, ...nativeRows(player)]) {
    const item = { gearType: null, variation: "", equipped: false, ...row, key: keyOf(row) };
    // What is worn is what the server's inventory says is worn: it does not wait for the player's game.
    if (item.gearType && item.equipped && !equipment[item.gearType]) { equipment[item.gearType] = item; continue; }
    const group = groups.get(item.key);
    if (group) { group.amount += item.amount; group.weight += item.weight; }
    else groups.set(item.key, item);
  }
  // Layout: each item has stacks [slot, amount], always brought back in line with what is really owned.
  const before = JSON.stringify([...entry.map]);
  const used = new Set();
  const next = new Map();
  for (const [key, item] of groups) {
    const saved = entry.map.get(key);
    const wanted = Array.isArray(saved) ? saved : Number.isInteger(saved) ? [[saved, item.amount]] : [];
    const parts = [];
    let sum = 0;
    for (const pair of wanted) {
      const slot = Array.isArray(pair) ? pair[0] : 0, amount = Array.isArray(pair) ? pair[1] : 0;
      if (!Number.isInteger(slot) || slot < 1 || slot > SLOTS || used.has(slot) || !Number.isInteger(amount) || amount < 1 || sum >= item.amount) continue;
      const take = Math.min(amount, item.amount - sum);
      parts.push([slot, take]); used.add(slot); sum += take;
    }
    if (sum < item.amount) { if (parts.length) parts[0][1] += item.amount - sum; else parts.push([null, item.amount]); }
    next.set(key, parts);
  }
  // One wand and one broom may be in their slots: their place in the list (WAND_SLOT, BROOM_SLOT) is outside the bag.
  for (const own of Object.values(OWN_SLOTS)) {
    const wornKey = [...groups].find(([key, item]) => own.fits(item) && inOwnSlot(entry, key, own.at));
    if (!wornKey) continue;
    const [key, item] = wornKey;
    const rest = (next.get(key) || []).map((p) => [...p]);
    const spare = rest.reduce((t, p) => t + p[1], 0) - (item.amount - 1);
    for (let i = rest.length - 1, extra = spare; i >= 0 && extra > 0; i--) { const take = Math.min(extra, rest[i][1]); rest[i][1] -= take; extra -= take; }
    next.set(key, [[own.at, 1], ...rest.filter((p) => p[1] > 0)]);
  }
  let free = 1;
  for (const parts of next.values()) for (const part of parts) {
    if (part[0] != null) continue;
    while (used.has(free)) free++;
    part[0] = free; used.add(free);
  }
  entry.map = next;
  if (JSON.stringify([...next]) !== before) saveLayout(player, entry);

  const bag = [];
  for (const [key, item] of groups) for (const [slot, amount] of next.get(key)) {
    if (slot === WAND_SLOT) { equipment.Wand = { ...item, slot: 0, amount: 1 }; continue; }
    if (slot === BROOM_SLOT) { equipment.Broom = { ...item, slot: 0, amount: 1 }; continue; }
    bag.push({ ...item, slot, amount, total: item.amount, weight: item.amount ? (item.weight * amount) / item.amount : 0 });
  }
  toldWand(player, ownerOf(player).key, equipment.Wand);
  toldBroom(player, equipment.Broom);
  const weight = [...groups.values()].reduce((t, i) => t + i.weight, 0);
  return { bag, equipment, weight, maxWeight: custom.maxWeight, slots: bag.reduce((m, i) => Math.max(m, i.slot), SLOTS) };
}

function nearbyList(player) {
  const here = positionOf(player);
  if (!here) return [];
  return allPlayers()
    .filter((p) => p.id !== player.id && ownerOf(p) && positionOf(p) && vwOf(p) === vwOf(player))
    .map((p) => ({ id: p.id, name: nameOf(p), distance: dist(here, p.position) }))
    .filter((p) => p.distance <= GIVE_DISTANCE)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 8)
    .map((p) => ({ ...p, distance: Math.round(p.distance / 10) * 10 }));
}
const publicItem = (i) => ({
  key: i.key, slot: i.slot, source: i.source, name: i.name, itemId: i.itemId || null, variation: i.variation || "", label: i.label, description: (i.metadata && i.metadata.description) || i.description || "",
  icon: i.icon || "", category: i.category || "", kind: i.kind || "item", amount: i.amount, total: i.total != null ? i.total : i.amount,
  weight: i.weight || 0, usable: i.usable === true, gearType: i.gearType || null, equipped: i.equipped === true,
});
function bodyOf(player) {
  try { const look = player.getLook && player.getLook(); if (look && look.gender) return look.gender; } catch (_) {}
  return player.gender === "female" ? "female" : "male";
}
const houseOf = (player) => { try { return ["Gryffindor", "Hufflepuff", "Ravenclaw", "Slytherin"].includes(player.house) ? player.house : ""; } catch (_) { return ""; } };

async function stashModel(player) {
  const name = stashOpen.get(player.id);
  const point = name && points().find((p) => p.name === name);
  if (!point) { stashOpen.delete(player.id); return null; }
  // A point without a group keeps its own contents for each character (private); a group point is one stash for
  // the whole group (shared). The page titles it either way.
  const shared = isShared(point);
  const view = await store.stashView(player, point.name, shared);
  return { name: point.name, label: point.label || point.name, shared, slots: STASH_SLOTS, items: view.items.map((e) => publicItem({ ...e, key: `s:${e.slot}`, gearType: e.kind === "gear" ? gearTypeOf(e.itemId) : null, usable: false })) };
}
async function buildModel(player) {
  const m = await bagOf(player);
  const coin = native.rows(player).find(isCoin);
  const equipment = {};
  for (const [slot, item] of Object.entries(m.equipment)) equipment[slot] = publicItem({ ...item, slot: 0 });
  return {
    title: nameOf(player), slots: m.slots, hotbar: HOTBAR, weight: m.weight, maxWeight: m.maxWeight,
    coins: coin ? { amount: coin.count, icon: "" } : null, gender: bodyOf(player), house: houseOf(player),
    gearSlots: [...GEAR_TYPES, "Broom"], equipment, items: m.bag.map(publicItem),
    nearby: nearbyList(player), focus: focusOf.get(player.id) || null,
    ground: stashOpen.has(player.id) ? null : groundModel(player),
    stash: stashOpen.has(player.id) ? await stashModel(player) : null,
  };
}

// ---- sending
// Many changes in a row produce one update, and an update identical to the last one is not sent.
const pendingSend = new Map();   // playerId -> timer
const lastSent = new Map();      // playerId -> JSON
async function push(player, force) {
  const json = JSON.stringify(await buildModel(player));
  if (!force && lastSent.get(player.id) === json) return;
  lastSent.set(player.id, json);
  try { player.emit("fh-inventory:show", json); } catch (_) {}
}
function refresh(player, delay = 60, force = false) {
  if (!openFor.has(player.id)) return;
  if (force) lastSent.delete(player.id);
  if (pendingSend.has(player.id)) return;
  pendingSend.set(player.id, setTimeout(() => {
    pendingSend.delete(player.id);
    if (openFor.has(player.id)) push(player).catch((e) => logger.warn(`Update for #${player.id} failed: ${messageOf(e)}`));
  }, delay));
}
const refreshAll = () => { for (const id of openFor) { const p = playerById(id); if (p) refresh(p); } };
// The page moves items before the server answers: on a refusal the true state is sent again.
function fail(player, message) {
  send(player, "fh-inventory:error", { message });
  refresh(player, 20, true);
}
const act = (player, keys, work) => lock(keys || [playerKey(player)], work).catch((error) => fail(player, messageOf(error)));

function closeState(id) {
  openFor.delete(id); stashOpen.delete(id); focusOf.delete(id); lastSent.delete(id);
}
function open(player, focus) {
  if (!ownerOf(player)) return toast(player, "error", "Choose a character first.");
  focusOf.delete(player.id);
  if (focus != null) focusOf.set(player.id, focus);
  stashOpen.delete(player.id);
  const point = stashPointAt(player);
  openFor.add(player.id);
  lock([playerKey(player)], async () => {
    // A group stash opens only for its group; anyone else gets their bag and the ground, as away from a stash.
    // A shared stash is used by one member at a time: the next one gets their bag and is told why.
    if (point && await mayOpen(player, point)) {
      if (usedByAnother(player, point)) toast(player, "error", "This stash is in use by someone else.");
      else stashOpen.set(player.id, point.name);
    }
    await push(player, true);
  }).catch((error) => {
    closeState(player.id);
    logger.warn(`Inventory unavailable for #${player.id}: ${messageOf(error)}`);
    toast(player, "error", messageOf(error));
  });
}
function close(player) {
  closeState(player.id);
  send(player, "fh-inventory:close", {});
}

// Every message from a client: size limit, rate limit, and never an exception into the runtime.
function onClient(event, handler) {
  Events.onClient(`fh-inventory:${event}`, (player, raw) => {
    if (!player || !limiter.allow(player.id)) return;
    const req = parsePayload(raw);
    if (!req) return;
    try { handler(player, req); } catch (error) { logger.warn(`'${event}' from #${player.id} failed: ${messageOf(error)}`); }
  });
}
onClient("open", (player, req) => open(player, intIn(req.focus, 0, 1e9)));
onClient("closed", (player) => closeState(player.id));

// The bag entry a request points at.
async function pick(player, req) {
  const m = await bagOf(player);
  const key = text(req.key, 600), from = intIn(req.from, 1, 500);
  const item = m.bag.find((i) => i.key === key && i.slot === from);
  if (!item) throw new Error("Item not found.");
  return { m, item };
}
// A requested amount: absent means the whole stack, anything not a possible quantity is refused.
function amountOf(req, max) {
  if (req.amount === undefined || req.amount === null) return max;
  const n = intIn(req.amount, 1, MAX_AMOUNT);
  if (n === null || n > max) throw new Error("Invalid amount.");
  return n;
}

// ---- move / split / use / wear
async function move(player, key, from, to, amount) {
  const { m, item } = await pick(player, { key, from });
  if (to === from) return;
  const entry = layouts.get(player.id);
  const part = partAt(entry.map, item.key, from);
  const n = amount === undefined || amount === null ? part[1] : amountOf({ amount }, part[1]);
  const other = keyAt(entry.map, to);
  if (other === item.key) { partAt(entry.map, item.key, to)[1] += n; part[1] -= n; dropEmpty(entry.map, item.key); }
  else if (!other) {
    if (n === part[1]) part[0] = to; else { part[1] -= n; entry.map.get(item.key).push([to, n]); }
  } else {
    if (n !== part[1]) throw new Error("Pick an empty slot to split.");
    partAt(entry.map, other, to)[0] = from;
    part[0] = to;
  }
  saveLayout(player, entry);
  refresh(player, 0);
}
onClient("move", (player, req) => {
  const from = intIn(req.from, 1, 500), to = intIn(req.to, 1, SLOTS);
  if (from === null || to === null) return fail(player, "Invalid move.");
  act(player, null, () => move(player, req.key, from, to, req.amount));
});
onClient("split", (player, req) => act(player, null, async () => {
  const { item } = await pick(player, req);
  const entry = layouts.get(player.id);
  if (item.amount < 2) throw new Error("This stack cannot be split.");
  const n = intIn(req.amount, 1, item.amount - 1);
  if (n === null) throw new Error("Invalid amount.");
  const to = firstFree(entry.map);
  if (!to) throw new Error("No free slots.");
  await move(player, item.key, item.slot, to, n);
}));

async function useItem(player, item) {
  if (!item.usable) throw new Error("This item cannot be used.");
  await allowed("use", { player, item: publicItem(item) });
  if (item.source === "custom") {
    const used = await store.use(player, item);
    if (used) takeFromSlot(player, item, 1);
    return used;
  }
  await native.call(player, "use", [item.itemId, item.variation ? { variation: item.variation } : {}]);
  takeFromSlot(player, item, 1);
  return true;
}
onClient("use", (player, req) => {
  act(player, null, async () => {
    const { item } = await pick(player, { key: req.key, from: req.slot });
    if (await useItem(player, item)) close(player); else refresh(player);
  });
});
onClient("hotbar", (player, req) => {
  const slot = intIn(req.slot, 1, HOTBAR);
  if (!HOTBAR || slot === null) return;
  act(player, null, async () => {
    const item = (await bagOf(player)).bag.find((i) => i.slot === slot);
    if (item && item.usable) await useItem(player, item);
  });
});

function applyGear(player, change) {
  return new Promise((resolve, reject) => {
    const gear = player.gear;
    if (!gear || typeof gear.apply !== "function") return reject(new Error("Equipment is not ready."));
    const timer = setTimeout(() => reject(new Error("The game did not answer.")), 8000);
    gear.apply(change, (error, result) => {
      clearTimeout(timer);
      const bad = result && Array.isArray(result.changes) ? result.changes.find((c) => c && c.ok === false) : null;
      if (error || bad) {
        const code = (error && error.code) || (bad && (bad.code || bad.error)) || "REFUSED";
        reject(Object.assign(new Error("The game refused the change."), { code }));
      } else resolve(result);
    });
  });
}
const gearRef = (item) => (item.variation ? { itemId: item.itemId, variation: item.variation } : item.itemId);
const gearSlotName = (player, wanted) => {
  let slots = [];
  try { slots = (player.gear && player.gear.slots()) || []; } catch (_) {}
  return slots.find((s) => lower(s) === lower(wanted)) || null;
};
// Puts one unit of the stack at `from` in one of our slots; what was there takes its place in the bag.
async function intoOwnSlot(player, key, from, at) {
  const entry = layouts.get(player.id);
  const part = partAt(entry.map, key, from);
  if (!part) throw new Error("Item not found.");
  const held = [...entry.map.keys()].find((k) => inOwnSlot(entry, k, at));
  if (held === key) return; // the same one is already there
  part[1] -= 1;
  dropEmpty(entry.map, key);
  if (held) {
    const back = keyAt(entry.map, from) ? firstFree(entry.map) : from;
    partAt(entry.map, held, at)[0] = back || from;
  }
  if (!entry.map.has(key)) entry.map.set(key, []);
  entry.map.get(key).push([at, 1]);
  saveLayout(player, entry);
  await bagOf(player);
}
async function outOfOwnSlot(player, to, at) {
  await bagOf(player);
  const entry = layouts.get(player.id);
  const key = [...entry.map.keys()].find((k) => inOwnSlot(entry, k, at));
  if (!key) return;
  const slot = to !== null && !keyAt(entry.map, to) ? to : firstFree(entry.map);
  if (!slot) throw new Error("No free slots.");
  partAt(entry.map, key, at)[0] = slot;
  saveLayout(player, entry);
  await bagOf(player);
}
const intoWandSlot = (player, key, from) => intoOwnSlot(player, key, from, WAND_SLOT);
// Which of our slots an equip request is about: the item's own, or the slot it was dropped on.
const ownSlotFor = (item, slot) => Object.values(OWN_SLOTS).find((own) => own.fits(item) || lower(slot) === lower(own.name)) || null;
onClient("equip", (player, req) => act(player, null, async () => {
  const { m, item } = await pick(player, req);
  const own = ownSlotFor(item, req.slot);
  if (own) {
    if (!own.fits(item) || (req.slot && lower(req.slot) !== lower(own.name))) throw new Error("This item does not go in that slot.");
    await intoOwnSlot(player, item.key, item.slot, own.at);
    return refresh(player, 0);
  }
  if (!item.gearType) throw new Error("This is not a piece of clothing.");
  const slot = gearSlotName(player, item.gearType);
  if (!slot || (req.slot && lower(req.slot) !== lower(slot))) throw new Error("This item does not go in that slot.");
  const previous = m.equipment[item.gearType];
  await applyGear(player, { [slot]: gearRef(item) });
  const entry = layouts.get(player.id);
  if (previous) { entry.map.delete(item.key); entry.map.set(previous.key, [[item.slot, 1]]); saveLayout(player, entry); }
  refresh(player, 0); setTimeout(() => refresh(player, 0), 500);
}));
onClient("unequip", (player, req) => act(player, null, async () => {
  const own = OWN_SLOTS[lower(req.slot)];
  if (own) { await outOfOwnSlot(player, intIn(req.to, 1, SLOTS), own.at); return refresh(player, 0); }
  const slot = gearSlotName(player, text(req.slot, 20));
  if (!slot) throw new Error("Invalid slot.");
  const worn = (await bagOf(player)).equipment[GEAR_TYPES.find((t) => lower(t) === lower(slot))];
  if (!worn) return refresh(player, 0, true);
  await applyGear(player, { [slot]: null });
  const to = intIn(req.to, 1, SLOTS);
  const entry = layouts.get(player.id);
  // The piece goes where it was dragged only if that slot is empty; otherwise the first free one.
  if (to !== null && !keyAt(entry.map, to)) { entry.map.set(worn.key, [[to, 1]]); saveLayout(player, entry); }
  refresh(player, 0); setTimeout(() => refresh(player, 0), 500);
}));

// ---- items changing hands
// A "stack" is a plain record that can be handed over, stored or left on the ground.
function stackFrom(item, amount) {
  const base = { amount, label: item.label, description: item.description || "", icon: item.icon || "", category: item.category || "", itemKind: item.kind || "item", weight: item.amount ? (item.weight || 0) / item.amount : 0 };
  return item.source === "custom"
    ? { kind: "custom", name: item.name, metadata: item.metadata || {}, ...base }
    : { kind: "native", itemId: item.itemId, variation: item.variation || "", gearType: item.gearType || null, identified: item.identified === true, stats: item.stats || null, ...base };
}
function checkTransferable(player, item, amount) {
  if (LOCKED.has(lower(item.kind))) throw new Error("This item cannot be moved.");
  if (item.gearType) {
    if (config.allowClothingTransfer === false) throw new Error("Clothing cannot be moved here.");
    if (item.equipped) throw new Error("Take the worn item off first.");
    if (amount !== 1) throw new Error("Invalid amount.");
  }
}
const takeFromBag = (player, stack) => (stack.kind === "custom" ? store.remove(player, stack.name, stack.amount, stack.metadata) : native.take(player, stack));
const putInBag = (player, stack) => (stack.kind === "custom" ? store.add(player, stack.name, stack.amount, stack.metadata) : native.give(player, stack));

onClient("give", (player, req) => {
  const target = playerById(intIn(req.to, 0, 1e9));
  if (!target || target.id === player.id) return fail(player, "Nobody there.");
  act(player, [playerKey(player), playerKey(target)], async () => {
    const near = () => positionOf(player) && positionOf(target) && vwOf(player) === vwOf(target) && dist(player.position, target.position) <= GIVE_DISTANCE;
    if (!ownerOf(target)) throw new Error("That player is not in the world.");
    if (!near()) throw new Error("That player is too far away.");
    const { item } = await pick(player, req);
    const amount = amountOf(req, item.amount);
    checkTransferable(player, item, amount);
    const stack = stackFrom(item, amount);
    await allowed("give", { player, target, item: publicItem(item), amount });
    if (!playerById(target.id) || !near()) throw new Error("That player is gone.");
    const from = positionOf(player);
    const at = { x: from.x, y: from.y, z: from.z }, world = vwOf(player);
    await takeFromBag(player, stack);
    try { await putInBag(target, stack); }
    catch (error) {
      try { await putInBag(player, stack); }
      catch (undo) {
        // Neither side can hold it: it goes on the ground rather than vanish.
        logger.error(`Give could not be undone for #${player.id} (${messageOf(undo)}): ${stack.label} x${amount} left on the ground`);
        addToGround(at, world, stack, null);   // synchronous: no lock to take (taking one here could deadlock)
      }
      throw new Error(`${nameOf(target)} cannot carry that: ${messageOf(error)}`);
    }
    takeFromSlot(player, item, amount);
    toast(player, "success", `Given ${amount}x ${stack.label} to ${nameOf(target)}`);
    toast(target, "inform", `Received ${amount}x ${stack.label} from ${nameOf(player)}`);
    logger.info(`give: #${player.id} ${nameOf(player)} -> #${target.id} ${nameOf(target)}: ${stack.label} x${amount}`);
    refresh(player, 0); refresh(target, 60);
  });
});

// ---- ground drops
const DROP_FILE = path.resolve(process.cwd(), "data/fh-drops.json");
const drops = new Map();   // id -> { id, x, y, z, vw, created, by, stacks, obj }
let nextDropId = 1, dropTimer = null;
const lifetime = () => clampInt(config.dropLifetimeMinutes, 1, 525600, 720) * 60000;

function writeDrops() {
  clearTimeout(dropTimer); dropTimer = null;
  try { files.write(DROP_FILE, { nextDropId, drops: [...drops.values()].map(({ obj, ...rest }) => rest) }); }
  catch (error) { logger.warn(`Drops not saved: ${messageOf(error)}`); }
}
const saveDrops = () => { if (!dropTimer) dropTimer = setTimeout(writeDrops, 800); };
function spawnObject(drop) {
  try {
    const obj = WorldObject.create(`fh-drop-${drop.id}`, config.dropModel, { x: drop.x, y: drop.y, z: drop.z, scale: Number(config.dropScale) || 0.35, collision: false, drawDistance: 6000 });
    if (obj && drop.vw) { try { obj.setVirtualWorld(drop.vw); } catch (_) {} }
    drop.obj = obj || null;
  } catch (error) { drop.obj = null; logger.warn(`Drop #${drop.id} has no visible object: ${messageOf(error)}`); }
}
function removeDrop(drop) {
  try { if (drop.obj) drop.obj.destroy(); } catch (_) {}
  drops.delete(drop.id);
  saveDrops();
  broadcastDrops();
}
const footOf = (pos) => ({ x: pos.x, y: pos.y, z: pos.z - 90 });
function nearestDrop(player, within = PICKUP_DISTANCE) {
  const pos = positionOf(player);
  if (!pos) return null;
  const foot = footOf(pos);
  let best = null, bestDistance = within;
  for (const d of drops.values()) {
    if (d.vw !== vwOf(player)) continue;
    const far = dist(foot, d);
    if (far <= bestDistance) { best = d; bestDistance = far; }
  }
  return best;
}
const sameStack = (a, b) => a.kind === b.kind && (a.kind === "custom"
  ? a.name === b.name && JSON.stringify(a.metadata || {}) === JSON.stringify(b.metadata || {})
  : a.itemId === b.itemId && (a.variation || "") === (b.variation || "") && !a.gearType);
function dropFor(pos, world, stack) {
  const foot = footOf(pos);
  return [...drops.values()].find((d) => d.vw === world && dist(foot, d) <= 120 && (d.stacks.length < MAX_STACKS_PER_DROP || d.stacks.some((s) => sameStack(s, stack)))) || null;
}
function addToGround(pos, world, stack, by) {
  let drop = dropFor(pos, world, stack);
  if (!drop) {
    const foot = footOf(pos);
    drop = { id: nextDropId++, x: Math.round(foot.x), y: Math.round(foot.y), z: Math.round(foot.z), vw: world, created: Date.now(), by, stacks: [], obj: null };
    drops.set(drop.id, drop);
    spawnObject(drop);
  }
  const same = drop.stacks.find((s) => sameStack(s, stack));
  if (same) same.amount += stack.amount; else drop.stacks.push({ ...stack });
  drop.created = Date.now();
  saveDrops();
  broadcastDrops();
  return drop;
}
function groundModel(player) {
  const d = nearestDrop(player);
  return {
    id: d ? d.id : null,
    items: d ? d.stacks.map((s, i) => publicItem({ ...s, source: s.kind, kind: s.itemKind, key: `g:${d.id}:${i}`, slot: i + 1, weight: (s.weight || 0) * s.amount, usable: false })) : [],
  };
}
function broadcastDrops(only) {
  const payload = { drops: [...drops.values()].filter((d) => d.obj).map((d) => ({ id: d.id, netId: d.obj.id, x: d.x, y: d.y, z: d.z })) };
  if (only) return send(only, "fh-inventory:drops", payload);
  try { Events.emitAllClients("fh-inventory:drops", JSON.stringify(payload)); } catch (_) {}
}
function loadDrops() {
  for (const d of drops.values()) { try { if (d.obj) d.obj.destroy(); } catch (_) {} }
  drops.clear();
  let saved = null;
  try { saved = files.read(DROP_FILE); } catch (error) { logger.warn(`Drops not loaded: ${messageOf(error)}`); }
  if (!saved) return;
  nextDropId = clampInt(saved.nextDropId, 1, 1e12, 1);
  const cutoff = Date.now() - lifetime();
  for (const d of list(saved.drops)) {
    if (!d || !Array.isArray(d.stacks) || !d.stacks.length || (d.created || 0) < cutoff) continue;
    const drop = { id: d.id, x: d.x, y: d.y, z: d.z, vw: d.vw || 0, created: d.created, by: d.by || null, stacks: d.stacks, obj: null };
    drops.set(drop.id, drop);
    spawnObject(drop);
    nextDropId = Math.max(nextDropId, drop.id + 1);
  }
  logger.info(`Restored ${drops.size} ground drop(s).`);
}

onClient("drop", (player, req) => act(player, [playerKey(player), "drops"], async () => {
  if (stashOpen.has(player.id)) throw new Error("Close the stash first.");
  if (!positionOf(player)) throw new Error("Position unavailable.");
  const { item } = await pick(player, req);
  const amount = amountOf(req, item.amount);
  checkTransferable(player, item, amount);
  const stack = stackFrom(item, amount);
  const owner = ownerOf(player), pos = player.position, world = vwOf(player);
  if (!dropFor(pos, world, stack)) {
    if (drops.size >= clampInt(config.maxDrops, 1, 5000, 300)) throw new Error("There are too many items on the ground.");
    const mine = [...drops.values()].filter((d) => d.by === owner.key).length;
    if (mine >= clampInt(config.maxDropsPerPlayer, 1, 5000, 20)) throw new Error("You have left too many things lying around.");
  }
  await allowed("drop", { player, item: publicItem(item), amount });
  await takeFromBag(player, stack);
  takeFromSlot(player, item, amount);
  const drop = addToGround(pos, world, stack, owner.key);
  toast(player, "inform", `Dropped ${amount}x ${stack.label}`);
  logger.info(`drop: #${player.id} ${nameOf(player)}: ${stack.label} x${amount} at ${drop.x},${drop.y},${drop.z}`);
  refreshAll();
}));

onClient("pickup", (player, req) => act(player, [playerKey(player), "drops"], async () => {
  const drop = drops.get(intIn(req.drop, 1, 1e12));
  if (!drop) throw new Error("That is gone.");
  if (nearestDrop(player) !== drop) throw new Error("Too far from the items.");
  const index = intIn(req.index, 1, MAX_STACKS_PER_DROP * 4);
  const stack = index === null ? null : drop.stacks[index - 1];
  if (!stack) throw new Error("That item is gone.");
  const amount = amountOf(req, stack.amount);
  await allowed("pickup", { player, item: { ...stack }, amount });
  await putInBag(player, { ...stack, amount });
  stack.amount -= amount;
  if (stack.amount <= 0) drop.stacks.splice(index - 1, 1);
  if (!drop.stacks.length) removeDrop(drop); else saveDrops();
  toast(player, "success", `Picked up ${amount}x ${stack.label}`);
  logger.info(`pickup: #${player.id} ${nameOf(player)}: ${stack.label} x${amount}`);
  refreshAll();
}));

setInterval(() => {
  const cutoff = Date.now() - lifetime();
  for (const d of [...drops.values()]) if (d.created < cutoff) removeDrop(d);
}, 60000);

// ---- stashes
// Points set by staff. A file left by an earlier version (data/hrp-depositi.json) is picked up as it is.
const legacyPoints = path.resolve(process.cwd(), "data/hrp-depositi.json");
const POINTS_FILE = fs.existsSync(legacyPoints) ? legacyPoints : path.resolve(process.cwd(), "data/fh-stashes.json");
let stashFile = { points: [] };
try { stashFile = files.read(POINTS_FILE) || { points: [] }; } catch (error) { logger.warn(`Stash points not loaded: ${messageOf(error)}`); }
if (!Array.isArray(stashFile.points)) stashFile.points = [];
const registeredStashes = new Map();  // name -> point, added by other resources
const points = () => [...registeredStashes.values(), ...stashFile.points.filter((p) => !registeredStashes.has(p.name))];
const locationOf = (player) => { try { return typeof player.location === "function" ? player.location() : null; } catch (_) { return null; } };
function stashPointAt(player) {
  const pos = positionOf(player);
  if (!pos) return null;
  const location = locationOf(player);
  return points().find((p) => {
    if (p.areaId && location && location.areaId && lower(p.areaId) !== lower(location.areaId)) return false;
    if (p.virtualWorld != null && p.virtualWorld !== vwOf(player)) return false;
    return dist(pos, p) <= (Number(p.radius) || Number(config.stashRadius) || 200);
  }) || null;
}
// ---- group stashes
// A point with "group" (an hmp-core group key: house:slytherin, job:police...) and an optional "minimumGrade" is
// one stash shared by that group. Groups come from hmp-core (hmp-houses and hmp-jobs project theirs there);
// without hmp-core nobody can open a group stash.
const groupOf = (point) => (point && typeof point.group === "string" && point.group.trim() ? lower(point.group.trim()) : "");
const isShared = (point) => Boolean(groupOf(point));
async function mayOpen(player, point) {
  const group = groupOf(point);
  if (!group) return true;
  const core = soft("hmp-core");
  if (!core || !core.groups || typeof core.groups.has !== "function") return false;
  try { return Boolean(await core.groups.has(player, group, Number(point.minimumGrade) || 0)); } catch (_) { return false; }
}
// A shared stash is also locked by its own key, so two members never change it at once.
function stashKeys(player) {
  const name = stashOpen.get(player.id);
  const point = name && points().find((p) => p.name === name);
  return point && isShared(point) ? [playerKey(player), `stash:${point.name}`] : null;
}
// Who else has this shared stash open. It stays theirs while their inventory is open next to it; someone who has
// left, closed it or walked away no longer holds it.
function usedByAnother(player, point) {
  if (!isShared(point)) return false;
  for (const [id, name] of [...stashOpen]) {
    if (id === player.id || name !== point.name) continue;
    const other = playerById(id);
    const here = other && openFor.has(id) ? stashPointAt(other) : null;
    if (here && here.name === point.name) return true;
    stashOpen.delete(id);
  }
  return false;
}
async function requireStash(player) {
  const name = stashOpen.get(player.id);
  const here = stashPointAt(player);
  if (!name || !here || here.name !== name) { stashOpen.delete(player.id); throw new Error("You are too far from the stash."); }
  if (!(await mayOpen(player, here))) { stashOpen.delete(player.id); throw new Error("This stash is not yours to open."); }
  return here;
}
onClient("deposit", (player, req) => act(player, stashKeys(player), async () => {
  const point = await requireStash(player);
  const name = point.name, shared = isShared(point);
  const { item } = await pick(player, req);
  const amount = amountOf(req, item.amount);
  checkTransferable(player, item, amount);
  const to = req.to === undefined || req.to === null ? null : intIn(req.to, 1, STASH_SLOTS);
  if (req.to !== undefined && req.to !== null && to === null) throw new Error("Invalid slot.");
  await allowed("deposit", { player, stash: name, shared, group: groupOf(point) || null, item: publicItem(item), amount });
  await store.deposit(player, name, stackFrom(item, amount), to, shared);
  takeFromSlot(player, item, amount);
  logger.info(`stash '${name}'${shared ? ` (${groupOf(point)})` : ""} #${player.id}: stored ${item.name} x${amount}`);
  refresh(player, 0);
}));
onClient("withdraw", (player, req) => act(player, stashKeys(player), async () => {
  const point = await requireStash(player);
  const name = point.name, shared = isShared(point);
  const from = intIn(req.from, 1, STASH_SLOTS);
  const entry = from === null ? null : (await store.stashView(player, name, shared)).items.find((e) => e.slot === from);
  if (!entry) throw new Error("Item not found in the stash.");
  const amount = amountOf(req, entry.amount);
  await bagOf(player);
  const layout = layouts.get(player.id);
  const to = intIn(req.to, 1, SLOTS);
  const bagKey = entry.source === "custom" ? `c:${entry.name}:${JSON.stringify(entry.metadata || {})}` : `n:${entry.itemId}:${entry.variation || ""}`;
  if (to !== null) { const other = keyAt(layout.map, to); if (other && other !== bagKey) throw new Error("That bag slot is taken."); }
  await allowed("withdraw", { player, stash: name, shared, group: groupOf(point) || null, item: { ...entry }, amount });
  await store.withdraw(player, name, from, amount, shared);
  if (to !== null) {
    const parts = layout.map.get(bagKey) || [];
    const here = parts.find((p) => p[0] === to);
    if (here) here[1] += amount; else parts.push([to, amount]);
    layout.map.set(bagKey, parts);
    saveLayout(player, layout);
  }
  logger.info(`stash '${name}'${shared ? ` (${groupOf(point)})` : ""} #${player.id}: withdrew ${entry.name} x${amount}`);
  refresh(player, 0);
}));

let stashPrompts = [];
function announceStashes(only) {
  const payload = { points: points().map((p) => ({ name: p.name, x: p.x, y: p.y, z: p.z, radius: Number(p.radius) || Number(config.stashRadius) || 200 })), prompts: !soft("hmp-interact") };
  if (only) send(only, "fh-inventory:stashes", payload);
  else try { Events.emitAllClients("fh-inventory:stashes", JSON.stringify(payload)); } catch (_) {}
}
function registerStashPoints() {
  for (const off of stashPrompts) { try { off(); } catch (_) {} }
  stashPrompts = [];
  const interact = soft("hmp-interact");
  if (interact && interact.register) for (const p of points()) {
    try {
      stashPrompts.push(interact.register({
        id: `hrp-deposito.${p.name}`, resource: "fh-inventory", label: "Stash", description: p.label || (isShared(p) ? "Shared stash" : "Your personal stash"),
        position: { x: p.x, y: p.y, z: p.z }, ...(p.areaId ? { areaId: p.areaId } : {}),
        radius: Number(p.radius) || Number(config.stashRadius) || 200, requirements: { character: true },
        handler: ({ player }) => open(player),
      }));
    } catch (error) { logger.warn(`Stash prompt '${p.name}' not registered: ${messageOf(error)}`); }
  }
  announceStashes();
}

// ---- commands
async function isStaff(player, permission) {
  if (player.accountId && list(config.admins).includes(player.accountId)) return true;
  const admin = soft("hmp-admin");
  if (!admin || !admin.permissions) return false;
  try { return Boolean(await admin.permissions.has(player, permission)); } catch (_) { return false; }
}
const findPlayer = (word) => {
  const w = lower(word).replace(/^#/, "");
  return allPlayers().find((p) => String(p.id) === w) || allPlayers().find((p) => [p.nickname, p.name, nameOf(p)].some((n) => n && lower(n) === w)) || null;
};

async function stashCommand(player, cmd, args) {
  const reply = (t) => player.sendChat && player.sendChat(`[stash] ${t}`);
  if (config.staffOnlyStashPoints !== false && !(await isStaff(player, "admin.environment"))) {
    logger.info(`#${player.id} may not manage stashes (accountId ${player.accountId}; add it to "admins" to allow)`);
    return reply("Only staff can manage stash points.");
  }
  if (cmd === "stashes" || !args.length) {
    if (!points().length) return reply("No stash points. Create one with /stashpoint add <name>");
    for (const p of points()) reply(`${p.name}${p.label ? ` (${p.label})` : ""} ${isShared(p) ? `[shared: ${groupOf(p)}${Number(p.minimumGrade) ? ` grade ${Number(p.minimumGrade)}+` : ""}]` : "[private]"}: x=${p.x} y=${p.y} z=${p.z} radius=${p.radius || config.stashRadius}cm${p.areaId ? ` area=${p.areaId}` : ""}`);
    return;
  }
  const action = lower(args[0]);
  const name = lower(args[1]).trim().replace(/[^a-z0-9_-]/g, "").slice(0, 48);
  if (action === "add") {
    if (!name) return reply("Usage: /stashpoint add <name> [radius] [label]");
    const pos = positionOf(player);
    if (!pos) return reply("Position unavailable, try again.");
    const radius = clampInt(Number(args[2]) || config.stashRadius, 100, 2000, 200);
    const label = args.slice(Number(args[2]) ? 3 : 2).join(" ").trim().slice(0, 60);
    const location = locationOf(player);
    const i = stashFile.points.findIndex((p) => p.name === name);
    // Moving a point keeps who it belongs to.
    const old = i >= 0 ? stashFile.points[i] : {};
    const point = { name, ...(label ? { label } : old.label ? { label: old.label } : {}), x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z), radius, ...(location && location.areaId ? { areaId: location.areaId } : {}),
      ...(isShared(old) ? { group: groupOf(old), ...(Number(old.minimumGrade) ? { minimumGrade: Number(old.minimumGrade) } : {}) } : {}) };
    if (i >= 0) stashFile.points[i] = point; else stashFile.points.push(point);
    files.write(POINTS_FILE, stashFile, true);
    registerStashPoints();
    logger.info(`Stash point '${name}' saved by #${player.id}`);
    return reply(`Stash point '${name}' ${i >= 0 ? "updated" : "created"} here (radius ${radius} cm).`);
  }
  if (action === "remove") {
    const before = stashFile.points.length;
    stashFile.points = stashFile.points.filter((p) => p.name !== name);
    if (stashFile.points.length === before) return reply(`No stash point named '${name}'.`);
    files.write(POINTS_FILE, stashFile, true);
    registerStashPoints();
    return reply(`Stash point '${name}' removed (what players stored stays saved).`);
  }
  if (action === "group") {
    // /stashpoint group <name> <group key> [minimum grade]   |   /stashpoint group <name> none
    const point = stashFile.points.find((p) => p.name === name);
    if (!point) return reply(`No stash point named '${name}'.`);
    const group = lower(args[2] || "").trim().replace(/[^a-z0-9_:.-]/g, "").slice(0, 64);
    if (!group) return reply("Usage: /stashpoint group <name> <group, e.g. house:slytherin or job:police> [minimum grade] | /stashpoint group <name> none");
    if (group === "none" || group === "private") { delete point.group; delete point.minimumGrade; }
    else {
      point.group = group;
      const grade = clampInt(Number(args[3]) || 0, 0, 1000, 0);
      if (grade) point.minimumGrade = grade; else delete point.minimumGrade;
    }
    files.write(POINTS_FILE, stashFile, true);
    registerStashPoints();
    for (const [id, n] of [...stashOpen]) if (n === name) { const p = playerById(id); stashOpen.delete(id); if (p) refresh(p, 0, true); }
    logger.info(`Stash point '${name}' ${isShared(point) ? `shared with ${point.group}` : "made private"} by #${player.id}`);
    return reply(isShared(point)
      ? `Stash point '${name}' is now one stash shared by ${point.group}${point.minimumGrade ? ` (grade ${point.minimumGrade} and up)` : ""}.`
      : `Stash point '${name}' is private again: every character has their own contents there.`);
  }
  reply("Usage: /stashpoint add <name> [radius] [label] | /stashpoint group <name> <group|none> [grade] | /stashpoint remove <name> | /stashes");
}

async function giveCommand(player, args) {
  const reply = (t) => player.sendChat && player.sendChat(`[giveitem] ${t}`);
  if (!(await isStaff(player, "admin.inventory"))) {
    logger.info(`#${player.id} may not use /giveitem (accountId ${player.accountId}; add it to "admins" to allow)`);
    return reply("You do not have permission to use /giveitem.");
  }
  if (!args.length) return reply("Usage: /giveitem <item> [amount] [player id or name] | /giveitem list [search]");
  if (lower(args[0]) === "list") {
    const q = lower(args[1]);
    const names = store.listItems().filter((d) => !q || lower(d.name).includes(q) || lower(d.label).includes(q)).map((d) => d.name).sort();
    if (!names.length) return reply("No items match.");
    return reply(`${names.length} item(s): ${names.slice(0, 60).join(", ")}${names.length > 60 ? ", ... (add a search word)" : ""}`);
  }
  const amount = clampInt(args[1], 1, 999, 1);
  const target = args[2] ? findPlayer(args[2]) : player;
  if (!target) return reply(`Player '${args[2]}' not found.`);
  try {
    const label = await addItem(target, args[0], amount);
    reply(`Given ${amount} x ${label} to ${target.id === player.id ? "you" : `#${target.id}`}.`);
    if (target.id !== player.id) toast(target, "inform", `You received ${amount} x ${label}.`);
    logger.info(`giveitem: #${player.id} -> #${target.id}: ${text(args[0], 96)} x${amount}`);
  } catch (error) { reply(`Could not give it: ${messageOf(error)}`); }
}

const OPEN_COMMANDS = new Set(list(config.commands).map(lower).filter(Boolean));
Events.on("chatCommand", (player, _message, command, rawArgs) => {
  const cmd = lower(command);
  const args = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
  const report = (error) => logger.warn(`/${cmd} failed: ${messageOf(error)}`);
  if (OPEN_COMMANDS.has(cmd)) { if (limiter.allow(player.id)) open(player); }
  else if (cmd === "stashpoint" || cmd === "stashes") stashCommand(player, cmd, args).catch(report);
  else if (cmd === "giveitem") giveCommand(player, args).catch(report);
});

// ---- API for other resources
// A name is one of this inventory's items, or a game item id from InventoryCatalog.
const isNativeId = (name) => { try { return InventoryCatalog.has(name); } catch (_) { return false; } };
async function addItem(player, name, amount = 1, metadata) {
  const n = intIn(amount, 1, MAX_AMOUNT);
  if (n === null) throw new Error("Invalid amount.");
  const word = text(name, 96).replace(/^native:/i, "");
  const def = store.getItem(word) || (wantsHrp ? store.fromNative(word) : null);
  if (def) await store.add(player, def.name, n, metadata);
  else if (isNativeId(word)) await native.give(player, { itemId: word, amount: n, gearType: gearTypeOf(word), identified: true });
  else throw new Error(`Unknown item '${word}'.`);
  refresh(player);
  return (def && def.label) || word;
}
async function removeItem(player, name, amount = 1, metadata) {
  const n = intIn(amount, 1, MAX_AMOUNT);
  if (n === null) throw new Error("Invalid amount.");
  const word = text(name, 96).replace(/^native:/i, "");
  if (store.getItem(word)) await store.remove(player, word, n, metadata);
  else await native.take(player, { itemId: word, amount: n });
  refresh(player);
  return true;
}
async function getCount(player, name) {
  const word = text(name, 96).replace(/^native:/i, "");
  if (store.getItem(word)) return Number(await store.count(player, word)) || 0;
  return native.rows(player).filter((r) => lower(r.itemId) === lower(word)).reduce((t, r) => t + r.count, 0);
}
// The metadata of the wand in the slot, or null. Reading also reports a change (fh-inventory:wandChanged).
const wornWand = (player) => lock([playerKey(player)], async () => {
  const worn = (await bagOf(player)).equipment.Wand;
  return worn ? worn.metadata || {} : null;
});
// Puts a wand from the bag in the slot if the slot is empty. True when a wand is in the slot afterwards.
const wearWand = (player) => lock([playerKey(player)], async () => {
  const m = await bagOf(player);
  if (m.equipment.Wand) return true;
  const item = m.bag.find(isWand);
  if (!item) return false;
  await intoWandSlot(player, item.key, item.slot);
  refresh(player);
  return true;
});
const api = Object.freeze({
  wornWand, wearWand,
  registerItem: (def) => store.registerItem(def),
  getItem: (name) => store.getItem(name),
  addItem, removeItem, getCount,
  hasItem: async (player, name, amount = 1) => (await getCount(player, name)) >= amount,
  open: (player) => open(player),
  close: (player) => close(player),
  registerHook,
  registerStash(point) {
    if (!point || !point.name || ![point.x, point.y, point.z].every(Number.isFinite)) throw new TypeError("a stash needs name, x, y and z");
    registeredStashes.set(String(point.name), { ...point, name: String(point.name) });
    registerStashPoints();
    return () => { registeredStashes.delete(String(point.name)); registerStashPoints(); };
  },
});
try { Exports.register("inventory", api); Exports.register("fitting", fitting); } catch (error) { logger.warn(`Exports not registered: ${messageOf(error)}`); }

// ---- food
const FOOD = list(config.food).filter((f) => f && /^[a-z0-9_]{2,40}$/.test(String(f.name)));
// The hand each clip brings to the mouth (an item's `socket` overrides it).
const HANDS = { eat: "SKT_LeftHandSocket", drink: "SKT_RightHandSocket", drink_beer: "SKT_LeftHandSocket" };
// The game's own eating and drinking clips, one per body. They play on the whole body, so they stop if the player walks off.
const CLIPS = {
  eat: { male: "Animation/Human/Hu_Env_InterAct_Apple_Eat_anm", female: "Animation/Human/Human_F/HuF_Env_InterAct_Apple_Eat_anm" },
  drink: { male: "Animation/Human/Hu_Env_IntrAct_Drink_Water_anm", female: "Animation/Human/Human_F/HuF_Env_IntrAct_Drink_Water_anm" },
  drink_beer: { male: "Animation/Human/Hu_Env_IntrAct_Drink_Beer_anm", female: "Animation/Human/Human_F/HuF_Env_InterAct_Drink_Beer_anm" },
};
const PROP_KEY = "fh-food";
const meals = new Map();   // playerId -> timer of the meal being eaten
function endMeal(player) {
  if (!meals.has(player.id)) return;
  clearTimeout(meals.get(player.id));
  meals.delete(player.id);
  try { player.clearProp(PROP_KEY); } catch (_) {}
}
// The animation with the item in hand, then the hunger and thirst.
function eat(player, food) {
  const gain = (v) => Math.max(0, Math.min(100, Number(v) || 0));
  const hunger = gain(food.hunger), thirst = gain(food.thirst);
  const hud = soft("fh-hud");
  const ms = clampInt(food.clipMs, 500, 30000, 4000);
  const clips = CLIPS[food.anim] || CLIPS.eat;
  const clip = bodyOf(player) === "female" ? clips.female : clips.male;
  endMeal(player);
  if (food.prop) {
    try { player.equipProp(String(food.prop), { key: PROP_KEY, socket: food.socket || HANDS[food.anim] || HANDS.eat, ...(food.offset ? { offset: food.offset } : {}) }); }
    catch (error) { logger.warn(`Prop for '${food.name}' not equipped: ${messageOf(error)}`); }
  }
  meals.set(player.id, setTimeout(() => endMeal(player), ms));
  send(player, "fh-inventory:anim", { clip: `/Game/${clip}.${clip.split("/").pop()}`, clipMs: ms });
  setTimeout(() => {
    if (!hud) return;
    const got = [];
    try {
      if (hunger && hud.addHunger) { hud.addHunger(player, hunger); got.push(`hunger +${hunger}`); }
      if (thirst && hud.addThirst) { hud.addThirst(player, thirst); got.push(`thirst +${thirst}`); }
      if (got.length) toast(player, "success", `${food.label || food.name}: ${got.join(", ")}`);
    } catch (_) {}
  }, Number(food.delayMs) || Math.max(500, ms - 500));
}
onClient("mealStopped", (player) => endMeal(player));
function registerItems() {
  const entries = [
    ...list(config.items),
    ...FOOD.map((f) => ({
      name: f.name, label: f.label, description: f.description || "", category: f.category || "Food", weight: Number(f.weight) || 0.2, maxStack: Number(f.maxStack) || 10,
      usable: true, consumable: true,
      async use(ctx) {
        const hud = soft("fh-hud");
        if (meals.has(ctx.player.id)) { ctx.cancelled = true; toast(ctx.player, "inform", "You are already eating or drinking."); return; }
        // refused only when everything it restores is already full
        const full = (value, getter) => { const level = Number(value) > 0 && hud && hud[getter] ? hud[getter](ctx.player) : null; return level == null ? !(Number(value) > 0) : level >= 99.5; };
        if (full(f.hunger, "getHunger") && full(f.thirst, "getThirst") && (Number(f.hunger) > 0 || Number(f.thirst) > 0)) {
          ctx.cancelled = true;
          toast(ctx.player, "inform", Number(f.thirst) > 0 && !(Number(f.hunger) > 0) ? "You are not thirsty." : Number(f.thirst) > 0 ? "You are not hungry or thirsty." : "You are not hungry.");
          return;
        }
        eat(ctx.player, f);
      },
    })),
  ];
  for (const def of entries) { try { store.registerItem(def); } catch (error) { logger.warn(`Item '${def && def.name}' not registered: ${messageOf(error)}`); } }
}
onClient("animResult", (player, req) => logger.info(`Animation on #${player.id}: ${text(req.anim, 80).replace(/[^\w/.-]/g, "")} ${text(req.result, 40).replace(/[^\w/.: -]/g, "")}`));

// ---- new characters wear their clothes
// A new character that is wearing nothing puts on the clothes it owns, once.
const dressTimers = new Map();   // playerId -> timer
async function dress(player, attempt) {
  if (!playerById(player.id) || !ownerOf(player) || (await store.dressed(player))) return;
  const gear = native.rows(player).filter((r) => (r.kind === "gear" || gearTypeOf(r.itemId)) && !isLent(player, r.itemId));
  if (!gear.length) return;                                     // nothing given yet: the next change brings us back
  if (!gear.some((r) => r.equipped)) {
    const change = {};
    for (const r of gear) {
      const slot = r.identified !== false && gearSlotName(player, gearTypeOf(r.itemId));
      if (slot && !change[slot]) change[slot] = gearRef(r);
    }
    if (!Object.keys(change).length) return;
    try { await applyGear(player, change); }
    catch (error) {
      if (attempt >= 5) return logger.warn(`Could not dress #${player.id}: ${error.code || messageOf(error)}`);
      return scheduleDress(player, 3000, attempt + 1);          // the game may not be ready for it yet
    }
    logger.info(`Dressed #${player.id} (${nameOf(player)}): ${Object.keys(change).join(", ")}`);
  }
  store.setDressed(player);
  refresh(player);
}
function scheduleDress(player, delay, attempt = 1) {
  if (config.autoDress === false) return;
  clearTimeout(dressTimers.get(player.id));
  dressTimers.set(player.id, setTimeout(() => {
    dressTimers.delete(player.id);
    lock([playerKey(player)], () => dress(player, attempt)).catch((error) => logger.warn(`Dressing #${player.id} failed: ${messageOf(error)}`));
  }, delay));
}

// ---- built-in store: the game inventory is saved here
// player.inventory lasts only for the visit: the built-in store saves it and puts it back.
const restored = new Map();   // playerId -> owner key whose items are in the game inventory (null: between characters)
const restore = (player) => lock([playerKey(player)], () => restoreNow(player));
async function restoreNow(player) {
  if (!store.persistsNative) return;
  const owner = ownerOf(player);
  if (!owner || restored.get(player.id) === owner.key) return;
  const switched = restored.has(player.id);
  restored.delete(player.id);                                    // nothing is saved while the two do not match
  const record = store.record(owner.key);
  try {
    if (record.native) await native.call(player, "replace", [record.native]);
    else if (switched) await native.call(player, "clear", []);
  } catch (error) {
    return logger.error(`Items of ${owner.key} could not be restored, they are left as saved: ${messageOf(error)}`);
  }
  if (!playerById(player.id)) return;
  restored.set(player.id, owner.key);
  if (record.isNew && !record.native) await welcome(player);
  keep(player);
  scheduleDress(player, 1500);
}
async function welcome(player) {
  const pieces = list(config.startingGear).map(String);
  for (const itemId of pieces) {
    try { await native.call(player, "give", [itemId, 1, { identified: true, equipped: true }]); }
    catch (error) { logger.warn(`Starting gear '${itemId}' refused: ${messageOf(error)}`); }
  }
  for (const entry of list(config.startingItems)) {
    try { await addItem(player, entry && entry.name, clampInt(entry && entry.amount, 1, 999, 1)); }
    catch (error) { logger.warn(`Starting item '${entry && entry.name}' refused: ${messageOf(error)}`); }
  }
}
// Saves what the game inventory holds, under the owner it was restored for. With another character
// (or none) in place it is not saved, except as the player leaves. Pieces lent for a fitting are left out.
function keep(player, leaving) {
  if (!store.persistsNative) return;
  const key = restored.get(player.id);
  const owner = ownerOf(player);
  if (!key || (owner ? owner.key !== key : !leaving)) return;
  let rows;
  try { rows = player.inventory.list(); } catch (_) { return; }
  const record = store.record(key);
  record.native = rows.filter((r) => !isLent(player, r.itemId)).map((r) => ({ ...r }));
  store.save(key);
}

// ---- lifecycle
Events.on("playerInventoryUpdated", (player) => {
  if (!player) return;
  keep(player);
  refresh(player, 80);
  if (ownerOf(player)) scheduleDress(player, 2000);
});
Events.on("playerGearChanged", (player) => { if (player) refresh(player, 150); });
Events.on("hmp:inventory:changed", (payload) => { const p = payload && payload.player; if (p) refresh(p, 80); });
Events.on("loadingFinished", (player) => {
  if (!player) return;
  announceStashes(player);
  broadcastDrops(player);
  restore(player).catch((e) => logger.warn(`Restore failed: ${messageOf(e)}`));
});
Events.on("hmp:character:loaded", (payload) => {
  const player = payload && payload.session && payload.session.player;
  if (!player) return;
  layouts.delete(player.id);
  restore(player).catch((e) => logger.warn(`Restore failed: ${messageOf(e)}`));
  scheduleDress(player, 4000);
});
function forget(player, leaving) {
  const key = restored.get(player.id);
  if (key) keep(player, leaving);
  closeState(player.id);
  lastWand.delete(player.id);
  lastBroom.delete(player.id);
  layouts.delete(player.id);
  clearTimeout(dressTimers.get(player.id));
  clearTimeout(pendingSend.get(player.id));
  dressTimers.delete(player.id);
  pendingSend.delete(player.id);
  if (leaving) restored.delete(player.id);
  else if (restored.has(player.id)) restored.set(player.id, null);   // what the game inventory holds now is nobody's: nothing is saved until the next restore
  if (key) store.release(key);
}
Events.on("hmp:character:unloading", (payload) => { const p = payload && payload.session && payload.session.player; if (p) forget(p, false); });
Events.on("playerDisconnect", (player) => {
  if (!player) return;
  forget(player, true);
  fittingHidden.delete(player.id);
  endMeal(player);
  limiter.forget(player.id);
});
Events.on("worldReady", (player) => { broadcastDrops(player); announceStashes(player); });
onClient("hello", (player) => {
  send(player, "fh-inventory:config", { hotbar: HOTBAR });
  // The client starts out grounded: tell it which broom may fly (none without a character).
  if (ownerOf(player)) lock([playerKey(player)], async () => toldBroom(player, (await bagOf(player)).equipment.Broom, true)).catch(() => {});
  else toldBroom(player, null, true);
  broadcastDrops(player);
  announceStashes(player);
});

function start() {
  registerItems();
  registerStashPoints();
  loadDrops();
  broadcastDrops();
  // After a live restart the players are already in the world.
  for (const p of allPlayers()) restore(p).catch(() => {});
  logger.info(`Inventory ready: ${store.name} store, ${SLOTS} slots, ${points().length} stash point(s).`);
}
Events.on("resourceStart", (name) => {
  if (name === "hrp-inventario" && wantsHrp) registerItems();
  if ((name === "hmp-interact") && stashFile) registerStashPoints();
});
Events.on("resourceStop", (name) => {
  if (name !== "fh-inventory") return;
  if (dropTimer) writeDrops();
  for (const p of allPlayers()) keep(p);
  store.flushAll();
});
start();
