import { system } from "@minecraft/server";
import { load_from_canister, input_fluid, output_fluid} from "../../matter/fluids.js";

const CanisterSlot = 0
const OxygenText = 1, OxygenDisplay = 2

const data = {
	o2: { input: "right", "output": "left", capacity: 60000, maxInput: 16 },
	ui_slots: [OxygenText, OxygenDisplay], // Find them

	onTick(block, ui_opened){
		const container = block.getComponent('minecraft:inventory').container
		const dynamics = block.getComponent("minecraft:dynamic_properties")

		const canister = container.getItem(CanisterSlot)

		let o2 = dynamics.get("o2") ?? 0
		const initial_o2 = o2

		o2 = input_fluid({type: "o2", slot: "o2", liquid_type: "g"}, block, o2)[0];
		o2 = output_fluid({type: "o2", slot: "o2", liquid_type: "g"}, block, o2);

		if (!(system.currentTick % 20) && canister) { // input from canister
			if (canister.typeId == "cosmos:o2_canister") o2 = load_from_canister({
				canister, amount: o2,
				capacity: data.o2.capacity,
				container, slot: 0,
				ratio: 5 / 54,
				rate: data.o2.maxInput * 10 // multiplied by 10 because it runs every 20 ticks and the java version runs at half the speed
			})
			// handle creative canister
			if (canister.typeId == 'cosmos:creative_canister' && canister.getDynamicProperty('fluid') == 'o2') o2 = load_from_canister({
				creative: true,
				amount: o2, capacity: data.o2.capacity,
				ratio: 5 / 54,
				rate: data.o2.maxInput * 10
			})
		} 
		if (o2 != initial_o2) dynamics.set("o2", o2)
	},

	onWatch(_block, container, dynamics) {
		const o2 = dynamics.get("o2") ?? 0
		
		const text_offset = (o2 < 100)? "   ": ""

		container.add_ui_display(OxygenText, text_offset + `§r${o2} of\n  ${data.o2.capacity}`)
		container.add_ui_display(OxygenDisplay, '', Math.ceil((o2 / data.o2.capacity) * 75 ))
	}
}; export default data