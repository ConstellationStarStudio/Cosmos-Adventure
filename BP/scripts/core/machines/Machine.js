import { world, system, ItemStack } from "@minecraft/server";
import machines_objects from "./AllMachineBlocks";
import { detach_wires, attach_to_wires } from "../blocks/aluminum_wire";
import { attach_pipes, detach_pipes } from "../blocks/fluid_pipe";
import { setSolarPanelBlocks } from "./blocks/SolarPanel"; 
import { hash_block } from "../../api/utils.js";

const watched_machines = new Map
const machines_breaking = new Set
const machine_properties = {}

// Cache the machine properties
system.run(() => { for (const [machine_type, machine_object] of Object.entries(machines_objects)) {
	machine_properties[machine_type] = Object.keys(machine_object.properties ?? [])
}})

// TODO: Move most machine data to the custom component parameters (do not move data slot numbers)
// TODO: Use object parameters rather than ordered parameters: onTick({ block, container, dynamics, parameters, (the variables), (the machine object properties) })

export const multi_block_machines = {
	"cosmos:basic_solar_panel": setSolarPanelBlocks,
	"cosmos:advanced_solar_panel": setSolarPanelBlocks
}

export function get_data(block) {
	return machines_objects[block.getComponent('cosmos:machine').customComponentParameters.params.type]
}

const machines_cache = new Map
function cache_machine(block) {
	const machine_hash = hash_block(block)
	if (machines_cache.has(machine_hash)) return machines_cache.get(machine_hash) // get the from cache if it exists
	const container = block.getComponent('inventory').container
	const dynamics = block.getComponent("dynamic_properties")
	const parameters = block.getComponent('cosmos:machine').customComponentParameters.params // declared in the blocks/.json file
	const object = machines_objects[parameters.type] // declared in the properties of AllMachineBlocks
	const instance = { block, container, dynamics, object, parameters, properties: {} } // passed to onTick and onWatch
	const initial_values = new Array(machine_properties[parameters.type].length) // for comparing dynamic properties before updating them
	const machine_cache = { instance, machine_hash, initial_values } // passed the Machines.onTick
	machines_cache.set(machine_hash, machine_cache); return machine_cache
}

function hopper_interactions(block, item_slots) {
	;(()=>{ // drain items out of the output slots
		let hopper; try { hopper = block.below()} catch {} // makes sure it doesn't try pick a block below the world bottom 
		if (hopper?.typeId != "minecraft:hopper") return // it's a hopper
		if (hopper.permutation.getState("toggle_bit")) return // hopper isn't locked
		if (!item_slots?.output) return // the machine has items and outputs

		// get the outputs of the machine
		const machine_container = block.getComponent("inventory").container
		const hopper_container = hopper.getComponent("inventory").container
		const outputs = item_slots.output.map(i => ({slot: i, item: machine_container.getItem(i)}))

		// find the first output slot that isn't empty
		const first_output = outputs.find(output => output.item)
		if (!first_output) return
		
		// create the new item stacks for the machine and the hopper 
		const item_to_move = new ItemStack(first_output.item.typeId, 1)
		const moved_item = first_output.item.decrementStack()

		// update the items of the machine and the hopper
		const managed_to_move = !hopper_container.addItem(item_to_move) // container.addItem adds an item to the hopper if it has space for it or returns the item it tried to move
		if (managed_to_move) machine_container.setItem(first_output.slot, moved_item)	
	})()
	;(()=>{ // send items to the top of the machine
		let hopper; try { hopper = block.above()} catch {} // makes sure it doesn't try to get a block above the build limit
		if (hopper?.typeId != "minecraft:hopper") return // it's a hopper
		if (hopper.permutation.getState("toggle_bit")) return // not a locked hopper
		if (hopper.permutation.getState("facing_direction") != 0) return // hopper is pointing down down
		if (!item_slots.top_input) return // the machine has inputs

		// get the first item in the hopper
		const hopper_container = hopper.getComponent("inventory").container
		const hopper_slot = hopper_container.firstItem()
		if (hopper_slot == undefined) return
		const item_to_move = hopper_container.getItem(hopper_slot)
		if (!item_to_move) return
		
		// get the inputs of the machine
		const machine_container = block.getComponent("inventory").container
		const inputs = item_slots.top_input.map(i => ({slot: i, item: machine_container.getItem(i)}))

		// check if the machine inputs have space
		let receiving_slot
		if (inputs.some(input => { // check if at least one slot passes and set it as the recievng slot
			if (!input.item) {receiving_slot = input.slot; return true} // pass if the slot is empty
			if (!input.item.isStackableWith(item_to_move)) return false // return if the items don't stack
			if (input.item.amount + 1 <= input.item.maxAmount) {receiving_slot = input.slot; return true} // pass if the item doesn't exceed the stack sise
		})) {
			// update the item of the hopper and mahcine
			hopper_container.setItem(hopper_slot, item_to_move.decrementStack())
			machine_container.setItem(receiving_slot, machine_container.getItem(receiving_slot)?.incrementStack() ?? new ItemStack(item_to_move.typeId))
		}
	})()
	const send_to_side = (direction) => { // send items to the side of the machine
		let hopper; try { hopper = block[direction]()} catch {} // makes sure it doesn't try to get a block from an unloaded chunk
		if (hopper?.typeId != "minecraft:hopper") return // it's a hopper
		if (hopper.permutation.getState("toggle_bit")) return // not a locked hopper
		if (hopper.permutation.getState("facing_direction") != {north: 3, east: 4, south: 2, west: 5}[direction]) return // hopper is pointing down down
		if (!item_slots.side_input) return // the machine has side inputs
		
		// get the first item in the hopper
		const hopper_container = hopper.getComponent("inventory").container
		const hopper_slot = hopper_container.firstItem()
		if (hopper_slot == undefined) return
		const item_to_move = hopper_container.getItem(hopper_slot)
		if (!item_to_move) return
		
		// get the side inputs of the machine
		const machine_container = block.getComponent("inventory").container
		const inputs = item_slots.side_input.map(i => ({slot: i, item: machine_container.getItem(i)}))

		// check if the machine inputs have space
		let receiving_slot
		if (inputs.some(input => { // check if at least one slot passes and set it as the recievng slot
			if (!input.item) {receiving_slot = input.slot; return true} // pass if the slot is empty
			if (!input.item.isStackableWith(item_to_move)) return false // return if the items don't stack
			if (input.item.amount + 1 <= input.item.maxAmount) {receiving_slot = input.slot; return true} // pass if the item doesn't exceed the stack sise
		})) {
			// update the item of the hopper and mahcine
			hopper_container.setItem(hopper_slot, item_to_move.decrementStack())
			machine_container.setItem(receiving_slot, machine_container.getItem(receiving_slot)?.incrementStack() ?? new ItemStack(item_to_move.typeId))
		}
	}
	;["north", "east", "south", "west"].forEach(direction => send_to_side(direction))
}

function prepare_ui(block) {
	const machine_type = block.getComponent('cosmos:machine').customComponentParameters.params.type
	const machine_object = machines_objects[machine_type]	
	const container = block.getComponent('inventory').container
	// Run the common UI setup
	if (machine_object.ui_slots) for (const slot of machine_object.ui_slots) {
		container.setItem(slot, new ItemStack('cosmos:ui'))
	}
	// Run the machine specific UI setup
	if (!machine_object.prepareUI) return
	const dynamics = block.getComponent("dynamic_properties")
	machine_object.prepareUI(block, container, dynamics)
}

export const machine_component = {
	beforeOnPlayerPlace(event, { params: parameters }) {
		const { block, permutationToPlace: permutation } = event
		const machine_object = machines_objects[parameters.type]
		if (machine_object.multi_block && !multi_block_machines[permutation.type.id](block)) { event.cancel = true; return }

		// add placement restrictions or change the permutation to place
		machine_object.beforePlace?.(event)
		if (!event.cancel) system.run(() => {
			// Get the block components
			const dynamics = block.getComponent('dynamic_properties')
			// Initialize the machine properties
			const properties = machine_object.properties
			if (properties) for (const property in properties) {
				dynamics.set(property, properties[property])
			}
			// Run the initialization function
			machine_object.onPlace?.(block)
			// Run the UI setup functions
			prepare_ui(block)
			// Connect to Wires and Pipes
			attach_to_wires(block), attach_pipes(block)
		});
	},
	onTick({ block }){
		// Skip if the block is no longer a machine (was broken at the start of the tick)
		if (block.isAir) return
		// Load the machine instance from cache or store it if it doesn't exist
		const { instance, machine_hash, initial_values } = cache_machine(block)
		const { object, dynamics, parameters, properties } = instance

		// Get the names of the properties of this object and their length
		const property_names = machine_properties[parameters.type]
		const properties_length = property_names.length

		// Populate the properties object from the dynamic properties
		for (let i = 0; i < properties_length; i++) {
			const property = property_names[i]
			properties[property] = initial_values[i] = dynamics.get(property)
		}

		// Tick the machine
		object.onTick(instance)

		// Update the dynamic properties that changed
		for (let i = 0; i < properties_length; i++) {
			const property = property_names[i], value = properties[property]
			if (value != initial_values[i]) dynamics.set(property, value)
		}

		// Tick the UI when there are players watching
		if (watched_machines.has(machine_hash)) object.onWatch(instance)

		// Run Hopper interactions every 8 ticks
		if (system.currentTick % 8 == 0) hopper_interactions(block, object.items)
	},
	onBreak({ block, dimension, brokenBlockPermutation: perm }, { params: parameters }) {
		detach_wires(block);
		detach_pipes(block, perm, undefined, "machine");

		const machine_name = parameters.type;
		if(machines_objects[machine_name].multi_block) multi_block_machines[perm.type.id](block, true);

		if(machines_objects[machine_name].has_entity){
			let entity = dimension.getEntities({type: perm.type.id, location: { x: Math.floor(block.location.x) + 0.5, y: Math.floor(block.location.y) + 0.5,
				z: Math.floor(block.location.z) + 0.5,
			}, maxDistance: 0.5,})[0];
			if(entity){
				if(machines_objects[machine_name].drops_entity_items) entity.kill()
				entity.remove();
			}
		}

		// Close the UI when the block is broken
		const machine_hash = hash_block(block)
		if (watched_machines.has(machine_hash)) {
			const runtime = watched_machines.get(machine_hash)
			if (runtime.run) system.clearRun(runtime.run)
			watched_machines.delete(machine_hash)
		}

		machines_breaking.delete(machine_hash)
		machines_cache.delete(hash_block(block))
	}
}

world.afterEvents.blockContainerOpened.subscribe(({block, openSource}) => {
	const machine_type = block.getComponent('cosmos:machine').customComponentParameters.params.type
	const machine_object = machines_objects[machine_type]
	const player = openSource.entity
	if (!player || !machine_object.onWatch) return
	const machine_hash = hash_block(block)
	if (watched_machines.has(machine_hash)) watched_machines.get(machine_hash).add(player.id)
	else watched_machines.set(machine_hash, new Set([player.id]))
}, { blockFilter: { includeTags: [ "machine" ] } })

world.afterEvents.blockContainerClosed.subscribe(({block, closeSource}) => {	
	const machine_hash = hash_block(block)
	if (!watched_machines.has(machine_hash)) return
	const players_watching = watched_machines.get(machine_hash)
	players_watching.delete(closeSource.entity?.id)
	if (players_watching.size == 0) watched_machines.delete(machine_hash)
}, { blockFilter: { includeTags: ["machine"] } })

world.afterEvents.playerStartBreakingBlock.subscribe(({block, blockPermutation: permutation}) => {
	// Skip if the block is broken instantly
	if (block.typeId != permutation.type.id) return
	const machine_hash = hash_block(block)
	// Skip if the machine has viewers or another player has already started breaking it
	if (watched_machines.has(machine_hash) || machines_breaking.has(machine_hash)) return
	// Mark this machine as being broken
	machines_breaking.add(machine_hash)
	// Get the machine data
	const container = block.getComponent('inventory')?.container
	const machine_type = block.getComponent('cosmos:machine').customComponentParameters.params.type
	const machine_object = machines_objects[machine_type]
	// Clear the UI items
	if (container) for (const slot of machine_object.ui_slots) container.setItem(slot)
}, { blockFilter: { includeTags: ["machine"] }})

world.afterEvents.playerCancelBreakingBlock.subscribe(({block}) => {
	// Unmark this machine
	machines_breaking.delete(hash_block(block))
	// Return the UI Items
	prepare_ui(block)
}, { blockFilter: { includeTags: ["machine"]}})
