import { system, world } from "@minecraft/server";
import { load_machine_data, save_machine_data } from "../../../api/utils"
import { charge_from_battery, charge_from_machine } from "../../matter/electricity";
import { input_fluid, load_from_canister } from "../../matter/fluids";
import { add_ui_display } from "../MachineUI.js";

const CanisterSlot = 0, BatterySlot = 1
const OxygenDisplay = 2, EnergyDisplay = 3, StatusDisplay = 4
const ButtonSlot = 5

export default {
    properties: { energy: 0, o2: 0 },
    energy: { input: "right", capacity: 16000, maxInput: 25, rate: 10 },
    o2: { input: "left", capacity: 6000, maxInput: 8 },
    has_entity: true,
	ui_slots: [OxygenDisplay, EnergyDisplay, StatusDisplay, ButtonSlot],

    onTick({block, dynamics, container, properties, object}) {
        const canister = container.getItem(CanisterSlot)

        let { energy, o2 } = properties
        
        const visible_button = dynamics.get('visible_button')
        let entity = dynamics.get("entity_id")

        entity = entity ? world.getEntity(entity): undefined;
        if(!entity || !entity.isValid){
            entity = block.dimension.spawnEntity(block.typeId, block.bottomCenter());
            dynamics.set("entity_id", entity.id);
        }

        let distributor = block;
        o2 = input_fluid({type: "o2", slot: "o2", liquid_type: "g"}, distributor, o2)[0]; // input from pipes or machines
        if (!(system.currentTick % 20) && canister) { // input from canister
            if (canister.typeId == "cosmos:o2_canister") o2 = load_from_canister({
                canister, amount: o2,
                capacity: object.o2.capacity,
                container, slot: CanisterSlot,
                ratio: 5 / 54,
                rate: object.o2.maxInput * 10 // multiplied by 10 because it runs every 20 ticks and the java version runs at half the speed
            })
            // handle creative canister
            if (canister.typeId == 'cosmos:creative_canister' && canister.getDynamicProperty('fluid') == 'o2') o2 = load_from_canister({
                creative: true,
                amount: o2, capacity: object.o2.capacity,
                ratio: 5 / 54,
                rate: object.o2.maxInput * 10
            })
        } 
        // Energy management
        energy = charge_from_machine(distributor, energy);
        energy = charge_from_battery(distributor, energy, BatterySlot);

        const variables = load_machine_data(distributor);
        let bubble_radius = variables.bubble_radius || 0;

        if(bubble_radius > 0.5 && !entity.hasTag("bubble_active")) entity.addTag("bubble_active")
        else if(bubble_radius < 0.5){entity.removeTag("bubble_active")};

        let active = (bubble_radius > 1 && energy > 0 && o2 > 30);
        if(!(system.currentTick % 2)) {
            if (energy > (object.energy.rate * 2) && o2 > 30){
                o2 = Math.max(o2 - 3, 0);
                energy = Math.max(energy - 3, 0);
                bubble_radius += 0.02;
            } else{
                bubble_radius -= 0.2;
            }
        }

        bubble_radius = Math.min(Math.max(bubble_radius, 0), 10) ;
        if(system.currentTick % (active ? 20 : 4) == 0){
            //do block thing  //yasser444: what thing?
        }

        if(!(system.currentTick % 20)) energy = Math.max(energy - 5, 0);
        
        entity.setProperty("cosmos:bubble_radius", visible_button ? bubble_radius : 0)
        save_machine_data(distributor, {bubble_radius});

        properties.energy = energy
        properties.o2 = o2

        if (!container.getItem(ButtonSlot)) {
            dynamics.set('visible_button', !visible_button)
            container.add_ui_toggle(ButtonSlot, visible_button ? 0 : 1)
        }
    },

    onWatch({container, properties, object}) {
        const { energy, o2 } = properties

        const status = energy <= (object.energy.rate * 2) ? "§4Not Enough Power" :
        o2 < 30 ? "§4Not Enough Oxygen": "§2Active"
 
        const energy_hover = `Energy Storage\n§aEnergy: ${Math.round(energy)} gJ\n§cMax Energy: ${object.energy.capacity} gJ`;
        const oxygen_hover = `Oxygen Storage\n§aOxygen: ${o2}/${object["o2"].capacity}`; 

        add_ui_display(container, OxygenDisplay, oxygen_hover, Math.round((o2 / object["o2"].capacity) * 55))
        add_ui_display(container, EnergyDisplay, energy_hover, Math.round((energy / object.energy.capacity) * 55))
        add_ui_display(container, StatusDisplay, '§rStatus: ' + status)

    }
}