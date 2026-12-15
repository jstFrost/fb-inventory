"use strict";
// Built-in store: no database and no other resource. One JSON file per owner in data/fh-inventory/
// holds their custom items, game items, slot layout and stashes.

const { lower, messageOf } = require("./util.js");

module.exports = function createBuiltin(ctx) {
  const { config, dir, files, path, logger, native, owner: ownerOfPlayer, setTimeout, clearTimeout, emit } = ctx;
  const SLOTS = ctx.slots, STASH_SLOTS = ctx.stashSlots;
  const registry = new Map();     // name -> definition
  const records = new Map();      // owner key -> record
  const pendingWrites = new Map();// owner key -> timer

  const fileOf = (key) => path.join(dir, `${key}.json`);
  const sameMeta = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});

  function record(key) {
    let r = records.get(key);
    if (r) return r;
    const saved = files.read(fileOf(key));
    r = {
      isNew: !saved,
      custom: Array.isArray(saved && saved.custom) ? saved.custom.filter((e) => e && typeof e.name === "string" && e.amount > 0) : [],
      native: Array.isArray(saved && saved.native) ? saved.native : null,
      layout: saved && saved.layout && typeof saved.layout === "object" ? saved.layout : {},
      stashes: new Map(Object.entries((saved && saved.stashes) || {})),
      dressed: Boolean(saved && saved.dressed),
    };
    records.set(key, r);
    return r;
  }
  function flush(key) {
    const r = records.get(key);
    clearTimeout(pendingWrites.get(key));
    pendingWrites.delete(key);
    if (!r) return;
    try {
      files.write(fileOf(key), { custom: r.custom, native: r.native, layout: r.layout, stashes: Object.fromEntries(r.stashes), dressed: r.dressed });
      r.isNew = false;
    } catch (error) { logger.error(`Could not save ${key}: ${messageOf(error)}`); }
  }
  function save(key) {
    if (!pendingWrites.has(key)) pendingWrites.set(key, setTimeout(() => flush(key), 300));
  }
  const flushAll = () => { for (const key of [...pendingWrites.keys()]) flush(key); };
  function release(key) { flush(key); records.delete(key); }

  function need(player) {
    const o = ownerOfPlayer(player);
    if (!o) throw new Error("No active character.");
    return { key: o.key, r: record(o.key) };
  }

  // ---- item definitions
  function registerItem(def) {
    const name = lower(def && def.name);
    if (!/^[a-z0-9_]{2,48}$/.test(name)) throw new Error(`invalid item name '${def && def.name}'`);
    registry.set(name, {
      label: name, description: "", icon: "", category: "Items", kind: "item", weight: 0.1, maxStack: 50, usable: false, consumable: false,
      ...def, name,
    });
    return true;
  }
  const getItem = (name) => registry.get(lower(name)) || null;
  const listItems = () => [...registry.values()];
  const fromNative = () => null;

  // ---- weight and room
  const weightOf = (list) => list.reduce((t, e) => t + e.amount * (Number(getItem(e.name) && getItem(e.name).weight) || 0), 0);
  const stacksOf = (list) => list.reduce((t, e) => t + Math.ceil(e.amount / Math.max(1, Number(getItem(e.name) && getItem(e.name).maxStack) || 1)), 0);
  function checkRoom(player, list) {
    const max = Number(config.maxWeight) || 0;
    if (max > 0 && weightOf(list) > max + 1e-9) throw new Error("Too heavy to carry.");
    if (stacksOf(list) + native.groups(player) > SLOTS) throw new Error("No room in the bag.");
  }
  function withAdded(list, name, amount, metadata) {
    const next = list.map((e) => ({ ...e }));
    const hit = next.find((e) => e.name === name && sameMeta(e.metadata, metadata));
    if (hit) hit.amount += amount; else next.push({ name, amount, metadata: metadata || {} });
    return next;
  }
  function withRemoved(list, name, amount, metadata) {
    const next = list.map((e) => ({ ...e }));
    const hit = next.find((e) => e.name === name && (metadata === undefined || sameMeta(e.metadata, metadata)));
    if (!hit || hit.amount < amount) throw new Error("You do not have enough of that.");
    hit.amount -= amount;
    return next.filter((e) => e.amount > 0);
  }

  // ---- bag
  function row(e, index) {
    const def = getItem(e.name) || {};
    return {
      source: "custom", ref: index, name: e.name, itemId: def.nativeIcon || null, metadata: e.metadata || {}, amount: e.amount,
      label: def.label || e.name, description: def.description || "", icon: def.icon || "", category: def.category || "", kind: def.kind || "item",
      weight: (Number(def.weight) || 0) * e.amount, usable: def.usable === true,
    };
  }
  async function custom(player) {
    const { r } = need(player);
    return { rows: r.custom.map(row), maxWeight: Number(config.maxWeight) || 0 };
  }
  async function add(player, name, amount, metadata) {
    const { key, r } = need(player);
    const def = getItem(name);
    if (!def) throw new Error(`Unknown item '${name}'.`);
    const next = withAdded(r.custom, def.name, amount, metadata);
    checkRoom(player, next);
    r.custom = next;
    save(key);
  }
  async function remove(player, name, amount, metadata) {
    const { key, r } = need(player);
    r.custom = withRemoved(r.custom, lower(name), amount, metadata);
    save(key);
  }
  async function count(player, name) {
    const { r } = need(player);
    return r.custom.filter((e) => e.name === lower(name)).reduce((t, e) => t + e.amount, 0);
  }
  // One unit is taken first, so it cannot be spent twice; it comes back if the use is cancelled or fails.
  async function use(player, item) {
    const def = getItem(item.name);
    if (!def || !def.usable) throw new Error("This item cannot be used.");
    const consume = def.consumable === true;
    if (consume) await remove(player, def.name, 1, item.metadata);
    const context = { player, item: def, metadata: item.metadata || {}, cancelled: false, consume };
    try {
      if (typeof def.use === "function") await def.use(context);
      if (!context.cancelled) emit("fh-inventory:itemUsed", player, def.name, context.metadata);
    } catch (error) { context.cancelled = true; logger.warn(`Use of '${def.name}' failed: ${messageOf(error)}`); }
    if (consume && (context.cancelled || context.consume === false)) await add(player, def.name, 1, item.metadata);
    return !context.cancelled;
  }

  // ---- layout and flags
  async function layout(player) { return need(player).r.layout; }
  function saveLayout(player, map) { const { key, r } = need(player); r.layout = map; save(key); }
  async function dressed(player) { return need(player).r.dressed; }
  function setDressed(player) { const { key, r } = need(player); r.dressed = true; save(key); }

  // ---- stashes
  // A private stash lives in its owner's file, with the bag: a custom item moves in a single write.
  // A shared (group) stash lives in one file for everyone, _shared.json ("_" is never an owner key).
  const SHARED = "_shared";
  const entries = (r, point) => (Array.isArray(r.stashes.get(point)) ? r.stashes.get(point) : []);
  const holder = (player, shared) => (shared ? { key: SHARED, r: record(SHARED) } : need(player));
  function view(e) {
    const base = e.native
      ? { source: "native", name: e.native.itemId, itemId: e.native.itemId, variation: e.native.variation || "", ...native.describe(e.native.itemId) }
      : (() => { const d = getItem(e.name) || {}; return { source: "custom", name: e.name, itemId: d.nativeIcon || null, variation: "", label: d.label || e.name, description: d.description || "", icon: d.icon || "", category: d.category || "", kind: d.kind || "item" }; })();
    return { ...base, slot: e.slot, amount: e.amount, metadata: e.metadata || {} };
  }
  async function stashView(player, point, shared) {
    need(player);
    const { r } = holder(player, shared);
    return { items: entries(r, point).map(view) };
  }
  const sameEntry = (e, stack) => (stack.kind === "custom"
    ? !e.native && e.name === stack.name && sameMeta(e.metadata, stack.metadata)
    : Boolean(e.native) && e.native.itemId === stack.itemId && (e.native.variation || "") === (stack.variation || "") && !stack.gearType);
  function placeIn(list, stack, toSlot) {
    const next = list.map((e) => ({ ...e }));
    const at = toSlot ? next.find((e) => e.slot === toSlot) : null;
    if (at && !sameEntry(at, stack)) throw new Error("That stash slot is taken.");
    const hit = at || (toSlot ? null : next.find((e) => sameEntry(e, stack)));
    if (hit) { hit.amount += stack.amount; return next; }
    const taken = new Set(next.map((e) => e.slot));
    let slot = toSlot || 1;
    while (taken.has(slot)) slot++;
    if (slot > STASH_SLOTS) throw new Error("The stash is full.");
    next.push(stack.kind === "custom"
      ? { slot, name: stack.name, amount: stack.amount, metadata: stack.metadata || {} }
      : { slot, amount: stack.amount, native: { itemId: stack.itemId, variation: stack.variation || "", identified: stack.identified === true, stats: stack.stats || null, appearanceOverride: stack.appearanceOverride || "", gearType: stack.gearType || null } });
    return next;
  }
  async function deposit(player, point, stack, toSlot, shared) {
    const { key, r } = need(player);
    const box = holder(player, shared);
    const nextStash = placeIn(entries(box.r, point), stack, toSlot);   // throws before anything is taken
    if (stack.kind === "custom") r.custom = withRemoved(r.custom, stack.name, stack.amount, stack.metadata);
    else await native.take(player, stack);
    box.r.stashes.set(point, nextStash);
    save(key);
    if (box.key !== key) save(box.key);
  }
  async function withdraw(player, point, slot, amount, shared) {
    const { key } = need(player);
    const box = holder(player, shared);
    const r = box.r;
    const entry = entries(r, point).find((e) => e.slot === slot);
    if (!entry) throw new Error("Item not found in the stash.");
    const n = amount == null ? entry.amount : amount;
    if (n > entry.amount) throw new Error("Invalid amount.");
    if (entry.native) await native.give(player, { kind: "native", ...entry.native, amount: n });
    else await add(player, entry.name, n, entry.metadata);
    r.stashes.set(point, entries(r, point).map((e) => (e.slot === slot ? { ...e, amount: e.amount - n } : e)).filter((e) => e.amount > 0));
    save(key);
    if (box.key !== key) save(box.key);
    return { name: entry.native ? entry.native.itemId : entry.name, metadata: entry.metadata || {}, amount: n, native: Boolean(entry.native) };
  }

  return {
    name: "builtin", persistsNative: true, storesNativeInStash: true,
    registerItem, getItem, listItems, fromNative,
    custom, add, remove, count, use, layout, saveLayout, dressed, setDressed, stashView, deposit, withdraw,
    record, save, flush, flushAll, release,
  };
};
