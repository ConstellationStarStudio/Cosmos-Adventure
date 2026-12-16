import { system } from "@minecraft/server";
import { charge_from_battery, charge_from_machine } from "../../matter/electricity";
import { fluid_names, fluid_textures, input_fluid, load_from_canister, load_to_canister, output_fluid } from "../../matter/fluids";
import { add_ui_display, machine_buttons, setup_ui_button } from "../MachineUI";

const InputSlot = 0, BatterySlot = 1, OutputSlot = 2
const GasDisplay = 3, GasTexture = 4
const LiquidDisplay = 5, LiquidTexture = 6
const EnergyDisplay = 7, StatusDisplay = 8, ButtonSlot = 9
const ProcessButtonText = (state) => state ? 'Process' : 'Stop'

const InitialState = true

const data = {
	energy: { input: "below", capacity: 16000, maxInput: 150, rate: 60 },
	gas: { input: "right", capacity: 4000 },
	liquid: { output: "left", capacity: 2000 },
	ui_slots: [GasDisplay, GasTexture, LiquidDisplay, LiquidTexture, EnergyDisplay, StatusDisplay, ButtonSlot],

	onTick(block) {
		const container = block.getComponent('minecraft:inventory').container
		const dynamics = block.getComponent("minecraft:dynamic_properties")
		const active = dynamics.get('active')
		let energy = dynamics.get('energy') ?? 0
		let gas_amount = dynamics.get('gas_amount') ?? 0
		let liquid_amount = dynamics.get('liquid_amount') ?? 0
		let gas_type = dynamics.get('gas_type')
		let liquid_type = dynamics.get('liquid_type')
		
		// manage energy
		energy = charge_from_machine(block, energy)
		energy = charge_from_battery(block, energy, BatterySlot)
		if (system.currentTick % 30 == 0) energy = Math.max(0, energy - 10)

		let input_gas = input_fluid({type: gas_type, slot: "gas", liquid_type: "g"}, block, gas_amount);
		gas_amount = input_gas[0];
		gas_type = input_gas[1];
		if(gas_amount === 0) gas_type = undefined;
		if(liquid_amount === 0) liquid_type = undefined;
		// manage fluids
		const empty = gas_type == undefined;
		const canister = container.getItem(InputSlot); if (canister) {
			// fill with O2 gas
			if (canister.typeId == "cosmos:o2_canister" && (empty || gas_type == "o2")) {
				gas_type = "o2"
				gas_amount = load_from_canister({
					canister, ratio: 0.5,
					amount: gas_amount,
					capacity: data.gas.capacity,
					container, slot: InputSlot
				})
			}
			// fill with N2 gas
			else if (canister.typeId == "cosmos:n2_canister" && (empty || gas_type == "n2")) {
				gas_type = "n2"
				gas_amount = load_from_canister({
					canister, ratio: 0.5,
					amount: gas_amount,
					capacity: data.gas.capacity,
					container, slot: InputSlot
				})
			}
			// fill with Methane gas
			else if (canister.typeId == "cosmos:methane_canister" && (empty || gas_type == "methane")) {
				gas_type = "methane"
				gas_amount = load_from_canister({
					canister,
					amount: gas_amount,
					capacity: data.gas.capacity,
					container, slot: InputSlot
				})
			}
		}
		
		if(energy > data.energy.rate && gas_amount > 0 && !block.getComponent("minecraft:dynamic_properties").get("active") && (!liquid_type || gas_type == liquid_type || (gas_type == "methane" && liquid_type == "fuel"))){
			liquid_type = (gas_type == "methane") ? "fuel": gas_type;
			let space = data.liquid.capacity - liquid_amount;
			let added_amount = Math.min(space, Math.floor(Math.min(gas_amount / 2, 3)))
            liquid_amount += added_amount;
			gas_amount -= Math.min(gas_amount, added_amount * 2);
		}
		
		if(liquid_type && liquid_amount > 0){
			let output_canister = container.getItem(OutputSlot);
			if(output_canister) liquid_amount = load_to_canister(output_canister, liquid_amount, liquid_type, container, OutputSlot);
			liquid_amount = output_fluid({type: liquid_type, slot: "liquid", liquid_type: "l"}, block, block, liquid_amount);
		}
		// makes snow particles that fall on the sides
		// oxygen gas into liquid oxygen
		// nitrogen gas into liquid nitrogen
		// methane into fuel
		// liquid nitrogen from overworld air
		// mars atmo gases into liquid argon
		// venus has Co2(for Methane Synthesizer) and Nitrogen(for GasLiquefier)

		dynamics.set("energy", energy)
		if (gas_type != undefined) dynamics.set("gas_type", gas_type)
		dynamics.set("gas_amount", gas_amount)
		if (gas_type != undefined) dynamics.set("liquid_type", liquid_type)
		dynamics.set("liquid_amount", liquid_amount)
	},
	onPlace(block) {
		block.getComponent("minecraft:dynamic_properties").set('active', InitialState)
	},
	
	prepareUI(block, _container, dynamics) {
		setup_ui_button(block, ButtonSlot, ProcessButtonText(dynamics.get('active')))
	},
	onWatch(_block, container, dynamics) {
		const active = dynamics.get('active')
		const energy = dynamics.get('energy') ?? 0
		const gas_amount = dynamics.get('gas_amount') ?? 0
		const liquid_amount = dynamics.get('liquid_amount') ?? 0
		const gas_type = dynamics.get('gas_type')
		const liquid_type = dynamics.get('liquid_type')
		
		const status = energy == 0 ? "§cLow energy"
		: gas_amount == 0 ? "§cNo gas"
		: liquid_amount == data.liquid.capacity ? "§cTanks full"
		: active ? "§6Ready"
		: "§2Liquefying"

		add_ui_display(container, EnergyDisplay, `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${data.energy.capacity} gJ`, Math.ceil((energy / data.energy.capacity) * 55))
		add_ui_display(container, GasDisplay, `Gas Storage\n(${fluid_names[gas_type]})\n§e${gas_amount} / ${data.gas.capacity}`, Math.ceil((gas_amount / data.gas.capacity) * 38))
		add_ui_display(container, GasTexture, '', fluid_textures[gas_type] ?? 0)
		add_ui_display(container, LiquidDisplay, `Liquid Tank\n(${fluid_names[liquid_type]})\n§e${liquid_amount} / ${data.liquid.capacity}`, Math.ceil((liquid_amount / data.liquid.capacity) * 38))
		add_ui_display(container, LiquidTexture, '', fluid_textures[liquid_type] ?? 0)
		add_ui_display(container, StatusDisplay, `§rStatus:\n ${status}`)
	}
}; export default data

const buttons = []; machine_buttons.set('cosmos:gas_liquefier', buttons)
buttons[ButtonSlot] = function (block, item) {
	const container = block.getComponent('minecraft:inventory').container
	const active = block.getComponent("minecraft:dynamic_properties").get('active')
	item.nameTag = ProcessButtonText(!active) // flip the button text
	block.getComponent("minecraft:dynamic_properties").set('active', !active) // flip the machine state
	container.setItem(ButtonSlot, item)
}