import { system } from "@minecraft/server"
import { charge_from_machine, charge_from_battery } from "../../matter/electricity"
import { machine_buttons, setup_ui_button, add_ui_display } from "../MachineUI"
import { input_fluid, load_from_item, output_fluid } from "../../matter/fluids"

const InputSlot = 0, BatterySlot = 1, OxygenOutput = 2, HydrogenOutput = 3
const WaterDisplay = 4, OxygenDisplay = 5, HydrogenDisplay = 6, EnergyDisplay = 7
const StatusDisplay = 8, ButtonSlot = 9
const ProcessButtonText = (state) => state ? 'Stop' : 'Process'

const InitialState = true

export default {
    properties: { active: InitialState, energy: 0, water: 0, o2: 0, h2: 0 },
	energy: { input: "below", capacity: 16000, maxInput: 300 },
	water: { input: "right", capacity: 4000 },
	o2: { output: "front", capacity: 4000 },
	h2: { output: "left", capacity: 4000 },
	ui_slots: [WaterDisplay, OxygenDisplay, HydrogenDisplay, EnergyDisplay, StatusDisplay, ButtonSlot],
    ui_refresh_rate: 3,

	onTick({block, container, properties, parameters}) {
        const active = properties.active
        let { energy, water, o2, h2 } = properties

        //processing
        energy = charge_from_machine(block, energy);
        energy = charge_from_battery(block, energy, BatterySlot)
        
        water = input_fluid({type: "water", slot: "water"}, block, water)[0]
        water = load_from_item(water, "water", parameters.water.capacity, container, InputSlot)

        o2 = output_fluid({type: 'o2', slot: 'o2', liquid_type: "g"}, block, o2);
        h2 = output_fluid({type: 'h2', slot: 'h2', liquid_type: "g"}, block, h2);

        // the machine is active, has water, has space for oxygen and hydrogen
        if (active && water && energy >= 375 && o2 + 2 <= parameters.oxygen.capacity && h2 + 4 <= parameters.hydrogen.capacity) {
            water --
            o2 = Math.min(o2 + 2, parameters.oxygen.capacity)
            h2 = Math.min(h2 + 4, parameters.hydrogen.capacity)
            const creative_battery = container.getItem(BatterySlot)?.typeId == "cosmos:creative_battery"
            energy = creative_battery ? energy : Math.max(0, energy - 375)
        }

        properties.energy = energy
        properties.water = water
        properties.o2 = o2
        properties.h2 = h2
    },

    prepareUI({block, dynamics}) {
        setup_ui_button(block, ButtonSlot, ProcessButtonText(dynamics.get('active')))
    },
    onWatch({container, parameters, properties: {active, energy, water, o2, h2}}) {
        const status = energy < 375 ? '§cLow energy'
        : (o2 == parameters.oxygen.capacity || h2 == parameters.hydrogen.capacity) ? '§cTanks Full'
        : !water ? '§cNo Water!'
        : active ? '§2Running' : '§6Idle'

        add_ui_display(container, WaterDisplay, `Water Tank\n§e${water} / ${parameters.water.capacity}`, Math.ceil((water / parameters.water.capacity) * 38))
        add_ui_display(container, OxygenDisplay, `Gas Storage\n(Oxygen Gas)\n§e${o2} / ${parameters.oxygen.capacity}`, Math.ceil((o2 / parameters.oxygen.capacity) * 38))
        add_ui_display(container, HydrogenDisplay, `Gas Storage\n(Hydrogen Gas)\n§e${h2} / ${parameters.hydrogen.capacity}`, Math.ceil((h2 / parameters.hydrogen.capacity) * 38))
        add_ui_display(container, EnergyDisplay, `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${parameters.energy.capacity} gJ`, Math.ceil((energy / parameters.energy.capacity) * 55))
        add_ui_display(container, StatusDisplay, `§rStatus:\n  ${status}`)
    }
}

const buttons = []; machine_buttons.set('cosmos:water_electrolyzer', buttons)
buttons[ButtonSlot] = function (block, item) {
    const container = block.getComponent('minecraft:inventory').container
    const active = block.getComponent("minecraft:dynamic_properties").get('active')
    item.nameTag = ProcessButtonText(!active) // flip the button text
    block.getComponent("minecraft:dynamic_properties").set('active', !active) // flip the machine state
    container.setItem(ButtonSlot, item)
}