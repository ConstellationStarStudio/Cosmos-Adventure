import { system } from "@minecraft/server";
import { charge_from_battery, charge_from_machine } from "../../matter/electricity.js";
import { output_fluid, load_to_item, load_from_item } from "../../matter/fluids.js";
import { machine_buttons, setup_ui_button } from "../MachineButtons.js";

const InputSlot = 0, BatterySlot = 1, OutputSlot = 2
const EnergyDisplay = 3, OilDisplay = 4, FuelDisplay = 5
const StatusDisplay = 6, ButtonSlot = 7
const ProcessButtonText = (state) => state ? 'Refine' : 'Stop Refining'

const InitialButtonState = true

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

const data = {
	energy: {input: "above", capacity: 16000, maxInput: 150, rate: 60},
	oil: {input: "right", capacity: 24000},
	fuel: {output: "left", capacity: 24000},
	ui_slots: [EnergyDisplay, OilDisplay, FuelDisplay, StatusDisplay, ButtonSlot],
	onTick(block) {
		const container = block.getComponent('minecraft:inventory').container
		const dynamics = block.getComponent("minecraft:dynamic_properties")

		const active = dynamics.get("active")
		const energy_tier = dynamics.get("energy_tier")?.level ?? 1

		let energy = dynamics.get("energy") ?? 0
		let oil = dynamics.get("oil") ?? 0
		let fuel = dynamics.get("fuel") ?? 0

		const initial_energy = energy
		const initial_oil = oil
		const initial_fuel = fuel
		
		//charge the machine
		energy = charge_from_machine(block, energy)
		energy = charge_from_battery(block, energy, BatterySlot)
		if (system.currentTick % 30 == 0) energy -= Math.min(10, energy) // passive energy loss

		//load oil from canister or bucket
		oil = load_from_item(oil, "oil", data.oil.capacity, container, InputSlot)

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

		//move fluids
		fuel = load_to_item(fuel, "fuel", container, OutputSlot)
		fuel = output_fluid({type: "fuel", slot: "fuel", liquid_type: "l"}, block, fuel);

		// refine oil
		if (!active && system.currentTick % 2 == 0 && oil > 0 && energy > (data.energy.rate * 2) && fuel < data.fuel.capacity) {
			let melted_amount = Math.min(data.fuel.capacity - fuel, Math.min(oil, energy_tier));
            fuel += melted_amount; oil -= melted_amount; energy -= (data.energy.rate * 2);
			if (system.currentTick % 20 == 0) make_smoke(block)
		}

		// Update the Machine Data
		if (energy != initial_energy) dynamics.set("energy", energy)
		if (oil != initial_oil) dynamics.set("oil", oil)
		if (fuel != initial_fuel) dynamics.set("fuel", fuel)
	},
	onPlace(block) {
		block.getComponent("minecraft:dynamic_properties").set('active', InitialButtonState)
		const container = block.getComponent('minecraft:inventory').container
		for (const slot of data.ui_slots) container.add_ui_display(slot)
	},

	onOpen(block) {
		const dynamics = block.getComponent("minecraft:dynamic_properties")
		const state = dynamics.get('active')
		setup_ui_button(block, ButtonSlot, ProcessButtonText(state))
	},

	onWatch(block) {
		const dynamics = block.getComponent("minecraft:dynamic_properties")

		const active = dynamics.get("active")
		const energy = dynamics.get("energy") ?? 0
		const oil = dynamics.get("oil") ?? 0
		const fuel = dynamics.get("fuel") ?? 0

		// write the status text
		const status = !energy ? "§4No Power"
		: oil == 0 ? "§cNo Oil"
		: energy < (data.energy.rate * 2) ? "§6Not Enough Power"
		: fuel == data.fuel.capacity ? "§cFull"
		: active ? "§6Ready"
		: "§2Refining"

		// UI display
		const container = block.getComponent('minecraft:inventory').container
		container.add_ui_display(EnergyDisplay, `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${data.energy.capacity} gJ`, Math.round((energy / data.energy.capacity) * 55))
		container.add_ui_display(OilDisplay, `Oil Storage\n§eOil: ${oil} / ${data.oil.capacity} mB`, Math.ceil((Math.ceil(oil / 1000) / (data.oil.capacity / 1000)) * 38))
		container.add_ui_display(FuelDisplay, `Fuel Storage\n§eFuel: ${fuel} / ${data.fuel.capacity} mB`, Math.ceil((Math.ceil(fuel / 1000) / (data.fuel.capacity / 1000)) * 38))
		container.add_ui_display(StatusDisplay, `§rStatus:\n${status}`)
	}
}; export default data

const buttons = []; machine_buttons.set('cosmos:refinery', buttons)
buttons[ButtonSlot] = function (block, item) {
	const container = block.getComponent('minecraft:inventory').container
	const active = block.getComponent("minecraft:dynamic_properties").get('active')
	item.nameTag = ProcessButtonText(!active) // flip the button text
	block.getComponent("minecraft:dynamic_properties").set('active', !active) // flip the machine state
	container.setItem(ButtonSlot, item)
}