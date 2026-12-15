# fh-inventory

> **Status: pre-release (0.5.0).** It runs on a live server but is not finished: names, config keys and the item
> format can still change before 1.0, and not everything has been tested in every situation. Feedback is welcome.

A slot inventory for ArcaneMP in the style of ox_inventory: bag, clothing slots, give, drop and pick up,
personal stashes, food. **It needs nothing but ArcaneMP.**

## Install

1. Copy the `fh-inventory` folder into your server's `resources/`.
2. Start the server. `data/fh-inventory.json` is written with the defaults.
3. Put your own `accountId` in `admins` to use `/giveitem` and `/stashpoint` (the server log prints it when you are refused).

## Optional resources

Used only when they are present:

| Resource | What changes |
| --- | --- |
| `hmp-core` | one bag per character instead of one per account |
| `hrp-inventario` (only with `"backend": "hrp"`) | custom items, stashes and saving stay there. Not used by default: a resource with that name may only be a compatibility layer on top of this one |
| `hmp-admin` | its permissions are honoured (`admin.inventory`, `admin.environment`) |
| `hmp-interact` | stash prompts (otherwise a small F2 hint) |
| `fh-target` | "Give item" on players, "Pick up" on drops |
| `fh-lib`, `fh-hud` | notifications, hunger and thirst |

## Use

- **F2** or `/inventory` (`/inv`, `/bag`). Near a stash point the stash opens with it.
  The bag opens on the left, turned slightly towards the middle so the character stays visible; the "Gear" drawer (worn clothes, wand, broom) slides
  out at its side from the tab on its edge (the page remembers it, and opens them by itself when clothes are dragged).
  The drawer also holds the wand slot and the **broom slot**: only the broom in that slot can be flown (the client
  puts any other broom back in the game's storage and lands a rider whose broom is not in the slot). The small round
  button on the cloak slot raises and lowers the hood. The stash, or the people
  nearby and the ground, open on the right.
- Drag to move. **Shift + drag**: half a stack. **Ctrl + click** or double click: quick action (wear, take off, use, store, take). Right click: menu. The search box dims what does not match.
- **Give**: drag onto a player in *Nearby*. **Drop**: drag onto *Ground*.
- Staff: `/giveitem <item> [amount] [player]`, `/giveitem list`, `/stashpoint add <name> [radius] [label]`, `/stashpoint group <name> <group|none> [grade]`, `/stashpoint remove <name>`, `/stashes`.

A new character wears the clothes it receives (once; what you take off stays off). Turn it off with `autoDress: false`.

For example, a basic school set for every new character (the school uniform and robe; the game decides their house colours):

```json
"startingGear": ["Outfit_003_Basic", "Back_001_Basic"]
```

## Config (`data/fh-inventory.json`)

| Key | Meaning |
| --- | --- |
| `backend` | `auto` or `builtin` (default: the built-in store), `hrp` (the `hrp-inventario` service, if you run it) |
| `slots`, `maxWeight`, `stashSlots` | sizes (`maxWeight` applies to the built-in store; 0 = no limit) |
| `items` | your items: `{ name, label, description, category, weight, maxStack, usable, consumable }` |
| `food` | food and drink, with `hunger`, `thirst`, `anim` and `prop` |
| `startingGear`, `startingItems` | built-in store: what a new player receives |
| `giveDistance`, `pickupDistance` | cm |
| `maxDrops`, `maxDropsPerPlayer`, `dropLifetimeMinutes`, `dropModel`, `dropScale` | ground drops |
| `lockedKinds` | game item kinds that cannot be given, dropped or stored (default `["tool"]`) |
| `allowClothingTransfer`, `autoDress`, `hotbar`, `commands`, `admins`, `staffOnlyStashPoints`, `stashRadius` | as named |

## Creating items

An item has a `name` (2-48 characters: lowercase letters, digits, `_`) and the fields below; everything but `name` is optional.

| Field | Default | Meaning |
| --- | --- | --- |
| `label` | the name | what the player sees |
| `description` | empty | tooltip text |
| `category` | `Items` | shown in the tooltip and matched by the search box |
| `weight` | `0.1` | per unit, in kg; counts toward `maxWeight` |
| `maxStack` | `50` | units per slot |
| `usable` | `false` | the item gets a "Use" action |
| `consumable` | `false` | one unit is removed when it is used (and given back if the use is cancelled) |
| `icon` | generic item | `https://` image URL, or one of the built-in type icons: `./icons/potion.svg`, `plant`, `ingredient`, `tool`, `mount`, `item` |

**In the config** (`data/fh-inventory.json`):

```json
"items": [
  { "name": "healing_draught", "label": "Healing Draught", "description": "Bitter, but it works.",
    "category": "Potion", "weight": 0.3, "maxStack": 5, "usable": true, "consumable": true,
    "icon": "./icons/potion.svg" },
  { "name": "old_key", "label": "Old Key", "description": "Opens something, somewhere.", "weight": 0.05, "maxStack": 1 }
]
```

A usable item from the config does nothing by itself: when it is used, `fh-inventory:itemUsed (player, name, metadata)` fires on the server, and your own script reacts to it:

```js
Events.on("fh-inventory:itemUsed", (player, name) => {
  if (name === "healing_draught") player.setHealth("max");
});
```

**In code**, an item can carry its own `use` function, and can cancel the use (the unit is given back):

```js
const inv = Imports.get("fh-inventory").inventory;
inv.registerItem({ name: "healing_draught", label: "Healing Draught", usable: true, consumable: true,
  use(ctx) {                      // ctx: { player, item, metadata, cancelled, consume }
    if (inCombat(ctx.player)) { ctx.cancelled = true; return; }   // your own rule; the unit comes back
    ctx.player.setHealth("max");
  } });
```

**Food and drink** go in `food` instead, and feed the `fh-hud` hunger gauge when it is running:

```json
"food": [
  { "name": "treacle_tart", "label": "Treacle Tart", "description": "Golden and sticky.", "hunger": 30,
    "weight": 0.3, "maxStack": 10, "category": "Food", "anim": "eat",
    "prop": "/Game/Environment/Hogsmeade/Common/Meshes/Food/SM_HM_Pastry_D.SM_HM_Pastry_D" }
]
```

`hunger` and `thirst` are how much of the 0-100 gauges it fills. `anim` is `eat`, `drink` or `drink_beer`: the game's own clip, male or female after the character. `prop` is the game mesh held meanwhile (left hand for `eat` and `drink_beer`, right for `drink`); `socket`, `offset` (`x`, `y`, `z`, `pitch`, `yaw`, `roll`, `scale`), `clipMs` (4000) and `delayMs` adjust it. The clip moves the whole body, so it stops if the player walks off (the item is still used). With `fh-hud` running, food is refused while the gauges it fills are full.

**Giving items**

- Staff: `/giveitem <item> [amount] [player id or name]`; `/giveitem list [search]` lists every item, yours and the game's.
- New characters: `startingItems` and `startingGear` in the config (built-in store).
- Scripts: `await inv.addItem(player, "healing_draught", 2)`. The name can also be a game item id, such as `Edurus`.

**Stashes**: staff stand where they want one and run `/stashpoint add <name> [radius] [label]`; scripts use `inv.registerStash`.
- **Private** (the default): one place, but every character has their own contents there.
- **Group**: `/stashpoint group <name> house:slytherin` (or `job:police`, any `hmp-core` group key; add a
  number for a minimum grade) turns the point into one stash shared by that group. Only members can open it;
  anyone else just gets their bag. One member at a time: while someone has it open (inventory open, standing
  at it) the next member gets their bag and "This stash is in use by someone else."; it frees up when they close,
  walk away or leave. `/stashpoint group <name> none`
  makes it private again. Houses come from `hmp-houses` (`house:gryffindor`, `house:slytherin`...), jobs from
  `hmp-jobs` (`job:<id>`). In `data/fh-stashes.json` this is `"group"` and `"minimumGrade"` on the point.
  Group contents are kept in `data/fh-inventory/_shared.json`.

Item definitions are read when the resource starts: restart the resource (`ensure fh-inventory`) after editing the config.

## For other resources

```js
const inv = Imports.get("fh-inventory").inventory;
inv.registerItem({ name: "chocolate_frog", label: "Chocolate Frog", weight: 0.1, usable: true, consumable: true,
  use: ({ player }) => player.sendChat("It hops away!") });
await inv.addItem(player, "chocolate_frog", 3);     // also game item ids: "Edurus", "Head_034_Basic"
await inv.removeItem(player, "chocolate_frog", 1);
await inv.hasItem(player, "chocolate_frog", 2);
inv.registerHook("drop", ({ player }) => false);    // use, give, drop, pickup, deposit, withdraw: false refuses
inv.registerStash({ name: "kitchen", label: "Kitchen", x: 0, y: 0, z: 0, radius: 200 });
```

Every event, hook and export is listed in **Events, hooks and exports (reference)** below.

## Events, hooks and exports (reference)

Everything another script can listen to, call or refuse. Names are exact; payloads are as listed.
Events starting `fh-inventory:` that are not listed here are internal between the resource's server and client: do not depend on them.

### Server events you can listen to

| Event | Arguments | When |
| --- | --- | --- |
| `fh-inventory:itemUsed` | `(player, name, metadata)` | after an item of this resource was used and the use was not cancelled: items from `items`, food and drink from `food`, and anything added with `registerItem`. Not fired for the game's own items. |
| `fh-inventory:wandChanged` | `(player, metadata \| null)` | the wand in the wand slot changed; `metadata` is the wand's data, `null` when the slot was emptied |

```js
Events.on("fh-inventory:itemUsed", (player, name, metadata) => {
  if (name === "treacle_tart") player.sendChat("Sticky fingers.");   // runs for config items AND food
});
```

### Hooks: refuse an action

`inv.registerHook(event, fn)` (see "For other resources"). `fn(payload)` may be async. Return `false` to refuse, anything else
allows. If your hook throws, the error is logged and the action is **allowed**. It returns a function that removes the hook.

| Hook | Payload | Fired before |
| --- | --- | --- |
| `use` | `{ player, item }` | using any item, including the game's own |
| `give` | `{ player, target, item, amount }` | giving to another player |
| `drop` | `{ player, item, amount }` | dropping on the ground |
| `pickup` | `{ player, item, amount }` | picking up a drop |
| `deposit` | `{ player, stash, item, amount }` | putting an item into a stash (`stash` is its name) |
| `withdraw` | `{ player, stash, item, amount }` | taking an item out of a stash |

`item` has `key`, `slot`, `source` (`"custom"` or `"native"`), `name`, `itemId`, `variation`, `label`, `description`, `icon`, `category`,
`kind`, `amount`, `total`, `weight`, `usable`, `gearType`, `equipped`.

```js
// no eating or drinking while someone is fighting
inv.registerHook("use", ({ player, item }) => !(item.category === "Food" || item.category === "Drinks") || !inCombat(player));
```

### Exports

`Imports.get("fh-inventory").inventory`:

| Call | Does |
| --- | --- |
| `registerItem(def)` | adds an item (see "Creating items"); `def.use(ctx)` runs when it is used. In `ctx`, set `ctx.cancelled = true` to refuse (the unit comes back) or `ctx.consume = false` to keep the item |
| `getItem(name)` | the item definition, or nothing |
| `addItem(player, name, amount, metadata?)` | gives items (a game item id also works); rejects when there is no room |
| `removeItem(player, name, amount, metadata?)` | takes items |
| `getCount(player, name)` / `hasItem(player, name, amount = 1)` | how many the player has / whether at least `amount` |
| `open(player)` / `close(player)` | opens or closes the inventory page |
| `registerHook(event, fn)` | see above |
| `registerStash({ name, label, x, y, z, radius })` | a stash point; returns a function that removes it |
| `wornWand(player)` / `wearWand(player)` | the metadata of the wand in the slot (or `null`) / puts a wand from the bag in the slot |

`Imports.get("fh-inventory").fitting` is for clothing shops: `set(playerId, itemIds)` hides pieces lent for a fitting from the bag, `clear(playerId)` shows them again.

### Recipes: food and drink

**1. Plain food** (config only): add it to `food`, nothing else. It plays the eating animation, fills hunger and thirst through `fh-hud`
and is refused while both gauges it fills are full.

**2. Food with an extra effect**: keep it in `food` and react to the event.

```js
Events.on("fh-inventory:itemUsed", (player, name) => {
  if (name === "pumpkin_juice") Imports.get("fh-hud").addStamina(player, 30);
  if (name === "butterbeer") player.sendChat("Warm all the way down.");
});
```

**3. Food that needs a condition**: a hook (refuse any use) or `use(ctx)` (refuse one item).

```js
inv.registerItem({ name: "sherbet_lemon", label: "Sherbet Lemon", weight: 0.05, maxStack: 20, usable: true, consumable: true,
  use(ctx) {
    if (isInClass(ctx.player)) { ctx.cancelled = true; ctx.player.sendChat("Not during the lesson!"); return; }
    Imports.get("fh-hud").addHunger(ctx.player, 5);
  } });
```

**4. Giving food from a script** (a shop, a job, a feast): `await inv.addItem(player, "treacle_tart", 3)`.

**5. Reacting to hunger**: listen to the `fh-hud` events (`fh-hud:hungerChanged`, `fh-hud:starving`, `fh-hud:thirstChanged`, `fh-hud:dehydrated`), see the `fh-hud` documentation.

**6. A food of your own that does not use the `food` list**: register it with `registerItem` and `usable: true`, `consumable: true`, and in `use` call `Imports.get("fh-hud").addHunger(player, n)` / `addThirst`. The animation and prop are only played for items in `food`.

## Security

The client only names a bag slot. The server checks ownership, amounts, distance, virtual world and stash position,
runs one action at a time per player, limits message size and rate, and puts back what a failed transfer took.
If a transfer cannot be undone, the items are left on the ground rather than lost.

## Data

Built-in store: `data/fh-inventory/<owner>.json` (an unreadable file is renamed `.corrupt-…`, never overwritten).
Ground drops: `data/fh-drops.json`. Stash points: `data/fh-stashes.json`. Back up `data/`.

## Limits

- A server crash can lose or repeat the last second of changes of the built-in store.
- With `hrp-inventario`, game items cannot go into stashes.
- No durability, crafting or vehicle trunks.

## Licence

The code is MIT (see `LICENSE`). The pictures in `dist/icons` are not covered by it: see Credits and assets below.

## Credits and assets

- **Item icons** (`dist/icons/items`) come from the community icon catalogue by **denizwp**: https://cdn.tools.deniz.cyou/#/ (source: https://github.com/denizwp/hogwarts-icons). Thank you for making it public.
  - `wy_*` files are free for non-commercial fan projects with credit.
  - `UI_T_*` files, including the clothing pictures in `dist/icons/gear`, are Hogwarts Legacy textures. They belong to their owners and are not licensed by this project or by the catalogue.
- **Fonts**: Cinzel and Spectral, SIL Open Font License 1.1 (`dist/fonts`).

This is an unofficial fan project, not affiliated with Warner Bros. Games, Avalanche Software or the ArcaneMP team. If you are a rights holder and want something removed, open an issue.
