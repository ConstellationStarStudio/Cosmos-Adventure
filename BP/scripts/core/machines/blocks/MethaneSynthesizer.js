import { system } from "@minecraft/server"
import { load_machine_data } from "../../../api/utils"
import { charge_from_machine, charge_from_battery } from "../../matter/electricity"
import { machine_buttons, setup_ui_button, add_ui_display } from "../MachineUI"
import { input_fluid, load_to_canister, output_fluid } from "../../matter/fluids"

const InputSlot = 0, BatterySlot = 1, Co2Input = 2, MethaneOutput = 3, CoalInput = 4
const HydrogenDisplay = 5, CO2Display = 6, MethaneDisplay = 7, EnergyDisplay = 8
const StatusDisplay = 9, ButtonSlot = 10
const ProcessButtonText = (state) => state ? 'Stop' : 'Process'

export default {
    properties: {energy: 0, co2: 0, h2: 0, progress: 0, methane: 0, coal_partial: 0 },
	energy: { input: "below", capacity: 16000, maxInput: 112, rate: 45 },
    co2: { capacity: 2000 },
	h2: { input: "right", capacity: 4000 },
	methane: { output: "left", capacity: 2000 },
	ui_slots: [HydrogenDisplay, CO2Display, MethaneDisplay, EnergyDisplay, StatusDisplay, ButtonSlot],

	onTick({block, container, properties, object, dynamics}) {
        const active = dynamics.get('active')

        let { energy, co2, h2, progress, methane, coal_partial } = properties;

        if(container.getItem(Co2Input)?.typeId == "cosmos:atmospheric_valve" && block.getPlanet()?.type == "mars"){
            co2 = Math.min(object.co2.capacity, co2 + 4);
        }
        //processing
        energy = charge_from_machine(block, energy);
        energy = charge_from_battery(block, energy, BatterySlot)
        if (!(system.currentTick % 20)) energy -= Math.min(5, energy);

        h2 = input_fluid({type: "h2", slot: "h2", liquid_type: "g"}, block, h2)[0]
        methane = output_fluid({type: 'methane', slot: 'methane', liquid_type: "g"}, block, methane);

        let coal_item = container.getItem(CoalInput);
        let can_produce = (h2, methane, co2, coal_item) => (active && h2 > 0 && methane < object.methane.capacity && (co2 > 0 || (coal_item && coal_item.typeId == "cosmos:fragmented_carbon") || coal_partial > 0));

        if (can_produce(h2, methane, co2, coal_item) && energy > object.energy.rate) {
            const energy_tier = load_machine_data(block, "energy_tier")?.level ?? 1
            let time = Math.max(1, 4 - energy_tier);
            if(progress <= 0){
                progress = time;
            }else{
                progress--;
                energy -= Math.min(energy, object.energy.rate);
                if(progress <= 0){
                    let produced = produce_methane(co2, h2, methane, coal_partial, coal_item, object);
                    co2 = produced[0]; h2 = produced[1]; methane = produced[2]; coal_partial = produced[3]; coal_item = produced[4];
                    progress = can_produce(h2, methane, co2, coal_item) ? time: 0;
                    container.setItem(CoalInput, coal_item);
                }
            }
        }else{
            if(progress > 0){
                progress = 0
            }else if(progress-- <= -8){
                progress = -8;
            }
        }

        if(methane > 0){
            let output_canister = container.getItem(MethaneOutput);
            if(output_canister) methane = load_to_canister(output_canister, methane, "methane", container, MethaneOutput);
        }

        properties.energy = energy; properties.co2 = co2; properties.h2 = h2; properties.methane = methane;
        properties.coal_partial = coal_partial;  properties.progress = progress;
    },
    onWatch({container, properties, object, dynamics}){
        const active = dynamics.get('active');
        let { energy, co2, h2, progress, methane } = properties;
        let status = energy < object.energy.rate ? 
        '§cLow energy' : progress > -8 ? '§2Synthesizing' :
        h2 == 0 ? '§cNo gas': 
        h2 > 0 && !active ? '§2Ready':
        methane == object.methane.capacity ? '§cTank full':
        '§cNeeds carbon';

        add_ui_display(container, MethaneDisplay, `Gas Storage\n(Methane Gas)\n§e${methane} / ${object.methane.capacity}`, Math.ceil((methane / object.methane.capacity) * 38))
        add_ui_display(container, CO2Display, `Gas Storage\n(Carbon Dioxide)\n§e${co2} / ${object.co2.capacity}`, Math.ceil((co2 / object.co2.capacity) * 38))
        add_ui_display(container, HydrogenDisplay, `Gas Storage\n(Hydrogen Gas)\n§e${h2} / ${object.h2.capacity}`, Math.ceil((h2 / object.h2.capacity) * 38))
        add_ui_display(container, EnergyDisplay, `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${object.energy.capacity} gJ`, Math.ceil((energy / object.energy.capacity) * 55))
        add_ui_display(container, StatusDisplay, `§rStatus:\n  ${status}`)
    },
    prepareUI({block, dynamics}){
        const initial_state = false;
        dynamics.set('active', initial_state);
        setup_ui_button(block, ButtonSlot, ProcessButtonText(initial_state))
    }
};

const buttons = []; machine_buttons.set('cosmos:methane_synthesizer', buttons)
buttons[ButtonSlot] = function (block, item) {
    const container = block.getComponent('minecraft:inventory').container
    const active = block.getComponent("minecraft:dynamic_properties").get('active')
    item.nameTag = ProcessButtonText(!active) // flip the button text
    block.getComponent("minecraft:dynamic_properties").set('active', !active) // flip the machine state
    container.setItem(ButtonSlot, item)
}

function produce_methane(co2, h2, methane, coal_partial, coal_item, object){
    if(coal_item?.typeId != "cosmos:fragmented_carbon" && coal_partial == 0){
        if(co2 !== 0){
            co2--;
            if(co2 < 1) return [co2, h2, methane, coal_partial, coal_item];
        }else{
            return [co2, h2, methane, coal_partial, coal_item];
        }
    }
    else{
        if(coal_partial == 0){
            coal_item.decrementStack(1)
        }
        coal_partial++;
        if(coal_partial >= 40){
            coal_partial = 0;
        }
    }
    let space = object.methane.capacity - methane;
    let produced_methane = Math.min(space, 2);
    methane += produced_methane;
    h2 -= Math.min(produced_methane * 8, h2);
    return [co2, h2, methane, coal_partial, coal_item];
}