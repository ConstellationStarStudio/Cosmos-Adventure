import { charge_from_machine, charge_from_battery, charge_battery } from "../../matter/electricity.js";
import { load_machine_data, save_machine_data } from "../../../api/utils.js";
import { get_data } from "../Machine.js";

const data = {
	energy_storage_module: {
		onTick, onWatch,
		energy: {
			input: "left",
			output: "right", 
			capacity: 500000,
			maxPower: 300,
			maxInput: 750
		},
		ui_slots: [], // TODO: Find them
	},
	energy_storage_cluster: {
		onTick, onWatch,
		energy: {
			input: "left",
			output: "right", 
			capacity: 2500000,
			maxPower: 1800,
			maxInput: 4500
		},
		ui_slots: [], // TODO: Find them
	}
}; export default data

function onTick(block, ui_opened) {
	// retrieve data
	const container = block.getComponent('minecraft:inventory').container;
	const store_data = get_data(block)
	const variables = load_machine_data(block);
	let energy = variables.energy || 0;
	let power = variables.power || 0;

	energy = energy ? + energy : 0
	
	energy = charge_from_machine(block, energy)
	
	energy = charge_battery(block, energy, 0)
	
	energy = charge_from_battery(block, energy, 1)
	
	power = Math.min(energy, store_data.energy.maxPower);
	// store and display data

	save_machine_data(block, {energy, power});
	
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

function onWatch(block, container, dynamics) {
	const store_data = get_data(block)

	const energy = dynamics.get("energy") ?? 0

	container.add_ui_display(2, `§r ${energy} gJ\nof ${store_data.energy.capacity} gJ`)
	container.add_ui_display(3, '', Math.ceil((energy/ store_data.energy.capacity) * 75 ))
}
