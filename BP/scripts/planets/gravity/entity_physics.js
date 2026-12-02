// this tracks non-player entities in space and handles planetary gravity, 0g hover, and projectiles

import { world, system } from "@minecraft/server";
import {
    EFFECT_DURATION_TICKS,
    G0,
    D0,
    GROUND_SAFE_IMPULSE,
    Gravity,
    getEntityPhysicsSpec,
    isEntityExcludedFromGravity,
    isSpaceDimension
} from "./core.js";

// gravity and 0g damping tuning constants
const EARTH_G_SI = 9.81;
const EARTH_G_EPSILON = 0.05;
const DRAG_EPSILON = 0.001;
const STATIONARY_VY_EPSILON = 0.005;

const SLOW_FALLING_G = 0.01;
const SLOW_FALLING_STEP = SLOW_FALLING_G * D0;
const ZERO_G_HOVER_DAMP_GAIN = 0.20;
const ZERO_G_MAX_MICRO_IMPULSE = GROUND_SAFE_IMPULSE * 0.75;
const LOW_G_MOB_EFFECT_THRESHOLD_SI = 4.5;
const LUNAR_SLOW_FALL_THRESHOLD_SI = 2.0;

const ZERO_G_PASSIVE_DAMPING = 0.06;
const ZERO_G_EXCESS_DAMPING = 0.18;
const ZERO_G_RELEASE_IMPULSE = 0.035;
const ZERO_G_RELEASE_MAX_AGE_TICKS = 2;

const LOADED_ENTITY_SPAWN_TICK = -1000;

const BASE_PROJ_G_PROP = "cosmos:base_proj_g";
const BASE_PROJ_INERTIA_PROP = "cosmos:base_proj_inertia";
const DEFAULT_PROJECTILE_G = 0.05;

// stationary machine, seat, and grapple entities that stay locked in place
const STATIC_NO_GRAVITY_TYPES = new Set([
    "cosmos:parachest",
    "cosmos:inv_ent",
    "cosmos:player_seat",
    "cosmos:astro_miner",
    "cosmos:astro_miner_base",
    "cosmos:cargo_rocket",
    "cosmos:gengrapple",
    "cosmos:vgrapple",
    "cosmos:dishbase",
    "cosmos:nasa_workbench",
    "cosmos:treasure_chest",
    "cosmos:hydraulic_platform"
]);

// items, vehicles, and physics objects handled with direct impulses
const NON_LIVING_PHYSICS_TYPES = new Set([
    "minecraft:item",
    "minecraft:xp_orb",
    "minecraft:tnt",
    "minecraft:falling_block",
    "minecraft:boat",
    "minecraft:chest_boat",
    "minecraft:minecart",
    "minecraft:chest_minecart",
    "minecraft:hopper_minecart",
    "minecraft:tnt_minecart",
    "minecraft:command_block_minecart",
    "cosmos:parachute_chest_entity",
    "cosmos:moon_buggy"
]);

// dropped items and xp orbs that get a small lift into 0g float on spawn
const ZERO_G_RELEASE_TYPES = new Set([
    "minecraft:item",
    "minecraft:xp_orb"
]);

// fallback gravity and drag specs for common entities
const FALLBACK_ENTITY_SPECS = Object.freeze({
    "minecraft:item": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.25 }),
    "minecraft:xp_orb": Object.freeze({ g0: 0.03, d0: 0.98, maxZeroGSpeed: 0.25 }),
    "minecraft:tnt": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.4 }),
    "minecraft:falling_block": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.4 }),
    "minecraft:boat": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "minecraft:chest_boat": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "minecraft:minecart": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "minecraft:chest_minecart": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "minecraft:hopper_minecart": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "minecraft:tnt_minecart": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "minecraft:command_block_minecart": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "minecraft:chicken": Object.freeze({ g0: 0.032, d0: 0.98, maxZeroGSpeed: 0.35 }),
    "cosmos:parachute_chest_entity": Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.25 }),
    "cosmos:moon_buggy": Object.freeze({ g0: 0.08, d0: 0.98, maxZeroGSpeed: 0.4 })
});

// tracked non-player entities and their temp metadata
const trackedEntities = new Map();
const entityMeta = new Map();

let trackingInitialized = false;
let lastRefreshTick = -1;

// this clamps a value between min and max
function clamp(val, min, max) {
    return val < min ? min : (val > max ? max : val);
}

// this safely grabs an entity component
function safeGetComponent(entity, componentId) {
    try {
        return entity.getComponent(componentId);
    } catch {
        return undefined;
    }
}

// this checks if an entity is a fixed machine or rocket part that ignores gravity
function isStationaryNoGravityEntity(entity) {
    if (STATIC_NO_GRAVITY_TYPES.has(entity.typeId)) return true;
    const family = safeGetComponent(entity, "minecraft:type_family");
    if (family && typeof family.hasTypeFamily === "function") {
        try {
            if (family.hasTypeFamily("machine") || family.hasTypeFamily("rocket")) {
                return true;
            }
        } catch {
            return false;
        }
    }
    return false;
}

// this checks if an entity is excluded from gravity
function safeIsExcluded(entity) {
    try {
        if (isEntityExcludedFromGravity(entity)) return true;
        return isStationaryNoGravityEntity(entity);
    } catch {
        return true;
    }
}

// this checks if an entity belongs in the space gravity tracker
function shouldTrackEntity(entity) {
    if (!entity) return false;
    try {
        if (!entity.isValid) return false;
        if (entity.typeId === "minecraft:player") return false;
        const inSpace = isSpaceDimension(entity.dimension.id);
        if (!inSpace && Gravity.of(entity).isVanilla) return false;
        if (safeIsExcluded(entity)) return false;
        return true;
    } catch {
        return false;
    }
}

// this adds or refreshes an entity in the tracker
function trackEntity(entity, spawnTick) {
    if (!shouldTrackEntity(entity)) return;
    let id;
    try {
        id = entity.id;
    } catch {
        return;
    }
    if (!id) return;

    if (!trackedEntities.has(id)) {
        trackedEntities.set(id, entity);
        entityMeta.set(id, {
            spawnTick,
            zeroGReleased: false
        });
    } else {
        trackedEntities.set(id, entity);
    }
}

// this removes an entity and its metadata from the tracker
function untrackEntityById(id) {
    trackedEntities.delete(id);
    entityMeta.delete(id);
}

// this gets or makes temp metadata for an entity
function getOrCreateMeta(entity) {
    const id = entity.id;
    let meta = entityMeta.get(id);
    if (!meta) {
        meta = {
            spawnTick: LOADED_ENTITY_SPAWN_TICK,
            zeroGReleased: false
        };
        if (trackedEntities.has(id)) {
            entityMeta.set(id, meta);
        }
    }
    return meta;
}

// this manually registers an entity with custom gravity into the tracker
export function trackEntityForGravity(entity) {
    let tick = LOADED_ENTITY_SPAWN_TICK;
    try {
        tick = system.currentTick;
    } catch {
        tick = LOADED_ENTITY_SPAWN_TICK;
    }
    trackEntity(entity, tick);
}

// this hooks entity spawn, load, remove, and death events to keep tracking updated
export function initEntityTracking() {
    if (trackingInitialized) return;
    trackingInitialized = true;

    world.afterEvents.entitySpawn.subscribe((event) => {
        const entity = event?.entity;
        if (!entity) return;
        trackEntity(entity, system.currentTick);
    });

    world.afterEvents.entityLoad.subscribe((event) => {
        const entity = event?.entity;
        if (!entity) return;
        trackEntity(entity, LOADED_ENTITY_SPAWN_TICK);
    });

    world.afterEvents.entityRemove.subscribe((event) => {
        const id = event?.removedEntityId;
        if (id !== undefined) {
            untrackEntityById(id);
        }
    });

    world.afterEvents.entityDie.subscribe((event) => {
        const deadEntity = event?.deadEntity;
        if (!deadEntity) return;
        try {
            untrackEntityById(deadEntity.id);
        } catch {
        }
    });

    world.afterEvents.worldLoad?.subscribe(() => {
        refreshSpaceEntities(true);
    });

    // run a delayed initial sweep once the world tick loop is up
    try {
        system.run(() => {
            refreshSpaceEntities(true);
        });
    } catch {
    }
}

// this prunes stale entities and scans occupied space dimensions for any we missed
export function refreshSpaceEntities(force = false, players = undefined) {
    let currentTick = -1;
    try {
        currentTick = system.currentTick;
    } catch {
        currentTick = -1;
    }
    if (!force && currentTick >= 0 && lastRefreshTick === currentTick) {
        return;
    }
    if (currentTick >= 0) {
        lastRefreshTick = currentTick;
    }

    // drop stale or excluded entities first
    for (const [id, entity] of trackedEntities) {
        if (!shouldTrackEntity(entity)) {
            untrackEntityById(id);
        }
    }

    // find space dimensions that currently have players
    let activeSpaceDims;
    try {
        const allPlayers = Array.isArray(players) ? players : world.getAllPlayers();
        if (!allPlayers || allPlayers.length === 0) return;
        activeSpaceDims = new Set();
        for (let i = 0; i < allPlayers.length; i++) {
            const player = allPlayers[i];
            if (!player || !player.isValid) continue;
            const dimId = player.dimension?.id;
            if (dimId && (isSpaceDimension(dimId) || Boolean(player.getPlanet?.()))) {
                activeSpaceDims.add(dimId);
            }
        }
    } catch {
        return;
    }

    if (activeSpaceDims.size === 0) return;

    // scan occupied space dimensions for non-player entities
    for (const dimId of activeSpaceDims) {
        let dimension;
        try {
            dimension = world.getDimension(dimId);
        } catch {
            continue;
        }
        if (!dimension) continue;

        let entities;
        try {
            entities = dimension.getEntities({ excludeTypes: ["minecraft:player"] });
        } catch {
            continue;
        }

        for (const entity of entities) {
            trackEntity(entity, LOADED_ENTITY_SPAWN_TICK);
        }
    }
}

// this yields valid tracked entities and cleans up stale ones as it goes
export function* getTrackedEntities() {
    for (const [id, entity] of trackedEntities) {
        if (!shouldTrackEntity(entity)) {
            untrackEntityById(id);
            continue;
        }
        yield entity;
    }
}

// this resolves native gravity, drag, and 0g speed cap for an entity
function resolveEntitySpec(entity) {
    const typeId = entity.typeId;
    const fallback = FALLBACK_ENTITY_SPECS[typeId] ?? {
        g0: G0,
        d0: D0,
        maxZeroGSpeed: 0.5
    };

    let rawSpec;
    try {
        rawSpec = getEntityPhysicsSpec(typeId);
    } catch {
        rawSpec = undefined;
    }

    if (rawSpec && typeof rawSpec === "object") {
        return {
            g0: typeof rawSpec.g0 === "number" && Number.isFinite(rawSpec.g0)
                ? rawSpec.g0
                : fallback.g0,
            d0: typeof rawSpec.d0 === "number" && Number.isFinite(rawSpec.d0)
                ? rawSpec.d0
                : fallback.d0,
            maxZeroGSpeed: typeof rawSpec.maxZeroGSpeed === "number" && Number.isFinite(rawSpec.maxZeroGSpeed)
                ? rawSpec.maxZeroGSpeed
                : fallback.maxZeroGSpeed
        };
    }

    return fallback;
}

// this normalizes a gravity profile into ratios and flags
function resolveProfileMetrics(profile) {
    let gSI;
    if (typeof profile?.gSI === "number" && Number.isFinite(profile.gSI)) {
        gSI = Math.max(0, profile.gSI);
    } else if (typeof profile?.g === "number" && Number.isFinite(profile.g)) {
        gSI = Math.max(0, (profile.g / G0) * EARTH_G_SI);
    } else {
        gSI = EARTH_G_SI;
    }

    const ratio = gSI / EARTH_G_SI;
    const isZeroG = Boolean(profile?.isZeroG) || gSI <= 0.001;
    const isMicroG = !isZeroG && (Boolean(profile?.isMicroG) || gSI <= 0.15);
    const isVanilla = Boolean(profile?.isVanilla) || (
        !isZeroG &&
        !isMicroG &&
        Math.abs(gSI - EARTH_G_SI) < EARTH_G_EPSILON
    );
    const drag = (typeof profile?.drag === "number" && Number.isFinite(profile.drag))
        ? profile.drag
        : D0;
    const terminal = (typeof profile?.terminal === "number" && Number.isFinite(profile.terminal) && profile.terminal > 0)
        ? profile.terminal
        : 3.92;

    return { gSI, ratio, isZeroG, isMicroG, isVanilla, drag, terminal };
}

// this applies a 1-tick particle-free effect safely
function safeAddEffect(entity, effectType, amplifier = 0) {
    try {
        const clampedAmp = Math.max(0, Math.min(255, Math.floor(amplifier)));
        return entity.addEffect(effectType, EFFECT_DURATION_TICKS, {
            amplifier: clampedAmp,
            showParticles: false
        });
    } catch {
        return undefined;
    }
}

// this safely reads an effect on an entity
function safeGetEffect(entity, effectType) {
    try {
        return entity.getEffect(effectType);
    } catch {
        return undefined;
    }
}

// this applies a vertical impulse safely
function safeApplyVerticalImpulse(entity, dy) {
    if (!Number.isFinite(dy) || Math.abs(dy) < 1e-7) return false;
    try {
        entity.applyImpulse({ x: 0, y: dy, z: 0 });
        return true;
    } catch {
        return false;
    }
}

// this raycasts straight down to find distance to the ground
function getGroundDistanceBelow(entity, maxDistance) {
    if (!Number.isFinite(maxDistance) || maxDistance <= 0) return undefined;
    try {
        const dimension = entity.dimension;
        const loc = entity.location;
        const range = dimension.heightRange;
        if (loc.y < range.min || loc.y >= range.max) return undefined;

        const hit = dimension.getBlockFromRay(
            loc,
            { x: 0, y: -1, z: 0 },
            {
                maxDistance,
                includeLiquidBlocks: false,
                includePassableBlocks: false
            }
        );
        if (!hit || !hit.block) return undefined;

        const surfaceY = hit.block.location.y + (hit.faceLocation?.y ?? 1);
        const distance = loc.y - surfaceY;
        return distance >= 0 ? distance : 0;
    } catch {
        return undefined;
    }
}

// this checks if a parachute chest is already running its own slow falling script
function hasActiveScriptedParachute(entity) {
    if (entity.typeId !== "cosmos:parachute_chest_entity") return false;
    try {
        const sf = entity.getEffect("slow_falling");
        return Boolean(sf && sf.duration > EFFECT_DURATION_TICKS);
    } catch {
        return false;
    }
}

// this scales projectile gravity and air drag to match the planet
function tickProjectilePhysics(entity, projComp, metrics) {
    const meta = getOrCreateMeta(entity);

    // cache original projectile gravity before scaling
    let baseG;
    try {
        baseG = entity.getDynamicProperty(BASE_PROJ_G_PROP);
    } catch {
        baseG = undefined;
    }
    if (typeof baseG !== "number" || !Number.isFinite(baseG)) {
        if (typeof meta.baseProjG === "number" && Number.isFinite(meta.baseProjG)) {
            baseG = meta.baseProjG;
        } else {
            const currentG = typeof projComp.gravity === "number" && Number.isFinite(projComp.gravity)
                ? projComp.gravity
                : DEFAULT_PROJECTILE_G;
            baseG = currentG;
        }
        meta.baseProjG = baseG;
        try {
            entity.setDynamicProperty(BASE_PROJ_G_PROP, baseG);
        } catch {
        }
    } else {
        meta.baseProjG = baseG;
    }

    const targetG = metrics.isZeroG ? 0 : Math.max(0, baseG * metrics.ratio);
    try {
        if (typeof projComp.gravity === "number" && Math.abs(projComp.gravity - targetG) > 1e-6) {
            projComp.gravity = targetG;
        }
    } catch {
    }

    // scale air inertia for vacuum or thick atmospheres
    let currentInertia;
    try {
        currentInertia = projComp.airInertia;
    } catch {
        return;
    }
    if (typeof currentInertia !== "number" || !Number.isFinite(currentInertia)) return;

    let baseInertia;
    try {
        baseInertia = entity.getDynamicProperty(BASE_PROJ_INERTIA_PROP);
    } catch {
        baseInertia = undefined;
    }
    if (typeof baseInertia !== "number" || !Number.isFinite(baseInertia)) {
        baseInertia = typeof meta.baseProjInertia === "number" && Number.isFinite(meta.baseProjInertia)
            ? meta.baseProjInertia
            : currentInertia;
        meta.baseProjInertia = baseInertia;
        try {
            entity.setDynamicProperty(BASE_PROJ_INERTIA_PROP, baseInertia);
        } catch {
        }
    } else {
        meta.baseProjInertia = baseInertia;
    }

    let targetInertia;
    if (metrics.isZeroG || metrics.isMicroG) {
        targetInertia = 1.0;
    } else if (metrics.drag < D0) {
        // thicker air like venus adds drag
        targetInertia = Math.max(0.85, Math.min(1.0, baseInertia * (metrics.drag / D0)));
    } else {
        // thin air or vacuum lets projectiles keep speed
        const dragBlend = (metrics.drag - D0) / (1.0 - D0);
        const vacuumBlend = Math.max(0, Math.min(1, Math.max(dragBlend, 1.0 - metrics.ratio)));
        targetInertia = Math.min(1.0, baseInertia + (1.0 - baseInertia) * vacuumBlend);
    }

    try {
        if (Math.abs(currentInertia - targetInertia) > 1e-5) {
            projComp.airInertia = targetInertia;
        }
    } catch {
    }
}

// this calculates counter-gravity lift for airborne entities in low gravity
function computeLowGCounterImpulse(vy, spec, metrics) {
    if (spec.g0 <= 0) return 0;

    const targetG = spec.g0 * metrics.ratio;
    const maxCounterImpulse = spec.g0 * spec.d0;
    let dy = (spec.g0 - targetG) * spec.d0;

    // add extra upward drag in thick atmospheres
    if (metrics.drag < spec.d0 && vy < 0) {
        dy += (metrics.drag - spec.d0) * (vy - spec.g0);
    }

    // cap impulse so it never overpowers native gravity
    const maxAllowed = metrics.drag < spec.d0
        ? Math.max(maxCounterImpulse, -(vy - spec.g0) * spec.d0)
        : maxCounterImpulse;

    dy = Math.max(0, Math.min(dy, maxAllowed));

    // cap fall speed at planetary terminal velocity
    const predictedVy = (vy - spec.g0) * spec.d0 + dy;
    if (predictedVy < -metrics.terminal) {
        dy += -metrics.terminal - predictedVy;
    }

    // make sure a falling entity never flips upward
    if (vy < 0) {
        const finalPredictedVy = (vy - spec.g0) * spec.d0 + dy;
        if (finalPredictedVy > 0) {
            dy = Math.max(0, -(vy - spec.g0) * spec.d0);
        }
    }

    return dy;
}

// this cancels gravity and damps vertical drift so objects float in 0g
function applyZeroGCounterImpulse(entity, vel, spec) {
    if (spec.g0 <= 0) return;

    let dy = spec.g0;
    const maxSpeed = Math.max(0.01, spec.maxZeroGSpeed);
    const absVy = Math.abs(vel.y);

    if (absVy > maxSpeed) {
        // brake harder if moving faster than the 0g speed cap
        dy -= vel.y * ZERO_G_EXCESS_DAMPING;
    } else if (absVy > 1e-6) {
        // gently slow down tossed items until they hover
        dy -= vel.y * ZERO_G_PASSIVE_DAMPING;
    }

    safeApplyVerticalImpulse(entity, dy);
}

// this runs 0g and low-g impulse physics for items, vehicles, and falling blocks
function tickNonLivingPhysics(entity, vel, isOnGround, spec, metrics) {
    if (spec.g0 <= 0) return;
    if (hasActiveScriptedParachute(entity)) return;

    const isStationaryOnGround = isOnGround && Math.abs(vel.y) < STATIONARY_VY_EPSILON;

    if (metrics.isZeroG) {
        if (isStationaryOnGround) {
            // pop newly dropped items lightly off the floor into 0g float
            const meta = getOrCreateMeta(entity);
            const ageTicks = system.currentTick - meta.spawnTick;
            if (
                !meta.zeroGReleased &&
                ageTicks >= 0 &&
                ageTicks <= ZERO_G_RELEASE_MAX_AGE_TICKS &&
                ZERO_G_RELEASE_TYPES.has(entity.typeId)
            ) {
                meta.zeroGReleased = true;
                safeApplyVerticalImpulse(entity, spec.g0 * spec.d0 + ZERO_G_RELEASE_IMPULSE);
            }
            return;
        }

        applyZeroGCounterImpulse(entity, vel, spec);
        return;
    }

    // skip resting objects in low gravity
    if (isStationaryOnGround) return;

    const dy = computeLowGCounterImpulse(vel.y, spec, metrics);
    safeApplyVerticalImpulse(entity, dy);
}

// this picks the jump boost level for mobs in low gravity
function resolveMobJumpBoostAmplifier(profile, metrics) {
    if (metrics.isZeroG || metrics.gSI > LOW_G_MOB_EFFECT_THRESHOLD_SI) return -1;

    const solvedAmp = profile?.effects?.jumpBoostAmp;
    const baseAmp = typeof solvedAmp === "number" && Number.isFinite(solvedAmp) && solvedAmp >= 0
        ? Math.floor(solvedAmp)
        : 0;

    if (metrics.isMicroG) return Math.min(3, Math.max(baseAmp, 3));
    if (metrics.gSI <= LUNAR_SLOW_FALL_THRESHOLD_SI) return Math.min(3, Math.max(baseAmp, 2));
    return Math.min(2, Math.max(baseAmp, 1));
}

// this lifts mobs in low gravity and holds them still in 0g
function tickLivingMobPhysics(entity, vel, isOnGround, spec, profile, metrics) {
    if (spec.g0 <= 0) return;

    const isStationaryOnGround = isOnGround && Math.abs(vel.y) < STATIONARY_VY_EPSILON;

    // hover airborne mobs smoothly in 0g using 1-tick slow falling and micro damping
    if (metrics.isZeroG) {
        if (isStationaryOnGround) {
            return;
        }

        const hoverEffect = safeAddEffect(entity, "slow_falling", 0);
        const hasSlowFalling = Boolean(hoverEffect || safeGetEffect(entity, "slow_falling"));
        if (!hasSlowFalling) {
            applyZeroGCounterImpulse(entity, vel, spec);
            return;
        }

        const vy = vel.y;
        if (vy <= 0) {
            const imp = clamp(SLOW_FALLING_STEP - ZERO_G_HOVER_DAMP_GAIN * vy, 0, ZERO_G_MAX_MICRO_IMPULSE);
            safeApplyVerticalImpulse(entity, imp);
        } else if (vy < spec.g0) {
            const brakeImp = clamp(spec.g0 * spec.d0 - spec.d0 * vy, 0, ZERO_G_MAX_MICRO_IMPULSE);
            safeApplyVerticalImpulse(entity, brakeImp);
        }
        return;
    }

    // give grounded mobs jump boost in low gravity
    const jumpBoostAmp = resolveMobJumpBoostAmplifier(profile, metrics);
    if (isOnGround && jumpBoostAmp >= 0) {
        safeAddEffect(entity, "jump_boost", jumpBoostAmp);
    }

    if (isStationaryOnGround) return;

    // use 1-tick slow falling for falling mobs in lunar or micro gravity
    if (metrics.gSI <= LUNAR_SLOW_FALL_THRESHOLD_SI && vel.y < -0.02) {
        const sfEffect = safeAddEffect(entity, "slow_falling", 0);
        if (sfEffect || safeGetEffect(entity, "slow_falling")) {
            // add only the leftover counter-gravity in micro-g so slow falling does not double up
            if (metrics.isMicroG) {
                const effectiveBaseG = Math.min(SLOW_FALLING_G, spec.g0);
                const targetG = spec.g0 * metrics.ratio;
                const residualDy = Math.max(0, (effectiveBaseG - targetG) * spec.d0);
                if (residualDy > 0) {
                    safeApplyVerticalImpulse(entity, Math.min(residualDy, effectiveBaseG * spec.d0));
                }
            }
            return;
        }
    }

    // cushion falls right before hitting the ground in low gravity
    if (vel.y < -0.15 && metrics.gSI <= LOW_G_MOB_EFFECT_THRESHOLD_SI) {
        const maxDistance = Math.max(1, Math.ceil(-vel.y * 3));
        const groundDist = getGroundDistanceBelow(entity, maxDistance);
        if (groundDist !== undefined && groundDist < -vel.y * 2.5) {
            const cushionEffect = safeAddEffect(entity, "slow_falling", 0);
            if (cushionEffect || safeGetEffect(entity, "slow_falling")) {
                return;
            }
        }
    }

    // apply counter-gravity impulse during upward arcs and normal low-g falls
    const dy = computeLowGCounterImpulse(vel.y, spec, metrics);
    safeApplyVerticalImpulse(entity, dy);
}

// this skips entities that are invalid, swimming, flying, riding, or excluded
function shouldSkipPhysicsTick(entity) {
    if (!entity) return true;
    try {
        if (!entity.isValid) return true;
        if (entity.typeId === "minecraft:player") return true;
        if (entity.knockback) return true;
        if (safeIsExcluded(entity)) return true;
        if (entity.isInWater || entity.isSwimming) return true;
        if (safeGetComponent(entity, "minecraft:can_fly") !== undefined) return true;
        if (safeGetComponent(entity, "minecraft:riding") !== undefined) return true;
        return false;
    } catch {
        return true;
    }
}

// this runs one tick of gravity physics for a non-player entity
export function tickEntityPhysics(entity, profile) {
    if (!profile) return;
    if (shouldSkipPhysicsTick(entity)) return;

    const metrics = resolveProfileMetrics(profile);

    // skip earth gravity with normal drag
    if (metrics.isVanilla && Math.abs(metrics.drag - D0) < DRAG_EPSILON) {
        return;
    }

    // scale projectiles via their projectile component
    const projComp = safeGetComponent(entity, "minecraft:projectile");
    if (projComp !== undefined) {
        tickProjectilePhysics(entity, projComp, metrics);
        return;
    }

    let vel;
    let isOnGround;
    try {
        vel = entity.getVelocity();
        isOnGround = Boolean(entity.isOnGround);
    } catch {
        return;
    }
    if (!vel || !Number.isFinite(vel.y)) return;

    const spec = resolveEntitySpec(entity);

    // handle items and physics objects before health checks
    if (NON_LIVING_PHYSICS_TYPES.has(entity.typeId)) {
        tickNonLivingPhysics(entity, vel, isOnGround, spec, metrics);
        return;
    }

    const healthComp = safeGetComponent(entity, "minecraft:health");
    if (healthComp !== undefined) {
        tickLivingMobPhysics(entity, vel, isOnGround, spec, profile, metrics);
    } else {
        tickNonLivingPhysics(entity, vel, isOnGround, spec, metrics);
    }
}
