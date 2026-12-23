import { world, system } from "@minecraft/server";
import { coords_loop } from "../planets/GalacticraftPlanets.js";
import { getPlanetByLocation } from "../api/utils.js";
import { spawn_footprint } from "../planets/events/footprint.js";
import { throw_meteors } from "../planets/events/meteor_event.js";
import { dungeon_finder_loop } from "./items/dungeon_finder.js";
import { oxygen_spending, is_entity_in_a_bubble } from "../api/player/oxygen.js";
import { launch_to_earth } from "../planets/dimensions/Overworld.js";
import { player_gravity } from "../planets/gravity.js";
import AllPlanets from "../planets/AllPlanets.js";

function remove_space_tags(player){
    player.removeTag("oxygen_hunger");
    player.removeTag("in_space");
    player.removeTag("ableToOxygen");
}

function is_not_space(dimension_id) {
    return dimension_id != "cosmos:space_stations" && dimension_id != "minecraft:the_end"
}

//the main player cycle
world.afterEvents.worldLoad.subscribe(() => {
    system.runInterval(() => {
        const currentTick = system.currentTick
        
        for (const player of world.getAllPlayers()) {
            const tags = player.getTags()
            const planet = player.getPlanet()
            // manage oxygen
            if (currentTick % 20 == 0 && tags.includes("ableToOxygen") && !tags.includes("oxygen_hunger") && (player.getGameMode() == "Survival" || player.getGameMode() == "Adventure") && !is_entity_in_a_bubble(player)) oxygen_spending(player)
            // manage meteors falling on the moon
            if (tags.includes("in_space") && planet?.type == "moon") throw_meteors(player)
            // manage dungeon finder
            dungeon_finder_loop(player)
            // manage coordinates
            if (world.gameRules.showCoordinates) coords_loop(player)
            // manage footprints in the moon
            if(currentTick % 10 == 0 && tags.includes("in_space") && !player.getComponent("minecraft:riding")) spawn_footprint(player, player.location)
            // send the player back to earth if they fall off a space station
            if(currentTick % 10 == 0 && planet?.type == "stations" && player.location.y < 10) launch_to_earth(player, {type: "overworld"}, false)
        }
        //manage gravity
        player_gravity();
    });
});

// removes space tags and sets standard permissions to default
world.afterEvents.playerSpawn.subscribe(({player}) => {
    if (is_not_space(player.dimension.id)) remove_space_tags(player)
    
    player.removeTag("gravity_falling")
    player.removeTag("oxygen_hunger")
    player.setDynamicProperty("in_celestial_selector")

    const permissions = player.inputPermissions

    permissions.setPermissionCategory(6, true)
    permissions.setPermissionCategory(7, true)
    permissions.setPermissionCategory(8, true)
})

world.afterEvents.playerDimensionChange.subscribe((data) => {
    if(!is_not_space(data.toDimension.id)) {
        if(!getPlanetByLocation(AllPlanets, data.toLocation)) return;
        data.player.addTag("in_space");
        data.player.addTag("ableToOxygen");
    }
    if(!is_not_space(data.fromDimension.id)) {
        data.player.runCommand("fog @s remove mars")
        remove_space_tags(data.player);
        data.player.removeTag("gravity_falling")
    }
});
