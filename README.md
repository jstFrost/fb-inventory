# fb-inventory

A slot inventory for ArcaneMP in the style of ox_inventory: bag, clothing slots, give, drop and pick up,
personal stashes, food. **It needs nothing but ArcaneMP.**

## Install

1. Copy the `fb-inventory` folder into your server's `resources/`.
2. Start the server. `data/fb-inventory.json` is written with the defaults.
3. Put your own `accountId` in `admins` to use `/giveitem` and `/stashpoint` (the server log prints it when you are refused).

## Optional resources

Used only when they are present:

| Resource | What changes |
| --- | --- |
| `hmp-core` | one bag per character instead of one per account |
| `hmp-admin` | its permissions are honoured (`admin.inventory`, `admin.environment`) |
| `hmp-interact` | stash prompts (otherwise a small F2 hint) |
| `fb-target` | "Give item" on players, "Pick up" on drops |
| `fb-lib`, `fb-hud`, `hmp-emotes` | notifications, hunger, eating emotes |

## Use

- **F2** or `/inventory` (`/inv`, `/bag`). Near a stash point the stash opens with it.
- Drag to move. **Shift + drag**: half a stack. **Ctrl + click** or double click: quick action (wear, take off, use, store, take). Right click: menu. The search box dims what does not match.
- **Give**: drag onto a player in *Nearby*. **Drop**: drag onto *Ground*.
- Staff: `/giveitem <item> [amount] [player]`, `/giveitem list`, `/stashpoint add <name> [radius] [label]`, `/stashpoint remove <name>`, `/stashes`.

A new character wears the clothes it receives (once; what you take off stays off). Turn it off with `autoDress: false`.

## Config (`data/fb-inventory.json`)

| Key | Meaning |
| --- | --- |
| `slots`, `maxWeight`, `stashSlots` | sizes (`maxWeight` applies to the built-in store; 0 = no limit) |
| `items` | your items: `{ name, label, description, category, weight, maxStack, usable, consumable }` |
| `food` | food and drink, with `hunger`, `emote` or `anim` |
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

**In the config** (`data/fb-inventory.json`):

```json
"items": [
  { "name": "healing_draught", "label": "Healing Draught", "description": "Bitter, but it works.",
    "category": "Potion", "weight": 0.3, "maxStack": 5, "usable": true, "consumable": true,
    "icon": "./icons/potion.svg" },
  { "name": "old_key", "label": "Old Key", "description": "Opens something, somewhere.", "weight": 0.05, "maxStack": 1 }
]
```

A usable item from the config does nothing by itself: when it is used, `fb-inventory:itemUsed (player, name, metadata)` fires on the server, and your own script reacts to it:

```js
Events.on("fb-inventory:itemUsed", (player, name) => {
  if (name === "healing_draught") player.setHealth("max");
});
```

**In code**, an item can carry its own `use` function, and can cancel the use (the unit is given back):

```js
const inv = Imports.get("fb-inventory").inventory;
inv.registerItem({ name: "healing_draught", label: "Healing Draught", usable: true, consumable: true,
  use(ctx) {                      // ctx: { player, item, metadata, cancelled, consume }
    if (inCombat(ctx.player)) { ctx.cancelled = true; return; }   // your own rule; the unit comes back
    ctx.player.setHealth("max");
  } });
```

**Food and drink** go in `food` instead, and feed the `fb-hud` hunger gauge when it is running:

```json
"food": [
  { "name": "treacle_tart", "label": "Treacle Tart", "description": "Golden and sticky.", "hunger": 30,
    "weight": 0.3, "maxStack": 10, "category": "Food", "anim": "eat_large", "emote": "eatfoodlarge" }
]
```

`hunger` is how much of the 0-100 gauge it fills. `anim` is a built-in eating animation (`eat_small`, `eat_large`, `eat_candy`, `eat_food`, `drink_beer`, `drink_tea`, `drink_water`, `drink_potion`); `emote` plays an `hmp-emotes` emote instead when that resource is running. With `fb-hud` running, food is refused while the player is not hungry.

**Giving items**

- Staff: `/giveitem <item> [amount] [player id or name]`; `/giveitem list [search]` lists every item, yours and the game's.
- New characters: `startingItems` and `startingGear` in the config (built-in store).
- Scripts: `await inv.addItem(player, "healing_draught", 2)`. The name can also be a game item id, such as `Edurus`.

**Stashes**: staff stand where they want one and run `/stashpoint add <name> [radius] [label]`; scripts use `inv.registerStash`. Each player has their own contents in every stash.

Item definitions are read when the resource starts: restart the resource (`ensure fb-inventory`) after editing the config.

## For other resources

```js
const inv = Imports.get("fb-inventory").inventory;
inv.registerItem({ name: "chocolate_frog", label: "Chocolate Frog", weight: 0.1, usable: true, consumable: true,
  use: ({ player }) => player.sendChat("It hops away!") });
await inv.addItem(player, "chocolate_frog", 3);     // also game item ids: "Edurus", "Head_034_Basic"
await inv.removeItem(player, "chocolate_frog", 1);
await inv.hasItem(player, "chocolate_frog", 2);
inv.registerHook("drop", ({ player }) => false);    // use, give, drop, pickup, deposit, withdraw: false refuses
inv.registerStash({ name: "kitchen", label: "Kitchen", x: 0, y: 0, z: 0, radius: 200 });
```

Event `fb-inventory:itemUsed (player, name, metadata)` fires after a custom item is used.

## Security

The client only names a bag slot. The server checks ownership, amounts, distance, virtual world and stash position,
runs one action at a time per player, limits message size and rate, and puts back what a failed transfer took.
If a transfer cannot be undone, the items are left on the ground rather than lost.

## Data

Built-in store: `data/fb-inventory/<owner>.json` (an unreadable file is renamed `.corrupt-…`, never overwritten).
Ground drops: `data/fb-drops.json`. Stash points: `data/fb-stashes.json`. Back up `data/`.

## Limits

- A server crash can lose or repeat the last second of changes of the built-in store.
- No durability, crafting or vehicle trunks.

## Licence

The code is MIT (see `LICENSE`). The pictures in `dist/icons` are not covered by it: see Credits and assets below.

## Credits and assets

- **Item icons** (`dist/icons/items`) come from the community icon catalogue by **denizwp**: https://cdn.tools.deniz.cyou/#/ (source: https://github.com/denizwp/hogwarts-icons). Thank you for making it public.
  - `wy_*` files are free for non-commercial fan projects with credit.
  - `UI_T_*` files, including the clothing pictures in `dist/icons/gear`, are Hogwarts Legacy textures. They belong to their owners and are not licensed by this project or by the catalogue.
- **Fonts**: Cinzel and Spectral, SIL Open Font License 1.1 (`dist/fonts`).

This is an unofficial fan project, not affiliated with Warner Bros. Games, Avalanche Software or the ArcaneMP team. If you are a rights holder and want something removed, open an issue.
