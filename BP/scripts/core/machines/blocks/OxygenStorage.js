import { system } from "@minecraft/server";
import { load_from_canister, input_fluid, output_fluid} from "../../matter/fluids.js";
import { add_ui_display } from "../MachineUI.js";

const CanisterSlot = 0
const OxygenText = 1, OxygenDisplay = 2

export default {
	properties: { o2: 0 },
	o2: { input: "right", output: "left", capacity: 60000, maxInput: 16 },
	ui_slots: [OxygenText, OxygenDisplay],

	onTick({block, container, properties, parameters}){
		const canister = container.getItem(CanisterSlot)

		let o2 = properties.o2

		o2 = input_fluid({type: "o2", data: parameters.oxygen, liquid_type: "g"}, block, o2)[0];
		o2 = output_fluid({type: "o2", data: parameters.oxygen, liquid_type: "g"}, block, o2);

		if (!(system.currentTick % 20) && canister) { // input from canister
			if (canister.typeId == "cosmos:o2_canister") o2 = load_from_canister({
				canister, amount: o2,
				capacity: parameters.oxygen.capacity,
				container, slot: 0,
				ratio: 5 / 54,
				rate: parameters.oxygen.max_input * 10 // multiplied by 10 because it runs every 20 ticks and the java version runs at half the speed
			})
			// handle creative canister
			if (canister.typeId == 'cosmos:creative_canister' && canister.getDynamicProperty('fluid') == 'o2') o2 = load_from_canister({
				creative: true,
				amount: o2, capacity: parameters.oxygen.capacity,
				ratio: 5 / 54,
				rate: parameters.oxygen.max_input * 10
			})
		} 

		properties.o2 = o2
	},

	onWatch({container, parameters, properties: {o2}}) {
		add_ui_display(container, OxygenText, ((o2 < 100) ? "   " : "") + `§r${o2} of\n  ${parameters.oxygen.capacity}`)
		add_ui_display(container, OxygenDisplay, '', Math.ceil((o2 / parameters.oxygen.capacity) * 75 ))
	}
}