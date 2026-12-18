import { system, BlockVolume} from "@minecraft/server";
import { charge_from_battery, charge_from_machine } from "../../matter/electricity";
import { output_fluid } from "../../matter/fluids";
import { add_ui_display } from "../MachineUI";

const valid_oxygen_blocks = ["minecraft:oak_leaves",
    "minecraft:spruce_leaves",
    "minecraft:birch_leaves",
    "minecraft:jungle_leaves", 
    "minecraft:acacia_leaves", 
    "minecraft:dark_oak_leaves",
    "minecraft:wheat",
    "minecraft:potatoes",
    "minecraft:carrots",
    "minecraft:beetroot",
    "minecraft:reeds"
]
const BatterySlot = 0;
const EnergyDisplay = 1, OxygenDisplay = 2, StatusDisplay = 3, CollectingDisplay = 4;

export default {
    properties: {o2: 0, energy: 0, oxygen_source_bloks: 0 },
    energy: { input: "right", capacity: 16000, maxInput: 25, rate: 10 },
    o2: { output: "left", capacity: 6000 },
	ui_slots: [EnergyDisplay, OxygenDisplay, StatusDisplay, CollectingDisplay],

    onTick({block, object, properties}) {
        const dimension_id = block.dimension.id;

        let { energy, o2, oxygen_source_bloks } = properties;
        
        oxygen_source_bloks = (dimension_id == "minecraft:overworld" && energy > object.energy.rate)? 93:
        (energy > object.energy.rate)? oxygen_source_bloks:
        0;

        o2 = output_fluid({type: "o2", slot: "o2", liquid_type: "g"}, block, o2);
        //checks for leaves or cropes approximately once every 40 ticks
        if(Math.floor(Math.random() * 10) === 0 && ["cosmos:space_stations", "minecraft:the_end"].includes(dimension_id) && energy > (object.energy.rate * 10)){
            oxygen_source_bloks = 0;
            let {x, y, z} = block.location;
            for(let location of block.dimension.getBlocks(
                new BlockVolume({x: x + 5, y: y + 5, z: z + 5}, {x: x - 5, y: y - 5, z: z - 5}),
                { includeTypes: valid_oxygen_blocks }
            ).getBlockLocationIterator()){ 
                oxygen_source_bloks++ 
            } 
        }
        
        if(!(system.currentTick % 10) && energy > (object.energy.rate * 10)){
            o2 += Math.floor((0.75 * oxygen_source_bloks));
            o2 = Math.min(o2, 6000)
        }

        // Energy management
        energy = charge_from_machine(block, energy);
        energy = charge_from_battery(block, energy, BatterySlot);
        energy = Math.max(0, energy - object.energy.rate);

        properties.energy = energy;
        properties.o2 = o2;
        properties.oxygen_source_bloks = oxygen_source_bloks;
    },
    onWatch({properties, container, object, block}){
        let { energy, o2, oxygen_source_bloks } = properties;
        const status = energy <= object.energy.rate ? "§4Not Enough Power" :
        (oxygen_source_bloks < 2 && block.dimension.id !== "minecraft:overworld")? "§4Not Enough Leaf Blocks":
        "§2Active";
        const energy_hover = `Energy Storage\n§aEnergy: ${Math.round(energy)} gJ\n§cMax Energy: ${object.energy.capacity} gJ`;
        const oxygen_hover = `Oxygen Storage\n§aOxygen: ${o2}/${object["o2"].capacity}`;
        
        add_ui_display(container, EnergyDisplay, energy_hover, Math.round((energy / object.energy.capacity) * 55))
        add_ui_display(container, OxygenDisplay, oxygen_hover, Math.round((o2 / object["o2"].capacity) * 55))
        add_ui_display(container, StatusDisplay, '§rStatus: ' + status)
        add_ui_display(container, CollectingDisplay, `§rCollecting: §r${oxygen_source_bloks}/s`)
    }
};