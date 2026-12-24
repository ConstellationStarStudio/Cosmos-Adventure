import { system } from "@minecraft/server";
import { charge_from_battery, charge_from_machine } from "../../matter/electricity";
import { output_fluid } from "../../matter/fluids";
import { update_tank, tanks } from "../../../api/player/oxygen";
import { add_ui_display } from "../MachineUI.js";

const BatterySlot = 0, TankSlot = 1
const EnergyDisplay = 2, OxygenDisplay = 3, StatusDisplay = 4

export default {
    properties: { energy: 0, o2: 0 },
    energy: { input: "right", capacity: 16000, maxInput: 25, rate: 10 },
    o2: { output: "left", capacity: 1200 },
	ui_slots: [EnergyDisplay, OxygenDisplay, StatusDisplay],

    onTick({block, container, properties, parameters}) {
        let tank = container.getItem(TankSlot);
        const durability = tank?.getComponent("durability")

        let { energy, o2 } = properties

        o2 = output_fluid({type: "o2", data: parameters.oxygen, liquid_type: "g"}, block, o2)?.[0] ?? 0;
        // Energy management
        energy = charge_from_machine(block, energy);
        energy = charge_from_battery(block, energy, BatterySlot);
        
        if (system.currentTick % 20 == 0) {
            energy = Math.max(energy - 5, 0);
            if(energy > (parameters.energy.rate * 20) && tank && Object.keys(tanks).includes(tank.typeId) && durability.damage < durability.maxDurability){
                let saved_durability = durability ? durability.maxDurability - durability.damage : 0;
                tank = update_tank(tank, Math.max(saved_durability - 40, 0));
                if(container.getItem(TankSlot)) container.setItem(1, tank);
                o2 = Math.min(parameters.oxygen.capacity, o2 + 20)
                energy = Math.max(0, energy - (parameters.energy.rate * 20));
            }
        }

        properties.energy = energy
        properties.o2 = o2
    },

    onWatch({container, parameters, properties: {energy, o2}}) {
        const tank = container.getItem(TankSlot)
        const durability = tank?.getComponent("minecraft:durability")

        const status = (energy <= parameters.energy.rate * 20) ? "§4Not Enough Power" :
        (!tank || !Object.keys(tanks).includes(tank.typeId)) ? "§4No Valid Oxygen Tank" :
        (durability.damage == durability.maxDurability) ? "§4Oxygen Tank Empty" : "§2Active"
        
        const energy_text = `Energy Storage\n§aEnergy: ${Math.round(energy)} gJ\n§cMax Energy: ${parameters.energy.capacity} gJ`;
        const oxygen_text = `Oxygen Storage\n§aOxygen: ${o2}/${parameters.oxygen.capacity}` 

        add_ui_display(container, EnergyDisplay, energy_text, Math.round((energy / parameters.energy.capacity) * 55))
        add_ui_display(container, OxygenDisplay, oxygen_text, Math.round((o2 / parameters.oxygen.capacity) * 55))
        add_ui_display(container, StatusDisplay, '§rStatus: ' + status)
    }
}