import { ItemStack } from "@minecraft/server";
import recipes from "../../../recipes/circuit_fabricator.js"
import { charge_from_battery, charge_from_machine } from "../../matter/electricity.js";
import { compare_lists, load_machine_data } from "../../../api/utils.js";
import { add_ui_display } from "../MachineUI.js";

const DiamondSlot = 0, Silicon1Slot = 1, Silicon2Slot = 2, RedstoneSlot = 3
const InputSlot = 4, BatterySlot = 5, OutputSlot = 6
const EnergyDisplay = 7, ProgressDisplay = 8, StatusDisplay = 9

const IngredientSlots = [DiamondSlot, Silicon1Slot, Silicon2Slot, RedstoneSlot]
const IngredientTypes = ["minecraft:diamond", "cosmos:raw_silicon", "cosmos:raw_silicon", "minecraft:redstone"]

const MaxProgress = 150

export default {
	properties: { energy: 0, progress: 0 },
	energy: { input: "right", capacity: 16000, maxInput: 45, rate: 20 },
	items: {
		top_input: [InputSlot],
		side_input: IngredientSlots,
		output: [OutputSlot]
	},
	ui_slots: [EnergyDisplay, ProgressDisplay, StatusDisplay],
	
	onTick({block, container, properties, object}) {		
		let { energy, progress } = properties

		const materials = IngredientSlots.map(i=> container.getItem(i))
		const [input_item, output_item] = [InputSlot, OutputSlot].map(i=> container.getItem(i))
		const recipe = recipes.get(input_item?.typeId)
		const has_space = !output_item || (recipe && output_item.typeId == recipe.item && recipe.amount + output_item.amount <= 64)
		const has_ingredients = compare_lists(materials.map(i=> i?.typeId), IngredientTypes)

		const energy_tier = load_machine_data(block, "energy_tier")?.level ?? 1;
		
		energy = charge_from_machine(block, energy)
		energy = charge_from_battery(block, energy, BatterySlot)
		
		// increase the progress if has ingredients, the recipe matches, has space, and energy
		if (has_ingredients && recipe && has_space && energy > object.energy.rate && progress < MaxProgress) progress++, energy -= Math.min(energy, object.energy.rate)
		// regress the progress if no space or no energy
		if (progress && (!has_space || energy <= object.energy.rate)) progress--
		// reset the progress if no ingredients or the recipe changed
		if (progress && (!has_ingredients || !recipe)) progress = 0
		// craft the item if progress is full
		let required_time = MaxProgress / energy_tier;
		if (progress >= required_time) {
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

		properties.energy = energy;
		properties.progress = progress;
		properties.required_time = required_time
	},

	onWatch({container, properties, object}) {
		const { energy, progress, required_time } = properties

		const energy_hover = `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${object.energy.capacity} gJ`
		add_ui_display(container, EnergyDisplay, energy_hover, Math.round((energy / object.energy.capacity) * 55))
		add_ui_display(container, ProgressDisplay, `Progress: ${Math.round((progress / required_time) * 100)}%`, Math.round((progress / required_time) * 51))
		add_ui_display(container, StatusDisplay, `§r Status:\n${energy <= object.energy.rate ? '§4No Power' : progress ? '§2Running' : '   §6Idle'}`)
	}
}