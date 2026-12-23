import { system, ItemStack } from "@minecraft/server";
import { recipes } from "../../../recipes/deconstructor.js"
import { charge_from_battery, charge_from_machine } from "../../matter/electricity.js";
import { add_ui_display } from "../MachineUI.js";

const BatterySlot = 9, InputSlot = 10
const EnergyDisplay = 11, ProgressDisplay = 12, StatusDisplay = 13

export default {
	properties: { energy: 0, progress: 0 },
	energy: { input: "right", capacity: 16000, maxInput: 187, rate: 75 },
	ui_slots: [EnergyDisplay, ProgressDisplay, StatusDisplay],

	onTick({block, container, properties, parameters}){
		let { energy, progress } = properties;

		energy = charge_from_machine(block, energy)
		energy = charge_from_battery(block, energy, BatterySlot);
		if(!(system.currentTick % 80)) energy -= Math.min(5, energy)

		if (energy > parameters.energy.rate) {
			let recipe_item = container.getItem(InputSlot);
			if (recipe_item){
				progress++;
				energy -= Math.min(parameters.energy.rate, energy);
			}
			else progress = 0

			if((progress * 5) % 250 == 5) block.dimension.playSound("random.anvil_land", block.location)
			if (progress > 250) {
				progress = 0;
				deconstruct(recipe_item, container);
				container.setItem(InputSlot, recipe_item.decrementStack());
			}
		} else if (progress > 0) progress = 0;

		properties.energy = energy;
		properties.progress = progress;
	},

	onWatch({container, parameters, properties: {energy, progress}}) {
		const energy_hover = `Energy Storage\n§aEnergy: ${Math.round(energy)} gJ\n§cMax Energy: ${parameters.energy.capacity} gJ`
		add_ui_display(container, EnergyDisplay, energy_hover, Math.round((energy / parameters.energy.capacity) * 55))
		add_ui_display(container, ProgressDisplay, '', Math.ceil((progress / 250) * 52))
		add_ui_display(container, StatusDisplay, `§r   Status:\n${progress ? '§2Running' : '    §6Idle' }`)
	}
}

function deconstruct(item, container) {
	let pre_recipe = recipes[item.typeId];
	if(!pre_recipe) return;
	pre_recipe = Object.entries(pre_recipe);

	let recipe = [];
	pre_recipe.forEach(element => {
		let rand = Math.random();
		rand = rand > 0.5 ? rand: rand + 0.5;

		const amount = Math.round(element[1] * rand);
		if(amount > 0) recipe.push([element[0], amount]);
	});

	if(!recipe.length) return;

	let current_item = {type: recipe[0][0], amount: recipe[0][1]};
	let offset = 0;
	for(let i = 0; i < 9; i++){
		if(offset + 1 > recipe.length || !recipe[offset]) break;
		
		let slot = container.getItem(i);

		if(!slot){
			container.setItem(i, new ItemStack(current_item.type, current_item.amount));
			offset++;
			current_item = recipe[offset] ? {type: recipe[offset][0], amount: recipe[offset][1]}: undefined;
			continue;
		}else if(slot.typeId == current_item.type){
			let space = 64 - slot.amount;
			if(!space) continue;
			else if(space >= current_item.amount){
				container.setItem(i, new ItemStack(current_item.type, current_item.amount + slot.amount));
				offset++;
				current_item = recipe[offset] ? {type: recipe[offset][0], amount: recipe[offset][1]}: undefined;
			    continue;
			}else{
				container.setItem(i, new ItemStack(current_item.type, slot.amount + space));
				current_item.amount = current_item.amount - space;
			}
		}
	}
}
