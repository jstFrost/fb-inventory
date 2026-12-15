"use strict";
// Optional bridge: when hrp-inventario is running (with hmp-core), custom items, containers and the
// saving of game items stay with it, so shops, banks and other resources keep seeing the same bag.

const { lower, messageOf } = require("./util.js");

const LAYOUT_KEY = "fh-inventory:layout";
const LEGACY_LAYOUT_KEY = "hrp-baule:layout";
const DRESSED_KEY = "fh-inventory:dressed";

module.exports = function createHrp(ctx) {
  const { soft, owner: ownerOfPlayer, logger, emit } = ctx;
  const STASH_SLOTS = ctx.stashSlots;
  const api = () => {
    const hrp = soft("hrp-inventario");
    if (!hrp || !hrp.inventory) throw new Error("The inventory service is not available.");
    return hrp;
  };
  const meta = () => {
    const core = soft("hmp-core");
    if (!core || !core.metadata) throw new Error("hmp-core is not available.");
    return core.metadata;
  };
  const need = (player) => {
    const o = ownerOfPlayer(player);
    if (!o || o.charId == null) throw new Error("No active character.");
    return o;
  };

  function registerItem(def) {
    const { use: handler, ...rest } = def;
    api().items.register({
      weight: 0.1, maxStack: 50, category: "Items", kind: "item",
      icon: "fw://resources/fh-inventory/dist/icons/item.svg", ...rest, resource: "fh-inventory",
      async use(context) {
        if (handler) await handler(context);
        if (!context.cancelled) emit("fh-inventory:itemUsed", context.player, def.name, context.metadata || {});
      },
    });
    return true;
  }
  const getItem = (name) => { try { return api().items.get(name) || null; } catch (_) { return null; } };
  const listItems = () => { try { return api().items.list(); } catch (_) { return []; } };
  const fromNative = (itemId) => { try { return api().items.fromNative(itemId) || null; } catch (_) { return null; } };

  async function custom(player) {
    const data = await api().inventory.get(player);
    return {
      rows: (data.items || []).filter((r) => r.source === "custom").map((r) => ({
        source: "custom", ref: r.slot, name: r.name, itemId: null, metadata: r.metadata || {}, amount: Number(r.amount) || 0,
        label: r.label, description: r.description || "", icon: r.icon, category: r.category, kind: r.kind, weight: Number(r.weight) || 0, usable: r.usable === true,
      })),
      maxWeight: Number(data.container && data.container.maxWeight) || 0,
    };
  }
  // hrp-inventario reports how much it really added or took: anything short is undone.
  async function add(player, name, amount, metadata) {
    const added = Number(await api().inventory.add(player, name, amount, { metadata: metadata || {} }));
    if (added !== amount) {
      if (added > 0) await api().inventory.remove(player, name, added, { metadata: metadata || {} }).catch((e) => logger.error(`Undo of a partial add failed: ${messageOf(e)}`));
      throw new Error("Not enough room in the inventory.");
    }
  }
  async function remove(player, name, amount, metadata) {
    const options = metadata === undefined ? {} : { metadata: metadata || {} };
    const removed = Number(await api().inventory.remove(player, name, amount, options));
    if (removed !== amount) {
      if (removed > 0) await api().inventory.add(player, name, removed, options).catch((e) => logger.error(`Undo of a partial remove failed: ${messageOf(e)}`));
      throw new Error("Could not take the item from the inventory.");
    }
  }
  const count = (player, name) => api().inventory.count(player, name);
  const use = (player, item) => api().inventory.use(player, item.ref);   // hrp-inventario consumes the item itself

  async function layout(player) {
    const o = need(player);
    let saved = await meta().getCharacter(o.charId, LAYOUT_KEY);
    if (!saved || typeof saved !== "object" || !Object.keys(saved).length) saved = await meta().getCharacter(o.charId, LEGACY_LAYOUT_KEY);
    return saved && typeof saved === "object" ? saved : {};
  }
  function saveLayout(player, map) {
    const o = need(player);
    Promise.resolve(meta().setCharacter(o.charId, LAYOUT_KEY, map)).catch((e) => logger.warn(`Layout not saved: ${messageOf(e)}`));
  }
  const dressed = async (player) => Boolean(await meta().getCharacter(need(player).charId, DRESSED_KEY));
  const setDressed = (player) => { Promise.resolve(meta().setCharacter(need(player).charId, DRESSED_KEY, true)).catch((e) => logger.warn(`Flag not saved: ${messageOf(e)}`)); };

  // Same container keys as the earlier versions, so what players already stored is still there.
  // A shared (group) stash is one container for everyone: hrp-baule:shared:<point>.
  async function container(player, point, shared) {
    const o = need(player);
    const key = shared ? `hrp-baule:shared:${lower(point)}` : `hrp-baule:${Number(o.charId)}:${lower(point)}`;
    await api().containers.create({ key, label: `Stash ${point}`, slots: STASH_SLOTS, maxWeight: 0, metadata: shared ? { kind: "hrp-baule", shared: true, point } : { kind: "hrp-baule", characterId: o.charId, point } });
    const stash = await api().containers.get(key);
    if (!stash) throw new Error("The stash is not available.");
    return stash;
  }
  async function stashView(player, point, shared) {
    const stash = await container(player, point, shared);
    return {
      items: stash.items.map((e) => {
        const def = getItem(e.name) || {};
        return { source: "custom", name: e.name, itemId: def.nativeId || null, variation: e.variation || "", label: def.label || e.name, description: def.description || "",
          icon: def.icon || "", category: def.category || "", kind: def.kind || "item", slot: e.slot, amount: e.amount, metadata: e.metadata || {} };
      }),
    };
  }
  async function deposit(player, point, stack, toSlot, shared) {
    if (stack.kind !== "custom") throw new Error("Native game items cannot be stored here.");
    const stash = await container(player, point, shared);
    // The page shows one amount for an item that may sit in several of hrp-inventario's slots: move slot by slot.
    const same = (await custom(player)).rows.filter((r) => r.name === stack.name && JSON.stringify(r.metadata) === JSON.stringify(stack.metadata || {}));
    if (same.reduce((t, r) => t + r.amount, 0) < stack.amount) throw new Error("You do not have enough of that.");
    let left = stack.amount;
    for (const r of same) {
      if (!left) break;
      const amount = Math.min(left, r.amount);
      await api().transfers.move({ from: player, to: stash.key, fromSlot: r.ref, amount, ...(toSlot ? { toSlot } : {}) });
      left -= amount;
    }
  }
  async function withdraw(player, point, slot, amount, shared) {
    const stash = await container(player, point, shared);
    const entry = stash.items.find((e) => e.slot === slot);
    if (!entry) throw new Error("Item not found in the stash.");
    const n = amount == null ? entry.amount : amount;
    if (n > entry.amount) throw new Error("Invalid amount.");
    try { await api().transfers.move({ from: stash.key, to: player, fromSlot: slot, amount: n }); }
    catch (error) { throw new Error(`It does not fit in the bag: ${messageOf(error)}`); }
    return { name: entry.name, metadata: entry.metadata || {}, amount: n, native: false };
  }

  return {
    name: "hrp", persistsNative: false, storesNativeInStash: false,
    registerItem, getItem, listItems, fromNative,
    custom, add, remove, count, use, layout, saveLayout, dressed, setDressed, stashView, deposit, withdraw,
    flushAll() {}, release() {},
  };
};
