// this wires together player physics, entity physics, and fall damage for planetary gravity

import { world, system } from "@minecraft/server";
import {
    EFFECT_DURATION_TICKS,
    SPACE_DIMENSIONS,
    Gravity,
    getProfileForGravitySI,
    isEntityExcludedFromGravity
} from "./gravity/core.js";
import {
    tickPlayerPhysics,
    clearPlayerPhysicsState,
    disableZeroGPhysics
} from "./gravity/player_physics.js";
import {
    initEntityTracking,
    refreshSpaceEntities,
    getTrackedEntities,
    tickEntityPhysics
} from "./gravity/entity_physics.js";
import {
    initFallDamageHandler,
    computeHeightFallDamage,
    updateFallTracker,
    clearFallState
} from "./gravity/fall_damage.js";

export {
    Gravity,
    getProfileForGravitySI,
    computeHeightFallDamage,
    EFFECT_DURATION_TICKS,
    SPACE_DIMENSIONS
};

const ENTITY_REFRESH_INTERVAL_TICKS = 20;

let systemInitialized = false;

// this hooks up fall damage, entity tracking, and player cleanup events
export function initGravitySystem() {
    if (systemInitialized) return;
    systemInitialized = true;

    initFallDamageHandler();
    initEntityTracking();

    world.afterEvents.playerLeave.subscribe((event) => {
        const playerId = event?.playerId;
        if (!playerId) return;
        clearPlayerPhysicsState(playerId, true);
        clearFallState(playerId);
    });

    world.afterEvents.playerSpawn.subscribe((event) => {
        const player = event?.player;
        if (!player || !player.isValid) return;
        try {
            const profile = getProfileForGravitySI(Gravity.of(player).value);
            if (!profile.isZeroG && !profile.effects?.zeroG) {
                disableZeroGPhysics(player, true);
            }
        } catch {
        }
    });

    world.afterEvents.playerDimensionChange.subscribe((event) => {
        const player = event?.player;
        if (!player) return;
        try {
            const playerId = player.id;
            if (!playerId) return;
            disableZeroGPhysics(player, true);
            clearPlayerPhysicsState(playerId);
            clearFallState(playerId);
        } catch {
        }
    });
}

// this updates gravity and fall tracking for all players and tracked entities each tick
export function tickGravitySystem() {
    if (!systemInitialized) {
        initGravitySystem();
    }

    if (system.currentTick % ENTITY_REFRESH_INTERVAL_TICKS === 0) {
        refreshSpaceEntities();
    }

    // update players
    let players;
    try {
        players = world.getAllPlayers();
    } catch {
        players = [];
    }

    for (const player of players) {
        if (!player || !player.isValid) continue;
        try {
            const gravity = Gravity.of(player);
            const g = gravity.value;
            const profile = getProfileForGravitySI(g);

            // update fall height tracking for every player
            updateFallTracker(player, profile);

            if (!profile.isVanilla && !isEntityExcludedFromGravity(player)) {
                tickPlayerPhysics(player, profile);
            } else {
                disableZeroGPhysics(player);
                clearPlayerPhysicsState(player.id);
            }
        } catch {
        }
    }

    // update tracked non-player entities
    for (const entity of getTrackedEntities()) {
        if (!entity || !entity.isValid) continue;
        try {
            const gravity = Gravity.of(entity);
            const g = gravity.value;
            const profile = getProfileForGravitySI(g);

            // update fall tracking for living mobs
            updateFallTracker(entity, profile);

            if (!profile.isVanilla) {
                tickEntityPhysics(entity, profile);
            }
        } catch {
        }
    }
}

// this runs the gravity tick from the main world cycle
export function player_gravity() {
    tickGravitySystem();
}

// start gravity hooks on load
initGravitySystem();
