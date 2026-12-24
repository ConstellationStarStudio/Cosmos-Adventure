import { system } from "@minecraft/server"
import { charge_from_machine, charge_from_battery } from "../../matter/electricity"
import { add_ui_display, machine_buttons, setup_ui_button } from "../MachineUI"
import { input_fluid, load_to_canister, output_fluid } from "../../matter/fluids"

const InputSlot = 0, BatterySlot = 1, ValveInput = 2, MethaneOutput = 3, CoalInput = 4
const HydrogenDisplay = 5, CO2Display = 6, MethaneDisplay = 7, EnergyDisplay = 8
const StatusDisplay = 9, ButtonSlot = 10
const ProcessButtonText = (state) => state ? 'Stop' : 'Process'

const InitialState = false

function produce_methane(co2, h2, methane_capacity, methane, carbon, coal){
    if (coal?.typeId != "cosmos:fragmented_carbon" && carbon == 0) {
        if(co2 !== 0){
            co2--;
            if(co2 < 1) return [co2, h2, methane, carbon, coal];
        }else{
            return [co2, h2, methane, carbon, coal];
        }
    }
    else {
        if (carbon == 0) {
            coal.decrementStack(1)
        }
        carbon++;
        if (carbon >= 40) {
            carbon = 0;
        }
    }
    let space = methane_capacity - methane;
    let produced_methane = Math.min(space, 2);
    methane += produced_methane;
    h2 -= Math.min(produced_methane * 8, h2);
    return [co2, h2, methane, carbon, coal];
}

export default {
    properties: { active: InitialState, energy: 0, progress: -8, h2: 0, co2: 0, carbon: 0, methane: 0 },
	energy: { input: "below", capacity: 16000, maxInput: 112, rate: 45 },
    co2: { capacity: 2000 },
	h2: { input: "right", capacity: 4000 },
	methane: { output: "left", capacity: 2000 },
	ui_slots: [HydrogenDisplay, CO2Display, MethaneDisplay, EnergyDisplay, StatusDisplay, ButtonSlot],
    ui_refresh_rate: 3,

	onTick({block, container, parameters, properties, dynamics}) {
        let { active, energy, progress, h2, co2, carbon, methane } = properties            

        // fill carbon dioxide
        const valve = container.getItem(ValveInput)
        if(valve?.typeId == "cosmos:atmospheric_valve" && block.getPlanet()?.type == "mars") {
            co2 = Math.min(parameters.carbon_dioxide.capacity, co2 + 4);
        }

        // manage energy
        energy = charge_from_machine(block, energy);
        energy = charge_from_battery(block, energy, BatterySlot)
        if (system.currentTick % 20 == 0) energy -= Math.min(5, energy);

        // manage fluids 
        h2 = input_fluid({type: "h2", data: parameters.hydrogen, liquid_type: "g"}, block, h2)[0]
        methane = output_fluid({type: 'methane', data: parameters.methane, liquid_type: "g"}, block, methane);

        // fill carbon from fragmented coal
        let coal_item = container.getItem(CoalInput);
        let can_produce = (h2, methane, co2, coal_item) => (active && h2 > 0 && methane < parameters.methane.capacity && (co2 > 0 || (coal_item && coal_item.typeId == "cosmos:fragmented_carbon") || carbon > 0));

        if (can_produce(h2, methane, co2, coal_item) && energy > parameters.energy.rate) {
            const energy_tier = dynamics.get("energy_tier") ?? 1;
            let time = Math.max(1, 4 - energy_tier);
            if(progress <= 0){
                progress = time;
            }else{
                progress--;
                energy -= Math.min(energy, parameters.energy.rate);
                if(progress <= 0){
                    let produced = produce_methane(co2, h2, parameters.methane.capacity, methane, carbon, coal_item);
                    co2 = produced[0]; h2 = produced[1]; methane = produced[2]; carbon = produced[3]; coal_item = produced[4];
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

        properties.energy = energy
        properties.co2 = co2
        properties.h2 = h2
        properties.methane = methane
        properties.carbon = carbon
        properties.progress = progress
    },

    prepareUI({block, properties}) {
        setup_ui_button(block, ButtonSlot, ProcessButtonText(properties.active))
    },

    onWatch({container, parameters, properties: {active, energy, progress, h2, co2, methane}}) {
        const status = energy < parameters.energy.rate ? 
        '§cLow energy' : progress > -8 ? '§2Synthesizing' :
        h2 == 0 ? '§cNo gas' : 
        h2 > 0 && !active ? '§2Ready' :
        methane == parameters.methane.capacity ? '§cTank full' :
        '§cNeeds carbon'

        add_ui_display(container, MethaneDisplay, `Gas Storage\n(Methane Gas)\n§e${methane} / ${parameters.methane.capacity}`, Math.ceil((methane / parameters.methane.capacity) * 38))
        add_ui_display(container, CO2Display, `Gas Storage\n(Carbon Dioxide)\n§e${co2} / ${parameters.carbon_dioxide.capacity}`, Math.ceil((co2 / parameters.carbon_dioxide.capacity) * 38))
        add_ui_display(container, HydrogenDisplay, `Gas Storage\n(Hydrogen Gas)\n§e${h2} / ${parameters.hydrogen.capacity}`, Math.ceil((h2 / parameters.hydrogen.capacity) * 38))
        add_ui_display(container, EnergyDisplay, `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${parameters.energy.capacity} gJ`, Math.ceil((energy / parameters.energy.capacity) * 55))
        add_ui_display(container, StatusDisplay, `§rStatus:\n  ${status}`)
    }
}

const buttons = []; machine_buttons.set('cosmos:methane_synthesizer', buttons)
buttons[ButtonSlot] = function (block, item) {
    const container = block.getComponent('minecraft:inventory').container
    const active = block.getComponent("minecraft:dynamic_properties").get('active')
    item.nameTag = ProcessButtonText(!active) // flip the button text
    block.getComponent("minecraft:dynamic_properties").set('active', !active) // flip the machine state
    container.setItem(ButtonSlot, item)
}