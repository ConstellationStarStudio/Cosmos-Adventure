import { system } from "@minecraft/server";
import { load_machine_data, save_machine_data } from "../../../api/utils"
import { charge_from_battery, charge_from_machine } from "../../matter/electricity";
import { output_fluid } from "../../matter/fluids";
import { update_tank, tanks } from "../../../api/player/oxygen";

const BatterySlot = 0, TankSlot = 1
const EnergyDisplay = 2, OxygenDisplay = 3, StatusDisplay = 4

const data = {
    energy: { input: "right", capacity: 16000, maxInput: 25, rate: 10 },
    o2: { output: "left", capacity: 1200 },
	ui_slots: [EnergyDisplay, OxygenDisplay, StatusDisplay],

    onTick(block) {
        const container = block.getComponent('minecraft:inventory').container;
        let tank = container.getItem(TankSlot);
        const durability = tank?.getComponent("minecraft:durability");

        const variables = load_machine_data(block);
        let energy = variables.energy || 0;
        let o2 = variables.o2 || 0;
        o2 = output_fluid({type: "o2", slot: "o2", liquid_type: "g"}, block, o2)[0];
        // Energy management
        energy = charge_from_machine(block, energy);
        energy = charge_from_battery(block, energy, BatterySlot);
        
        if (system.currentTick % 20 == 0) {
            energy = Math.max(energy - 5, 0);
            if(energy > (data.energy.rate * 20) && tank && Object.keys(tanks).includes(tank.typeId) && durability.damage < durability.maxDurability){
                let saved_durability = durability ? durability.maxDurability - durability.damage : 0;
                tank = update_tank(tank, Math.max(saved_durability - 40, 0));
                if(container.getItem(TankSlot)) container.setItem(1, tank);
                o2 = Math.min(data["o2"].capacity, o2 + 20)
                energy = Math.max(0, energy - (data.energy.rate * 20));
            }
        }
        save_machine_data(block, {energy, o2});
    },

    onWatch(_block, container, dynamics) {
        const energy = dynamics.get("energy") ?? 0
        const o2 = dynamics.get("o2") ?? 0

        const tank = container.getItem(TankSlot)
        const durability = tank?.getComponent("minecraft:durability")

        const status = (energy <= data.energy.rate * 20) ? "§4Not Enough Power" :
        (!tank || !Object.keys(tanks).includes(tank.typeId)) ? "§4No Valid Oxygen Tank" :
        (durability.damage == durability.maxDurability) ? "§4Oxygen Tank Empty" : "§2Active"
        
        const energy_text = `Energy Storage\n§aEnergy: ${Math.round(energy)} gJ\n§cMax Energy: ${data["energy"].capacity} gJ`;
        const oxygen_text = `Oxygen Storage\n§aOxygen: ${o2}/${data["o2"].capacity}` 

        container.add_ui_display(EnergyDisplay, energy_text, Math.round((energy / data["energy"].capacity) * 55))
        container.add_ui_display(OxygenDisplay, oxygen_text, Math.round((o2 / data["o2"].capacity) * 55))
        container.add_ui_display(StatusDisplay, '§rStatus: ' + status)
    }
}; export default data