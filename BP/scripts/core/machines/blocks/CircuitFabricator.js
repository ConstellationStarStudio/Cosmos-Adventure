import { ItemStack } from "@minecraft/server";
import { charge_from_battery, charge_from_machine } from "../../matter/electricity.js";
import recipes from "../../../recipes/circuit_fabricator.js"
import { compare_lists, load_machine_data, save_machine_data } from "../../../api/utils.js";

const DiamondSlot = 0, Silicon1Slot = 1, Silicon2Slot = 2, RedstoneSlot = 3
const InputSlot = 4, BatterySlot = 5, OutputSlot = 6
const EnergyDisplay = 7, ProgressDisplay = 8, StatusDisplay = 9

const IngredientSlots = [DiamondSlot, Silicon1Slot, Silicon2Slot, RedstoneSlot]
const IngredientTypes = ["minecraft:diamond", "cosmos:raw_silicon", "cosmos:raw_silicon", "minecraft:redstone"]

const MaxProgress = 150

const data = {
	energy: { input: "right", capacity: 16000, maxInput: 45, rate: 20 },
	items: {
		top_input: [InputSlot],
		side_input: IngredientSlots,
		output: [OutputSlot]
	},
	ui_slots: [EnergyDisplay, ProgressDisplay, StatusDisplay],
	
	onTick(block){
		const container = block.getComponent('minecraft:inventory').container
		const dynamics = block.getComponent("minecraft:dynamic_properties")
		
		const materials = IngredientSlots.map(i=> container.getItem(i))
		const [input_item, output_item] = [InputSlot, OutputSlot].map(i=> container.getItem(i))
		const recipe = recipes.get(input_item?.typeId)
		const has_space = !output_item || (recipe && output_item.typeId == recipe.item && recipe.amount + output_item.amount <= 64)
		const has_ingredients = compare_lists(materials.map(i=> i?.typeId), IngredientTypes)

		const energy_tier = load_machine_data(block, "energy_tier")?.level ?? 1;
		
		let energy = dynamics.get("energy") ?? 0
		let progress = dynamics.get("progress") ?? 0

		const initial_energy = energy
		const initial_progress = progress
		
		energy = charge_from_machine(block, energy)
		energy = charge_from_battery(block, energy, BatterySlot)
		// increase the progress if has ingredients, the recipe matches, has space, and energy
		if (has_ingredients && recipe && has_space && energy > data.energy.rate && progress < MaxProgress) progress++, energy -= Math.min(energy, data.energy.rate)
		// regress the progress if no space or no energy
		if (progress && (!has_space || energy <= data.energy.rate)) progress--
		// reset the progress if no ingredients or the recipe changed
		if (progress && (!has_ingredients || !recipe)) progress = 0
		// craft the item if progress is full
		let time_required = MaxProgress / energy_tier;
		if (progress >= time_required) {
			progress = 0
			// decrement the input item
			container.setItem(InputSlot, input_item.decrementStack())
			// decrement one of each ingredient
			for (const slot of IngredientSlots) container.setItem(slot, materials[slot].decrementStack())
			// put an item in the output slot
			if (output_item?.typeId != recipe.item) container.setItem(OutputSlot, new ItemStack(recipe.item, recipe.amount))
			// or increment the output item amount 
			else output_item.amount += recipe.amount, container.setItem(OutputSlot, output_item)
			// play sound effect
			block.dimension.playSound("random.anvil_land", block.location)
		}

		if (energy != initial_energy) dynamics.set('energy', energy)
		if (progress != initial_progress) dynamics.set('progress', progress)
	},

	onWatch(block, container, dynamics) {
		const energy = dynamics.get("energy") ?? 0
		const progress = dynamics.get("progress") ?? 0
		
		const energy_tier = load_machine_data(block, "energy_tier")?.level ?? 1
		const required_time = MaxProgress / energy_tier

		const energy_hover = `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${data.energy.capacity} gJ`
		container.add_ui_display(EnergyDisplay, energy_hover, Math.round((energy / data.energy.capacity) * 55))
		container.add_ui_display(ProgressDisplay, `Progress: ${Math.round((progress / required_time) * 100)}%`, Math.round((progress / required_time) * 51))
		container.add_ui_display(StatusDisplay, `§r Status:\n${energy <= data.energy.rate ? '§4No Power' : progress ? '§2Running' : '   §6Idle'}`)
	}
}; export default data
