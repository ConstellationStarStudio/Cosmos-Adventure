import { charge_from_machine, charge_from_battery, charge_battery } from "../../matter/electricity.js";
import { load_machine_data, save_machine_data } from "../../../api/utils.js";
import { get_data } from "../Machine.js";

const InputBattery = 0, OutputBattery = 1
const EnergyText = 2, EnergyDisplay = 3

const data = {
	energy_storage_module: {
		onTick, beforePlace, onWatch,
		energy: {
			input: "left",
			output: "right", 
			capacity: 500000,
			maxPower: 300,
			maxInput: 750
		},
		ui_slots: [EnergyText, EnergyDisplay],
	},
	energy_storage_cluster: {
		onTick, beforePlace, onWatch,
		energy: {
			input: "left",
			output: "right", 
			capacity: 2500000,
			maxPower: 1800,
			maxInput: 4500
		},
		ui_slots: [EnergyText, EnergyDisplay],
	}
}; export default data

function onTick(block) {
	// retrieve data
	const store_data = get_data(block)
	const variables = load_machine_data(block);

	let energy = variables.energy ?? 0
	let power = variables.power ?? 0
	
	energy = charge_from_machine(block, energy)
	
	energy = charge_battery(block, energy, InputBattery)
	
	energy = charge_from_battery(block, energy, OutputBattery)
	
	power = Math.min(energy, store_data.energy.maxPower)

	save_machine_data(block, {energy, power})
	
	// change the block look
	try { if (block?.typeId != "minecraft:air") {
		const fill_level = Math.round((energy/ store_data.energy.capacity) * 16 )
		if (fill_level == 16) block.setPermutation(block.permutation
			.withState("cosmos:fill_level", 0)
			.withState("cosmos:full", true)
		)
		else block.setPermutation(block.permutation
			.withState("cosmos:fill_level", fill_level)
			.withState("cosmos:full", false)
		)
	}} catch { null }
}

function beforePlace(event) {
	event.permutationToPlace = permutation.withState("cosmos:full", false)
}

function onWatch(block, container, dynamics) {
	const store_data = get_data(block)

	const energy = dynamics.get("energy") ?? 0

	container.add_ui_display(EnergyText, `§r ${energy} gJ\nof ${store_data.energy.capacity} gJ`)
	container.add_ui_display(EnergyDisplay, '', Math.ceil((energy/ store_data.energy.capacity) * 75 ))
}
