import { ItemStack, system, world } from "@minecraft/server"
import recipes from "../../recipes/nasa_workbench"
import { add_ui_display } from "../machines/MachineUI"
const schematics = {
    'cosmos:schematic_rocket_t2': 'cosmos:rocket_tier_2_item',
    'cosmos:schematic_rocket_t3': 'cosmos:rocket_tier_3_item',
    'cosmos:schematic_buggy': 'cosmos:moon_buggy_item',
    'cosmos:schematic_cargo_rocket': 'cosmos:cargo_rocket_item',
    'cosmos:schematic_astro_miner': 'cosmos:astro_miner_item',
}
const schematic_items = Object.keys(schematics)

const recipe_buttons = {
    'cosmos:rocket_tier_1_item': 'Tier 1 Rocket', 
    'cosmos:rocket_tier_2_item': 'Tier 2 Rocket', 
    'cosmos:rocket_tier_3_item': 'Tier 3 Rocket', 
    'cosmos:moon_buggy_item': 'Moon Buggy',
    'cosmos:cargo_rocket_item': 'Cargo Rocket',
    'cosmos:astro_miner_item': 'Astro Miner',
}
const side_button_names = Object.values(recipe_buttons)

let NextSlot = 0
const InputSlots = Array.from(Array(18).keys(), () => NextSlot++) // 0..17
const StorageSlots = Array.from(Array(3).keys(), () => NextSlot++) // 18, 19, 20
const SchematicInputSlot = NextSlot++ // 21
const CraftButtonSlot = NextSlot++ // 22
const SideButtonSlots = Array.from(side_button_names, () => NextSlot++) // 23..28
const AddSchematicButtonSlot = NextSlot++ // 29
const UnlockButtonSlot = NextSlot++ // 30
const SchematicSlots = Array.from(schematic_items, () => NextSlot++) // 31..35
const RecipeSlot = NextSlot++ // 36

function get_arm_blocks(block) {
    const arms = [block.offset({x: 0, y: 1, z: 0})]
    for (let y = 1; y <= 2; y++) {
        arms.push(block.offset({x: -1, y, z: 0}))
        arms.push(block.offset({x: 1, y, z: 0}))
        arms.push(block.offset({x: 0, y, z: -1}))
        arms.push(block.offset({x: 0, y, z: 1}))
    }; return arms
}

function hash_workbench(block) {
    return `${block.dimension.id} ${block.x} ${block.y} ${block.z}`
}

function parse_workbench(hash) {
    const [dimension_id, x, y, z] = hash.split(' ')
    return world.getDimension(dimension_id).getBlock({x: +x, y: +y, z: +z})
}

function change_page(recipe, block, player) {
    const dynamics = block.getComponent("dynamic_properties")
    // skip if already on the same page
    if (dynamics.get('recipe') == recipe) return
    // change the page to the current recipe
    dynamics.set('recipe', recipe)
    // fetch common variables before entering the loop
    const container = block.getComponent('inventory').container
    const location = player ? player.location : block.above().bottomCenter()
    const dimension = block.dimension
    // clear or block every slot
    for (const slot of [...InputSlots, ...StorageSlots, SchematicInputSlot]) {
        // drop every non-ui item in input and storage slots
        const item = container.getItem(slot)
        if (item && item.typeId != 'cosmos:ui') dimension.spawnItem(item, location)
        // clear or block every input slot
        const should_clear = recipe ? StorageSlots.includes(slot) || slot < recipes[recipe].length : slot == SchematicInputSlot
        container.setItem(slot, should_clear ? undefined : new ItemStack('cosmos:ui'))
    }
}


export function nasa_workbench_on_click(player, ui_button, slot, hash) {
    const action = ui_button.getDynamicProperty('action')
    const player_inventory = player.getComponent('inventory')
    player_inventory.container.setItem(slot)
    const block = parse_workbench(hash)
    const container = block.getComponent('inventory').container
    switch (action) {
        case 'craft': { // inputs are consumed in onTick
            // read the crafted item info
            const rocket_type = ui_button.getDynamicProperty('item_id')
            const storage_space = ui_button.getDynamicProperty('storage_size')
            // skip if there is nothing to craft
            if (!rocket_type) break
            // create the item
            const crafted_item = new ItemStack(rocket_type)
            // if it has storage set it to the item lore and properties
            if (storage_space) {
                crafted_item.setLore([`§r§7Storage Space: ${storage_space}`])
                crafted_item.setDynamicProperty("inventory_size", storage_space)
            }
            // give the item to the player
            player_inventory.container.setItem(slot, crafted_item)
        } break
        case 'change_page': {
            const index = ui_button.getDynamicProperty('index')
            const [recipe, title] = Object.entries(recipe_buttons)[index]
            // select the right recipe
            change_page(recipe, block, player)
            // create a ui item for Title and Background
            const display = new ItemStack('cosmos:ui')
            // set the title
            display.nameTag = title
            // set the background
            const damage = index + 1
            const durability = display.getComponent('durability')
            durability.damage = durability.maxDurability - damage
            // add the ui item to the container
            container.setItem(RecipeSlot, display)
        } break
        case 'add_schematics': {
            // clear every slot and unlock the schematics input
            change_page(undefined, block, player)
            // create a ui item for Title and Background
            const display = new ItemStack('cosmos:ui')
            // set the title
            display.nameTag = 'Add New Schematics'
            // set the background
            const damage = SideButtonSlots.length + 1 // 7
            const durability = display.getComponent('durability')
            durability.damage = durability.maxDurability - damage
            // add the ui item to the container
            container.setItem(RecipeSlot, display)
        } break
        case 'unlock': {
            // get the item in the schematic slot
            const schematic = container.getItem(SchematicInputSlot)
            // skip if there is no item, or the item is not a schematic
            if (!schematic || !schematic_items.includes(schematic.typeId)) break
            // get the slot that this schematic should be stored at
            const schematic_slot = SchematicSlots[schematic_items.indexOf(schematic.typeId)]
            // skip if there is a schematic in that slot already
            if (container.getItem(schematic_slot)?.typeId == schematic.typeId) break
            // move the schematic to its slot
            container.moveItem(SchematicInputSlot, schematic_slot, container);
        } break
    }
}

export const nasa_workbench_component = {
    beforeOnPlayerPlace(event) {
        const { dimension, block } = event
        const arms = get_arm_blocks(block)
        // check if there is enough space to place the block
        if (arms.every(arm => arm.typeId == "minecraft:air")) system.run(() => {
            const dynamics = block.getComponent("dynamic_properties")
            const container = block.getComponent('minecraft:inventory').container
            // place invisible collision blocks
            arms.forEach(block => block.setType("cosmos:invisible_collision"))
            // spawn the visual entity
            const entity = dimension.spawnEntity("cosmos:nasa_workbench", block.above().bottomCenter())
            // save it to the block
            dynamics.set("visual_entity", entity.id)
            // set the recipe and clear the slots
            change_page('cosmos:rocket_tier_1_item', block)
            // set the ui to the first slot
            add_ui_display(container, RecipeSlot, side_button_names[0], 1)
            // block the remaining slots
            for (let slot = CraftButtonSlot; slot < container.size; slot++) {
                if (container.getItem(slot)) continue
                container.setItem(slot, new ItemStack('cosmos:ui'))
            }
        }); else event.cancel = true
    },
    onTick({block}) {
        // obtain the block data
        if (block.typeId != 'cosmos:nasa_workbench') return
        const inventory = block.getComponent('minecraft:inventory').container
        const dynamics = block.getComponent("dynamic_properties")
        const selected_recipe = dynamics.get('recipe')
        const recipe = recipes[selected_recipe]
        

        // read the recipe inputs
        const inputs = InputSlots.map(slot => inventory.getItem(slot)?.typeId)
        // check the recipe
        const recipe_matches = recipe?.every((item, index) => item == inputs[index])
        // determine the storage item
        const storage_type = selected_recipe == 'cosmos:astro_miner_item' ? undefined : selected_recipe == 'cosmos:moon_buggy_item' ? 'cosmos:buggy_storage' : 'minecraft:chest'
        // calculate the storage size
        const storage_size = storage_type ? StorageSlots.reduce((size, slot) => size + (inventory.getItem(slot)?.typeId == storage_type ? 18 : 0), 0) : 0
        // read the unlocked schematics
        const unlocked_schematics = [true, ...schematic_items.map((schema, i) => inventory.getItem(SchematicSlots[i])?.typeId == schema)]
        
        // detect craft button press
        const craft_button = inventory.getItem(CraftButtonSlot); if (!craft_button) { // Output is given in onClick
            // reset the button
            inventory.setItem(CraftButtonSlot, new ItemStack('cosmos:ui_button'))
            // consume the crafting materials
            if (recipe_matches) for (const i in recipe) {
                const slot = InputSlots[i]
                inventory.setItem(slot, inventory.getItem(slot)?.decrementStack())
            }
            // consume the added storage
            if (recipe_matches && storage_type) for (const slot of StorageSlots) {
                const item = inventory.getItem(slot)
                if (item?.typeId == storage_type) inventory.setItem(slot, item.decrementStack())
            }
        }

        // change the craft button depending on the recipe
        const cargo_rocket_has_storage = selected_recipe != 'cosmos:cargo_rocket_item' || storage_size
        if (recipe_matches && cargo_rocket_has_storage) { // if the recipe matches
            const button_name = `§craft_button:size${storage_size}${selected_recipe}`
            if (!craft_button || craft_button.nameTag != button_name) { // if missing or the name changed
                const button_item = new ItemStack('cosmos:ui_button')
                button_item.nameTag = button_name
                button_item.setDynamicProperty('nasa_workbench_button', hash_workbench(block))
                button_item.setDynamicProperty('action', 'craft')
                button_item.setDynamicProperty('item_id', selected_recipe)
                button_item.setDynamicProperty('storage_size', storage_size)
                inventory.setItem(CraftButtonSlot, button_item)
            }
        } else {
            // disable the craft button otherwise
            if (!craft_button || (craft_button.typeId == 'cosmos:ui_button' && craft_button.nameTag)) {
                inventory.setItem(CraftButtonSlot, new ItemStack('cosmos:ui_button'))
            }
        }

        // Side Buttons
        for (let i = 0; i < SideButtonSlots.length; i++) {
            const slot = SideButtonSlots[i]
            const page_button = inventory.getItem(slot)
            const button_name = unlocked_schematics[i] ? `§side_button:${side_button_names[i]}` : ''
            if (!page_button || page_button.nameTag != button_name) { // if missing or the name changed
                const button_item = new ItemStack('cosmos:ui_button')
                button_item.nameTag = button_name
                button_item.setDynamicProperty('nasa_workbench_button', hash_workbench(block))
                button_item.setDynamicProperty('action', 'change_page')
                button_item.setDynamicProperty('index', i)
                inventory.setItem(slot, button_item)
            }
        }

        // Add New Schematics
        const schematic_button = inventory.getItem(AddSchematicButtonSlot)
        const schematic_button_name = unlocked_schematics.includes(false) ? `§side_button:Add Schemas` : ''
        if (!schematic_button || schematic_button.nameTag != schematic_button_name) {
            const button_item = new ItemStack('cosmos:ui_button')
            button_item.nameTag = schematic_button_name
            button_item.setDynamicProperty('nasa_workbench_button', hash_workbench(block))
            button_item.setDynamicProperty('action', 'add_schematics')
            inventory.setItem(AddSchematicButtonSlot, button_item)
        }

        // Unlock Button
        const unlock_button = inventory.getItem(UnlockButtonSlot)
        if (!unlock_button || unlock_button.typeId == 'cosmos:ui') {
            const button_item = new ItemStack('cosmos:ui_button')
            button_item.nameTag = 'Unlock'
            button_item.setDynamicProperty('nasa_workbench_button', hash_workbench(block))
            button_item.setDynamicProperty('action', 'unlock')
            inventory.setItem(UnlockButtonSlot, button_item)
        }
    }
}

world.beforeEvents.playerBreakBlock.subscribe(({block}) => {
    if (block.typeId != 'cosmos:nasa_workbench') return
    const arms = get_arm_blocks(block)
    const entity_id = block.getComponent("dynamic_properties").get("visual_entity")
    const entity = world.getEntity(entity_id)
    system.run(() => {
        // remove the arms
        arms.forEach(block => { if (block.typeId == 'cosmos:invisible_collision') block.setType('air') })
        // remove the entity
        entity?.remove()
        // remove the ui items and buttons
        // block is just air at this point, and i can't delete the items in restricted mode
    })
})

// for deleting the entity with commands
system.afterEvents.scriptEventReceive.subscribe(({id, sourceEntity:workbench, message}) => {
    if (id == "cosmos:nasa_workbench") return
    if (message == "despawn" ) workbench.remove()
})
