import { system, ItemStack } from "@minecraft/server";
import { compare_lists, load_machine_data, save_machine_data} from "../../../api/utils";
import recipes from "../../../recipes/electric_furnace"
import { charge_from_battery, charge_from_machine } from "../../matter/electricity.js";
import { get_data } from "../Machine.js";

const InputSlot = 0, BatterySlot = 1, FirstOutputSlot = 5, SecondOutputSlot = 6
const EnergyDisplay = 2, ProgressDisplay = 3, StatusDisplay = 4

const data = {
	electric_furnace: {
		properties: { energy: 0, progress: 0 },
		onTick, onWatch,
		energy: { input: "right", capacity: 16000, maxInput: 112, rate: 45 },
		items: {
			top_input: [0],
			side_input: [0],
			output: [5]
		},
		tier: 1,
		ui_slots: [ EnergyDisplay, ProgressDisplay, StatusDisplay ],
	},
	electric_arc_furnace: {
		properties: { energy: 0, progress: 0 },
		onTick, onWatch,
		energy: { input: "right", capacity: 25000, maxInput: 150, rate: 60 },
		items: {
			top_input: [0],
			side_input: [0],
			output: [5, 6]
		},
		tier: 2,
		ui_slots: [ EnergyDisplay, ProgressDisplay, StatusDisplay ],
	}
}; export default data

const double_output_items = new Set(["minecraft:raw_iron", "minecraft:raw_gold", "minecraft:raw_copper",
	"cosmos:raw_tin", "cosmos:raw_aluminum", "cosmos:raw_meteoric_iron",
	"minecraft:copper_ore", "minecraft:coal_ore", "minecraft:deepslate_coal_ore", "minecraft:deepslate_copper_ore",
	"minecraft:deepslate_diamond_ore", "minecraft:deepslate_emerald_ore", "minecraft:deepslate_gold_ore",
	"minecraft:deepslate_iron_ore", "minecraft:deepslate_lapis_ore", "minecraft:deepslate_redstone_ore", "minecraft:diamond_ore",
	"minecraft:emerald_ore", "minecraft:gold_ore", "minecraft:iron_ore", "minecraft:lapis_ore", "minecraft:nether_gold_ore", "minecraft:quartz_ore",
	"minecraft:redstone_ore", "cosmos:asteroids_iron_ore", "cosmos:moon_sapphire_ore", "cosmos:mars_iron_ore", "cosmos:aluminum_ore",
	"cosmos:silicon_ore", "cosmos:tin_ore", "cosmos:iron_shard"
])

function onTick({block, container, properties}) {
	let { energy, progress } = properties;
	const furnace_data = get_data(block)

	energy = charge_from_machine(block, energy)
	energy = charge_from_battery(block, energy, BatterySlot);

	let required_time = (furnace_data.tier == 2)? 100: 130;
	if(furnace_data.tier == 2){
		const energy_tier = load_machine_data(block, "energy_tier")?.level ?? 1
		required_time = Math.floor(required_time / 2 / energy_tier)
	}

	if(!(system.currentTick % 80)) energy -= Math.min(1, energy)

	if(energy > furnace_data.energy.rate){
		let input = container.getItem(InputSlot);
		let outputs = [container.getItem(FirstOutputSlot)];
		if(furnace_data.tier == 2 && double_output_items.has(input?.typeId)) outputs.push(container.getItem(SecondOutputSlot));
		let outputId = recipes[input?.typeId];

		let condition = false;
		for(let item of outputs){
			if(!item || (item?.typeId == outputId && item?.amount < 64)) condition = true;
			else{ condition = false; break; }
		}
		
		if(input && outputId && condition){
			if (progress < required_time){
				progress += 1;
				energy = Math.max(0, energy - furnace_data.energy.rate);
			}else{
				progress = 0;
				container.setItem(InputSlot, input.decrementStack());
			    for(let [index, output] of outputs.entries()){
					output = (output)? output.incrementStack():
				    new ItemStack(outputId);
					container.setItem(5 + index, output);
				}
			}
		} else{
			progress = Math.max(progress - 1, 0);
		}
	} else{
		if(progress > 0) progress = Math.max(progress - 1, 0);
	}

    properties.energy = energy;
	properties.progress = progress;
}

function onWatch({block, container, dynamics}) {
	const furnace_data = get_data(block)

	const energy = dynamics.get("energy") ?? 0
	const progress = dynamics.get("progress") ?? 0

	let required_time = (furnace_data.tier == 2)? 100: 130;
	if(furnace_data.tier == 2){
		const energy_tier = load_machine_data(block, "energy_tier")?.level ?? 1
		required_time = Math.floor(required_time / 2 / energy_tier)
	}
	
	const energy_hover = `Energy Storage\n§aEnergy: ${Math.round(energy)} gJ\n§cMax Energy: ${furnace_data.energy.capacity} gJ`
	container.add_ui_display(EnergyDisplay, energy_hover, Math.round((energy / furnace_data.energy.capacity) * 55))
	container.add_ui_display(ProgressDisplay, '', Math.ceil((progress / required_time) * 24))
	container.add_ui_display(StatusDisplay, '§rStatus: ' + (energy <= furnace_data.energy.rate ? '\n§4No Power' : progress ? '\n§2Running' : '\n§6Idle'))
}
