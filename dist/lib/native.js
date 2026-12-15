"use strict";
// Game items (clothing, potions, brooms...) live in ArcaneMP's own server-side inventory,
// player.inventory. Both stores go through here.

const GEAR_TYPES = ["Head", "Face", "Neck", "Back", "Hand", "Outfit"];
const gearTypeOf = (itemId) => {
  const head = String(itemId || "").split("_")[0].toLowerCase();
  return GEAR_TYPES.find((t) => t.toLowerCase() === head) || null;
};
const isCoin = (row) => /^knuts$/i.test(row.itemId || "");
const pretty = (id) => String(id || "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");

module.exports = function createNative(ctx) {
  const { catalog, setTimeout, clearTimeout, before } = ctx;
  const rows = (player) => {
    try { return (player.inventory && player.inventory.list()) || []; } catch (_) { return []; }
  };
  const definition = (itemId) => { try { return catalog() && catalog().get(itemId); } catch (_) { return null; } };
  const groups = (player) => rows(player).filter((r) => !isCoin(r) && !r.equipped).length;
  function describe(itemId, fromStore) {
    const def = definition(itemId) || {};
    const type = gearTypeOf(itemId);
    return {
      label: (fromStore && fromStore.label) || pretty(itemId), description: (fromStore && fromStore.description) || "",
      icon: (fromStore && fromStore.icon) || "", category: (fromStore && fromStore.category) || def.itemType || "",
      kind: def.kind || (fromStore && fromStore.kind) || (type ? "gear" : "item"),
    };
  }
  function call(player, method, args) {
    return new Promise((resolve, reject) => {
      if (!player.inventory || typeof player.inventory[method] !== "function") return reject(new Error("The game inventory is not ready."));
      const timer = setTimeout(() => reject(new Error("The game inventory did not answer.")), 8000);
      const done = (error, result) => {
        clearTimeout(timer);
        if (error) reject(Object.assign(new Error(error.message || error.code || "Refused."), { code: error.code }));
        else resolve(result);
      };
      try { before(player); player.inventory[method](...args, done); } catch (error) { clearTimeout(timer); reject(error); }
    });
  }
  const take = (player, stack) => call(player, "remove", [stack.itemId, stack.amount, stack.variation ? { variation: stack.variation } : {}]);
  // A piece of clothing keeps its identity and its roll when it changes hands.
  function give(player, stack) {
    const options = {};
    if (stack.variation) options.variation = stack.variation;
    if (stack.gearType) {
      options.identified = stack.identified === true;
      if (stack.stats) options.stats = stack.stats;
    }
    return call(player, "give", [stack.itemId, stack.amount, options]);
  }
  return { rows, definition, groups, describe, call, take, give };
};
Object.assign(module.exports, { GEAR_TYPES, gearTypeOf, isCoin, pretty });
