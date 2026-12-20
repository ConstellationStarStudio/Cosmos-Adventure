import { system } from "@minecraft/server";
import { add_ui_display } from "../MachineUI.js";

const FuelSlot = 0, StatusDisplay = 1

const fuelTypes = new Set(["minecraft:coal", "minecraft:charcoal", "minecraft:coal_block"]);

export default {
	properties: { burnTime: 0, heat: 0, power: 0 },
	energy: { output: "right", maxPower: 120 },
	items: { top_input: [FuelSlot], side_input: [FuelSlot] },
	ui_slots: [StatusDisplay],

	onTick({container, properties}) {
		let { burnTime, heat, power } = properties

		// Consume coal and set burnTime 
		const fuel = container.getItem(FuelSlot)
		if (burnTime == 0 && fuelTypes.has(fuel?.typeId)) {
			container.setItem(FuelSlot, fuel.decrementStack())
			burnTime = fuel?.typeId === 'minecraft:coal_block' ? 3200 : 320
		}

		// BurnTime goes down every tick
		if (burnTime > 0) burnTime--

		// Adjust heat and power based on burnTime.
		if (burnTime > 0 && heat < 100) heat++
		if (burnTime == 0 && heat > 0 && power == 0) heat--
		if (burnTime > 0 && heat == 100 && burnTime % 3 == 0 && power < 120) power++
		if (burnTime == 0 && system.currentTick % 3 == 0 && power > 0) power--

		properties.burnTime = burnTime
		properties.heat = heat
		properties.power = power
	},

	onWatch({container, properties}) {
		const { heat, power } = properties

		const display_text = `§r${power == 0 ? 'Not Generating' : '   Generating'}\n${power == 0 ? ` Hull Heat: ${heat}%%` : `     §r${power} gJ/t`}`
		add_ui_display(container, StatusDisplay, display_text)
	}
}
