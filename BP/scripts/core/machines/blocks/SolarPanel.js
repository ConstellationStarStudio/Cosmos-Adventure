import { system, world, BlockVolume, BlockPermutation } from "@minecraft/server";
import { remove } from "../../items/wrench";
import { charge_battery } from "../../matter/electricity";
import { setup_ui_button, machine_buttons, add_ui_display } from "../MachineUI";

//set or destroy the solar panel blocks
function set_solar_panel(solar_panel, destroy = false) {
	let { x, y, z } = solar_panel.location;
	x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
	let dim = solar_panel.dimension;
	if (y > 253 || (!destroy && (!dim.getBlock({ x: x, y: y + 1, z: z }).isAir || dim.containsBlock(new BlockVolume({ x: x + 1, y: y + 2, z: z + 1 }, { x: x - 1, y: y + 2, z: z - 1 }), { excludeTypes: ["air"] })))) return

	system.run(() => {
		let panel_blocks = [[{ x: x, y: y + 1, z: z }, "cosmos:solar_panel_1"], [{ x: x, y: y + 2, z: z }], [{ x: x + 1, y: y + 2, z: z }],
		[{ x: x - 1, y: y + 2, z: z }], [{ x: x, y: y + 2, z: z + 1 }], [{ x: x, y: y + 2, z: z - 1 }],
		[{ x: x + 1, y: y + 2, z: z + 1 }], [{ x: x - 1, y: y + 2, z: z - 1 }], [{ x: x - 1, y: y + 2, z: z + 1 }], [{ x: x + 1, y: y + 2, z: z - 1 }]];

		for (let i = 0; i <= 9;) {
			let element = panel_blocks[i];
			let block = dim.getBlock(element[0]);
			let type = element[1] ?? "cosmos:solar_panel_2";
			type = destroy ? "air" : type;
			let states = (type == "cosmos:solar_panel_2") ? { "cosmos:panel_position": i } :
				{};
			block.setPermutation(BlockPermutation.resolve(type, states))
			i++;
		}
	});

	return true;
}

const panel_offsets = [
	{x: 0, y: -1, z: 0}, {x: 0, y: -2, z: 0}, {x: -1, y: -2, z: 0},
	{x: 1, y: -2, z: 0}, {x: 0, y: -2, z: -1}, {x: 0, y: -2, z: 1},
	{x: -1, y: -2, z: -1}, {x: 1, y: -2, z: 1}, {x: 1, y: -2, z: -1},
	{x: -1, y: -2, z: 1}
]

export const solar_panel_component = {
	onPlayerBreak({ block, brokenBlockPermutation: perm }) {
		let state = perm.getState("cosmos:panel_position") ?? 0;
		let main_block = block.offset(panel_offsets[state]);
		remove(main_block);
	},
}

const BatterySlot = 0, EnergyDisplay = 1, SolarStrengthDisplay = 2, GeneratedEnergyDisplay = 3;
const StatusDisplay = 4, EnvironmentalBoostDisplay = 5, ButtonSlot = 6;

const StartButtonText = (stopped) => stopped ? 'Enable' : 'Disable';

const properties = { energy: 0, power: 0, solar_strength: 0 }
const ui_slots = [ BatterySlot, EnergyDisplay, SolarStrengthDisplay, GeneratedEnergyDisplay, StatusDisplay, EnvironmentalBoostDisplay, ButtonSlot ]
const item_slots = { top_input: [BatterySlot], side_input: [BatterySlot] }

export default {
	basic: {
		properties, ui_slots, items: item_slots,
		onTick, onWatch, prepareUI, beforePlace, onBreak,
		energy: { output: "back", capacity: 16000, max_output: 200 },
	    multi_block: true,
		has_entity: true,
		tier: 1,
	},
    advanced: {
		properties, ui_slots, items: item_slots,
		onTick, onWatch, prepareUI, beforePlace, onBreak,
	    energy: { output: "back", capacity: 30000, max_output: 200 },
	    multi_block: true,
		has_entity: true,
		tier: 2,
	}
}
function onTick({block, properties, dynamics, object, parameters}) {
	let {energy, power, solar_strength } = properties;
	let stopped = dynamics.get("stopped") ?? false;

	let entity = dynamics.get("entity_id");
	entity = entity ? world.getEntity(entity): undefined;
	if(!entity || !entity.isValid){
		entity = block.dimension.spawnEntity(block.typeId, block.bottomCenter());
		dynamics.set("entity_id", entity.id);
	}

	let planet = block.getPlanet();
	let solar_boost = planet ? planet.solarEnergyMultiplier : 1;

	let time = planet ? planet.getTimeOfDay() : world.getTimeOfDay();
	let day_length = planet ? planet.time.length : 24000;
	let daylight_length = planet ? planet.time.day : 12000;

    let solar_angle = 1 / day_length * time;
    
	solar_angle = (solar_angle * 360) + 360;
    solar_angle %= 360;
	
	let is_day_time = (time <= daylight_length && (solar_angle < 180.5 || solar_angle > 350));

	let target_angle = 0;

	if(object.tier == 2){
		if(!is_day_time) target_angle = 257.5;
		else if(solar_angle > 27.5 && solar_angle < 152.5) target_angle -= (target_angle - solar_angle + 12.5);
        else if (solar_angle <= 27.5 || solar_angle > 270) target_angle = 15;
        else if (solar_angle >= 152.5) target_angle = 140;
	}else{
		target_angle = is_day_time ? 77.5: 257.5
	}
	target_angle = target_angle < 0 ? 360:
	target_angle > 360 ? 0:
	target_angle;

	let old_current_angle = entity.getProperty("cosmos:panel_angle") ?? 0;
	let current_angle = (old_current_angle + (target_angle - old_current_angle) / 20);
	current_angle = parseFloat(current_angle.toFixed(4));

	if (old_current_angle.toFixed(3) !== current_angle.toFixed(3)) entity.setProperty("cosmos:panel_angle", current_angle);
	//e.setProperty("cosmos:panel_angle", 15);

	if (!(system.currentTick % 20) && !stopped) {
		solar_strength = 0;
		if (is_day_time && block != undefined) {
			let { x, y, z } = block.location;
			let panel_blocks = [{ x: x, z: z }, { x: x + 1, z: z }, { x: x - 1, z: z }, { x: x, z: z + 1 }, { x: x, z: z - 1 },
			{ x: x + 1, z: z + 1 }, { x: x - 1, z: z - 1 }, { x: x - 1, z: z + 1 }, { x: x + 1, z: z - 1 }];

			panel_blocks.forEach((element) => {
				let topmost_block = block.dimension.getTopmostBlock(element);
				if (topmost_block != undefined && topmost_block.location.y == (y + 2)) solar_strength += 1;
			});
		}
	}
	let generated_energy = 0;
	if (!stopped) {
		generated_energy = get_solar_energy(solar_strength, solar_angle, current_angle, solar_boost);
		generated_energy = Math.min(parameters.energy.max_output, generated_energy);
		energy = Math.min(energy + generated_energy, parameters.energy.capacity);
		energy = charge_battery(block, energy, BatterySlot)
	}

	power = Math.min(energy, parameters.energy.max_output)
	properties.power = power;
	properties.energy = energy;
	properties.solar_strength = solar_strength;
	properties.solar_boost = solar_boost;
	properties.generated_energy = generated_energy;
}

function beforePlace(event){
	const { dimension, x, y, z } = event.block
	const too_high = y > 253
	const beam_obstructed = !dimension.getBlock({ x: x, y: y + 1, z: z }).isAir
	const panel_obstructed = dimension.containsBlock(new BlockVolume({ x: x + 1, y: y + 2, z: z + 1 }, { x: x - 1, y: y + 2, z: z - 1 }), { excludeTypes: ["air"] })
	if (too_high || beam_obstructed || panel_obstructed) event.cancel = true 
	else set_solar_panel(event.block)
}

function onBreak(event){
	set_solar_panel(event.block, true)
}


function prepareUI({block, dynamics}){
	const stopped = dynamics.get("stopped");
	setup_ui_button(block, ButtonSlot, StartButtonText(stopped))
}

function onWatch({container, dynamics, parameters, properties}) {
	const { energy, power, solar_strength, solar_boost, generated_energy} = properties;
	let stopped = dynamics.get("stopped");

	const energy_hover = `Energy Storage\n§aEnergy: ${energy} gJ\n§cMax Energy: ${parameters.energy.capacity} gJ`
	const is_generating = `§r${power == 0 ? 'Generating: Not Generating' : 'Generating: ' + generated_energy + ' gJ/t'}`;
	let status = "§rStatus: ";
	let status_info = (stopped) ? '§6Disabled' :
	(solar_strength > 0 && solar_strength < 9) ? '§4Sun Partially Visible' :
	(solar_strength == 9) ? '§2Collecting Energy' :
	'§4Sun Is Not Visible';

	status = status + status_info;

	let solar = "Sun Visible: "
	solar = solar + (solar_strength / 9 * 100).toFixed(1) + "%"

	add_ui_display(container, EnergyDisplay, energy_hover, Math.round((energy / parameters.energy.capacity) * 55))
	add_ui_display(container, SolarStrengthDisplay, solar, solar_strength > 0 ? 55 : 0);

	add_ui_display(container, GeneratedEnergyDisplay, is_generating)
	add_ui_display(container, StatusDisplay, status)
	add_ui_display(container, EnvironmentalBoostDisplay, `§rEnvironmental Boost: ${Math.floor(Math.round((solar_boost - 1) * 1000)/10)}.0%%`)
} 

const buttons = []; 
machine_buttons.set('cosmos:basic_solar_panel', buttons); machine_buttons.set('cosmos:advanced_solar_panel', buttons);
buttons[ButtonSlot] = function (block, item) {
	const container = block.getComponent('minecraft:inventory').container
	let stopped = block.getComponent("minecraft:dynamic_properties").get('stopped');
	item.nameTag = StartButtonText(!stopped) // flip the button text
	block.getComponent("minecraft:dynamic_properties").set('stopped', !stopped) // flip the machine state
	container.setItem(ButtonSlot, item)
}

function get_solar_energy(solar_strength, solar_angle, current_angle, boost){
	let angles_difference = (180 - Math.abs((current_angle + 12.5) % 180 - solar_angle)) / 180;
	return Math.floor(0.01 * angles_difference ** 2 * (solar_strength * Math.abs(angles_difference) * 500) * boost);
}