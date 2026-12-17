import { system } from "@minecraft/server";
import { charge_from_battery, charge_from_machine } from "../../matter/electricity.js";
import { output_fluid, load_to_item, load_from_item } from "../../matter/fluids.js";
import { add_ui_display, machine_buttons, setup_ui_button } from "../MachineUI.js";
import { load_machine_data } from "../../../api/utils.js";

const InputSlot = 0, BatterySlot = 1, OutputSlot = 2
const EnergyDisplay = 3, OilDisplay = 4, FuelDisplay = 5
const StatusDisplay = 6, ButtonSlot = 7
const ProcessButtonText = (state) => state ? 'Refine' : 'Stop Refining'

const InitialState = true

function make_smoke({dimension, x, y, z}) {
	const flame = (X, Y, Z) => {dimension.spawnParticle('minecraft:basic_flame_particle', {x: x + X, y: y + Y, z: z + Z})}
	const smoke = (X, Y, Z) => {dimension.spawnParticle('minecraft:basic_smoke_particle', {x: x + X, y: y + Y, z: z + Z})}
	flame(0.5, 0.95, 0.5); smoke(0.5, 0.9, 0.5)
	flame(0.6, 0.95, 0.4); smoke(0.7, 0.9, 0.3)
	flame(0.6, 0.95, 0.6); smoke(0.7, 0.9, 0.7)
	flame(0.4, 0.95, 0.4); smoke(0.3, 0.9, 0.3)
	flame(0.4, 0.95, 0.6); smoke(0.3, 0.9, 0.7)
	smoke(0.5, 1, 0.7); smoke(0.7, 1, 0.5)
	smoke(0.5, 1, 0.3); smoke(0.3, 1, 0.5)
}

export default {
	properties: { active: InitialState, energy: 0, oil: 0, fuel: 0 },
	energy: { input: "above", capacity: 16000, maxInput: 150, rate: 60 },
	oil: { input: "right", capacity: 24000 },
	fuel: { output: "left", capacity: 24000 },
	ui_slots: [EnergyDisplay, OilDisplay, FuelDisplay, StatusDisplay, ButtonSlot],
	
	onTick({block, container, properties, object}) {
		const active = properties.active
		let { energy, oil, fuel } = properties

		const energy_tier = load_machine_data(block, "energy_tier")?.level ?? 1

		// charge the machine
		energy = charge_from_machine(block, energy)
		energy = charge_from_battery(block, energy, BatterySlot)
		if (system.currentTick % 30 == 0) energy -= Math.min(10, energy) // passive energy loss

		// load oil from canister or bucket
		oil = load_from_item(oil, "oil", object.oil.capacity, container, InputSlot)

		/*
		//reject invalid input
		const player_location = dimension.getPlayers({
			location: block.location,
			closest: 1,
			maxDistance: 6
		})[0]?.location
		if (input && input.typeId != "cosmos:oil_bucket" && player_location) {
			dimension.spawnItem(input, player_location)
			container.setItem(InputSlot)
		}
		*/

		// move fluids
		fuel = load_to_item(fuel, "fuel", container, OutputSlot)
		fuel = output_fluid({type: "fuel", slot: "fuel", liquid_type: "l"}, block, fuel);

		// refine oil
		if (!active && system.currentTick % 2 == 0 && oil > 0 && energy > (object.energy.rate * 2) && fuel < object.fuel.capacity) {
			let melted_amount = Math.min(object.fuel.capacity - fuel, Math.min(oil, energy_tier));
            fuel += melted_amount; oil -= melted_amount; energy -= (object.energy.rate * 2);
			if (system.currentTick % 20 == 0) make_smoke(block)
		}

		// Update the machine properties
		properties.energy = energy
		properties.oil = oil
		properties.fuel = fuel
	},

	prepareUI({block, dynamics}) {
		setup_ui_button(block, ButtonSlot, ProcessButtonText(dynamics.get('active')))
	},
	onWatch({container, properties, object}) {
		const { active, energy, oil, fuel } = properties

		// Write the status text
		const status = !energy ? "§4No Power"
		: oil == 0 ? "§cNo Oil"
		: energy < (object.energy.rate * 2) ? "§6Not Enough Power"
		: fuel == object.fuel.capacity ? "§cFull"
		: active ? "§6Ready"
		: "§2Refining"

		// UI display
		add_ui_display(container, EnergyDisplay, `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${object.energy.capacity} gJ`, Math.round((energy / object.energy.capacity) * 55))
		add_ui_display(container, OilDisplay, `Oil Storage\n§eOil: ${oil} / ${object.oil.capacity} mB`, Math.ceil((Math.ceil(oil / 1000) / (object.oil.capacity / 1000)) * 38))
		add_ui_display(container, FuelDisplay, `Fuel Storage\n§eFuel: ${fuel} / ${object.fuel.capacity} mB`, Math.ceil((Math.ceil(fuel / 1000) / (object.fuel.capacity / 1000)) * 38))
		add_ui_display(container, StatusDisplay, `§rStatus:\n${status}`)
	}
}

const buttons = []; machine_buttons.set('cosmos:refinery', buttons)
buttons[ButtonSlot] = function (block, item) {
	const container = block.getComponent('inventory').container
	const dynamics = block.getComponent("dynamic_properties")
	const state = dynamics.get('active')
	item.nameTag = ProcessButtonText(!state) // flip the button text
	dynamics.set('active', !state) // flip the machine state
	container.setItem(ButtonSlot, item)
}