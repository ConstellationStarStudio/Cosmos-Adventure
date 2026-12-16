import { Block, Entity, ItemStack, world } from "@minecraft/server"
import { hash_block, parse_block } from "../../api/utils.js"

export const machine_buttons = new Map()

export function setup_ui_button(machine, slot, text) {
    const container = machine.getComponent('minecraft:inventory').container
    const button = new ItemStack('cosmos:ui_button')
    if (machine instanceof Block) button.setDynamicProperty('machine_block', hash_block(machine))
    if (machine instanceof Entity) button.setDynamicProperty('machine_entity', machine.id)
    button.setDynamicProperty('slot', slot)
    button.nameTag = text
    container.setItem(slot, button)
}

export function click_ui_button(item) {
    const button_slot = item.getDynamicProperty('slot')
    // the machine is a block
    const block_hash = item.getDynamicProperty('machine_block')
    if (block_hash != undefined) {
        const block = parse_block(world, block_hash)
        if (!block?.isValid || block.isAir) return
        const action = machine_buttons.get(block.typeId)[button_slot]
        action(block, item); return
    }
    // the machine is an entity
    const entity_id = item.getDynamicProperty('machine_entity')
    if (entity_id != undefined) {
        const entity = world.getEntity(entity_id)
        if (!entity?.isValid) return
        const action = machine_buttons.get(entity.typeId)[button_slot]
        action(entity, item); return
    }
}

// TODO: Replace Every container.add_ui_display with this function
export function add_ui_display(container, slot, text, damage) {
    const button = new ItemStack('cosmos:ui')
    if (damage) {
        const durability = button.getComponent('durability')
        durability.damage = durability.maxDurability - damage
    }
    button.nameTag = text ?? ''
    container.setItem(slot, button)
}