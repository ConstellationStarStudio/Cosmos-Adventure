import { Block } from "@minecraft/server";
import { compare_position, location_of_side } from "../../api/utils";
import { get_data } from "../machines/Machine";
import { get_multi_block_data } from "../mullti_blocks/MultiBlock";
import MachinesIndex from "../machines/MachinesIndex.js";

export class MachinesInNetwork {
	constructor(machine) {
		this.machine = machine;
	}
	getInputMachines() {
		const inputs = this.machine.getComponent("minecraft:dynamic_properties").get("input_connected_machines")
		if (inputs) return JSON.parse(inputs)
	}
	getOutputMachines() {
		const outputs = this.machine.getComponent("minecraft:dynamic_properties").get("output_connected_machines")
		if (outputs) return JSON.parse(outputs)
	}
} 

export function charge_from_machine(block, energy) {
	const parameters = block.getComponent('cosmos:machine').customComponentParameters.params
	if(energy == parameters.energy.capacity) return energy;
	let machines_in_network = new MachinesInNetwork(block);
	let connectedMachines = machines_in_network.getInputMachines();
	if (connectedMachines && connectedMachines.length > 0) {
		let inputs = connectedMachines.filter((input) => input[1] != "input" && !compare_position(block.location, input[0]));
		let connectedMachinesOutput; let outputs;
		//so it needed to avoid double slot energy storage connections
	    if(parameters.energy.output){
			connectedMachinesOutput = machines_in_network.getOutputMachines();
			if(connectedMachinesOutput){ outputs = connectedMachinesOutput.filter((output) => output[1] !== "output" && !compare_position(block.location, output[0]));}
		}
		for (let input_vector of inputs) {
			let input_machine = block.dimension.getBlock(input_vector[0]);
			if(!input_machine || input_machine.isAir) continue;
			//just a fun thing for bugfix
			const input_energy_input = input_machine.getComponent('cosmos:machine')?.customComponentParameters.params.energy?.input
			if (outputs?.length > 0 && parameters.energy.output && input_energy_input && outputs.every(element => compare_position(input_vector[0], element[0]))) continue
			const dynamics = input_machine.getComponent("dynamic_properties")
			let power = dynamics.get("power");
			let input_energy = dynamics.get("energy")
			
			power = (inputs.length > 0) ? Math.floor(power/inputs.length) : power;
			const space = parameters.energy.capacity - energy
			if (power > 0){ 
				energy += Math.min(parameters.energy.max_input, power, space);
				if(input_energy){ 
					input_energy -= Math.min(parameters.energy.max_input, power, space);
					dynamics.set("energy", input_energy)
				}
			}
		}
	} else {
		const input_location = location_of_side(block, parameters.energy.input)
		const input_machine = block.dimension.getBlock(input_location)
		if (!input_machine || input_machine.isAir) return energy
		const input_component = input_machine.getComponent('cosmos:machine')
		if (!input_component) return energy
		const input_parameters = input_component.customComponentParameters.params
		const input_data = MachinesIndex[input_parameters.type]
		const input_output_side = input_parameters.energy?.output ?? input_data.energy?.output // TODO: remove input_data
		if (!input_output_side) return energy
		const input_dynamics = input_machine.getComponent("dynamic_properties")
		const power = input_dynamics.get("power")
		let input_energy = input_dynamics.get("energy")
		
		const space = parameters.energy.capacity - energy
		const energy_output = location_of_side(input_machine, input_output_side)
		if (compare_position(block.location, energy_output) && power > 0) {
			energy += Math.min(parameters.energy.max_input, power, space)
			if(input_energy) {
				input_energy -= Math.min(parameters.energy.max_input, power, space);
				input_dynamics.set("energy", input_energy);
			}
		}
	} return energy
}
export function charge_from_battery(machine, energy, slot) {
	const energy_data = machine instanceof Block ? machine.getComponent('cosmos:machine').customComponentParameters.params.energy : get_multi_block_data(machine).energy
	const container = machine.getComponent('minecraft:inventory').container
	const battery = container.getItem(slot);
	if (battery && energy < energy_data.capacity){
		let durability = battery.getComponent('minecraft:durability');

		let battery_capacity = (durability)? durability.maxDurability - durability.damage: 0;
		if (battery_capacity > 0 && battery.typeId == "cosmos:battery") {
			let charge = battery_capacity;
			const space = energy_data.capacity - energy;
			energy += Math.min(energy_data.max_input, 200, charge, space)
			charge -= Math.min(energy_data.max_input, 200, charge, space)
			container.setItem(slot, update_battery(battery, charge))
		}
		else if (battery.typeId == "cosmos:atomic_battery") {
			const space = energy_data.capacity - energy
			energy += Math.min(energy_data.max_input, 7, space)
		}
		else if (battery.typeId == "cosmos:creative_battery") {
			const space = energy_data.capacity - energy
			energy += Math.min(energy_data.max_input, 200, space)
		}
	} return energy
}

export function charge_battery(machine, energy, slot) {
	const container = machine.getComponent('minecraft:inventory').container
	const battery = container.getItem(slot);
	let durability = battery?.getComponent('minecraft:durability');
	let battery_capacity = (durability)? durability.maxDurability - durability.damage: 0;

	if (battery && battery.typeId == "cosmos:battery" && energy > 0 && battery_capacity < 15000) {
		let charge = battery_capacity;
		const space = 15000 - charge
		charge += Math.min(200, energy, space)
		energy -= Math.min(200, energy, space)
		container.setItem(slot, update_battery(battery, charge))
	} return energy
}

export function update_battery(battery, charge) {
	if (battery.typeId != "cosmos:battery") return battery
	battery.setLore([`§r§${Math.floor(charge) >= 10000 ? '2' :
			Math.floor(charge) < 5000 ? '4' : '6'
		}${Math.floor(charge)} gJ/15,000 gJ`])
	battery.getComponent('minecraft:durability').damage = 15000 - Math.floor(charge)
	return battery
}
