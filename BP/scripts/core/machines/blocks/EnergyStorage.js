import { charge_from_machine, charge_from_battery, charge_battery } from "../../matter/electricity.js";
import { add_ui_display } from "../MachineUI.js";

const InputBattery = 0, OutputBattery = 1
const EnergyText = 2, EnergyDisplay = 3

const properties = { energy: 0, power: 0 }
const ui_slots = [EnergyText, EnergyDisplay]

export default  {
	energy_storage_module: {
		onTick, beforePlace, onWatch,
		properties, ui_slots,
		energy: {
			input: "left",
			output: "right", 
			capacity: 500000,
			maxPower: 300,
			maxInput: 750
		},
	},
	energy_storage_cluster: {
		onTick, beforePlace, onWatch,
		properties, ui_slots,
		energy: {
			input: "left",
			output: "right", 
			capacity: 2500000,
			maxPower: 1800,
			maxInput: 4500
		},
	}
}

function onTick({block, object, properties}) {
	let { energy, power } = properties
	
	energy = charge_from_machine(block, energy)
	
	energy = charge_battery(block, energy, InputBattery)
	
	energy = charge_from_battery(block, energy, OutputBattery)
	
	power = Math.min(energy, object.energy.maxPower)

	properties.energy = energy
	properties.power = power
	
	// change the block look
	const fill_level = Math.round((energy / object.energy.capacity) * 16 )
	block.setPermutation(block.permutation
		.withState("cosmos:fill_level", fill_level == 16 ? 0 : fill_level)
		.withState("cosmos:full", fill_level == 16)
	)
}

function beforePlace(event) {
	event.permutationToPlace = event.permutationToPlace.withState("cosmos:full", false)
}

function onWatch({container, object, properties}) {
	const energy = properties.energy

	add_ui_display(container, EnergyText, `§r ${energy} gJ\nof ${object.energy.capacity} gJ`)
	add_ui_display(container, EnergyDisplay, '', Math.ceil((energy/ object.energy.capacity) * 75 ))
}
