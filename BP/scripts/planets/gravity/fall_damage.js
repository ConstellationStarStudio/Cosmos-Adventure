// this cancels vanilla fall damage in space and applies height-based planetary fall damage

import {
    world,
    EntityDamageCause,
    EquipmentSlot,
    GameMode
} from "@minecraft/server";
import {
    VANILLA_G_SI,
    Gravity,
    getProfileForGravitySI,
    isEntityExcludedFromGravity,
    isSpaceDimension
} from "./core.js";

// fall damage thresholds and armor math constants
const MICRO_G_THRESHOLD_SI = 0.15;
const SAFE_EFFECTIVE_FALL_HEIGHT = 3.5;
const UPWARD_TELEPORT_SPIKE_THRESHOLD = 8.0;

const POTION_JUMP_BOOST_MIN_DURATION = 2;
const POTION_SLOW_FALL_MIN_DURATION = 5;

const FEATHER_FALLING_EPF_PER_LEVEL = 3;
const MAX_EPF = 20;
const EPF_DENOMINATOR = 25;

const RESISTANCE_MAX_LEVELS = 5;
const FLOAT_FLOOR_EPSILON = 1e-9;

const ARMOR_SLOTS = Object.freeze([
    EquipmentSlot.Head,
    EquipmentSlot.Chest,
    EquipmentSlot.Legs,
    EquipmentSlot.Feet
]);

// mobs and non-living entities that never take fall damage
const FALL_IMMUNE_TYPES = new Set([
    "minecraft:chicken",
    "minecraft:cat",
    "minecraft:ocelot",
    "minecraft:iron_golem",
    "minecraft:snow_golem",
    "minecraft:blaze",
    "minecraft:ghast",
    "minecraft:happy_ghast",
    "minecraft:phantom",
    "minecraft:bat",
    "minecraft:bee",
    "minecraft:parrot",
    "minecraft:vex",
    "minecraft:allay",
    "minecraft:wither",
    "minecraft:ender_dragon",
    "minecraft:shulker",
    "minecraft:breeze",
    "minecraft:slime",
    "minecraft:magma_cube",
    "minecraft:armor_stand",
    "cosmos:parachute_chest_entity",
    "cosmos:parachest",
    "cosmos:parachute_chest_block",
    "cosmos:cargo_rocket",
    "cosmos:moon_buggy",
    "cosmos:astro_miner",
    "cosmos:player_seat",
    "cosmos:inv_ent",
    "cosmos:grapple_general",
    "cosmos:grapple_visual",
    "cosmos:fallen_meteor",
    "cosmos:hydraulic_platform",
    "cosmos:nasa_workbench",
    "cosmos:treasure_chest",
    "cosmos:dishbase"
]);

// blocks that negate all fall damage
const ZERO_FALL_DAMAGE_BLOCKS = new Set([
    "minecraft:water",
    "minecraft:flowing_water",
    "minecraft:bubble_column",
    "minecraft:web",
    "minecraft:cobweb",
    "minecraft:slime",
    "minecraft:slime_block",
    "minecraft:powder_snow",
    "minecraft:scaffolding",
    "minecraft:sweet_berry_bush",
    "minecraft:ladder",
    "minecraft:vine",
    "minecraft:twisting_vines",
    "minecraft:weeping_vines",
    "minecraft:cave_vines",
    "minecraft:cave_vines_body_with_berries",
    "minecraft:cave_vines_head_with_berries"
]);

// non-solid blocks that reset fall height when passed through
const MIDAIR_FALL_RESET_BLOCKS = new Set([
    "minecraft:water",
    "minecraft:flowing_water",
    "minecraft:bubble_column",
    "minecraft:web",
    "minecraft:cobweb",
    "minecraft:powder_snow",
    "minecraft:scaffolding",
    "minecraft:sweet_berry_bush",
    "minecraft:ladder",
    "minecraft:vine",
    "minecraft:twisting_vines",
    "minecraft:weeping_vines",
    "minecraft:cave_vines",
    "minecraft:cave_vines_body_with_berries",
    "minecraft:cave_vines_head_with_berries"
]);

// blocks that reduce fall damage by a multiplier
const REDUCED_FALL_DAMAGE_BLOCKS = Object.freeze({
    "minecraft:hay_block": 0.2,
    "minecraft:honey_block": 0.2,
    "minecraft:bed": 0.5
});

// per-entity fall height state
const fallStates = new Map();

let handlerInitialized = false;

// this checks if an entity is in space or has custom gravity
function isEntityFallManaged(entity) {
    if (!entity) return false;

    try {
        const dimId = entity.dimension?.id;
        if (isSpaceDimension(dimId)) {
            return true;
        }
    } catch {
    }

    try {
        const gravity = Gravity.of(entity);
        if (gravity) {
            if (typeof gravity.isVanilla === "boolean") {
                return !gravity.isVanilla;
            }
            if (typeof gravity.value === "number" && Number.isFinite(gravity.value)) {
                return Math.abs(gravity.value - VANILLA_G_SI) > 0.05;
            }
        }
    } catch {
    }

    return false;
}

// this checks if a gravity profile has zero fall damage
function isZeroOrMicroGProfile(profile) {
    if (!profile) return false;
    if (profile.isZeroG || profile.isMicroG) return true;
    return typeof profile.gSI === "number" && Number.isFinite(profile.gSI) && profile.gSI <= MICRO_G_THRESHOLD_SI;
}

// this resets an entity's tracked fall state in place
function resetFallState(state, y, isOnGround, dimId) {
    state.wasOnGround = isOnGround;
    state.fallStartY = y;
    state.falling = false;
    state.lastY = y;
    state.lastDimId = dimId;
}

// this safely fetches a block inside world height bounds
function safeGetBlock(dimension, bx, by, bz) {
    if (!dimension || typeof dimension.getBlock !== "function") return undefined;
    try {
        const range = dimension.heightRange;
        if (range && (by < range.min || by >= range.max)) {
            return undefined;
        }
        return dimension.getBlock({ x: bx, y: by, z: bz });
    } catch {
        return undefined;
    }
}

// this returns the fall damage multiplier for a block
function getBlockFallMultiplier(block) {
    if (!block) return 1.0;

    try {
        if (block.isWaterlogged) {
            return 0.0;
        }
        const typeId = block.typeId;
        if (typeof typeId !== "string" || typeId.length === 0) {
            return 1.0;
        }
        if (ZERO_FALL_DAMAGE_BLOCKS.has(typeId)) {
            return 0.0;
        }
        if (Object.prototype.hasOwnProperty.call(REDUCED_FALL_DAMAGE_BLOCKS, typeId)) {
            return REDUCED_FALL_DAMAGE_BLOCKS[typeId];
        }
        if (typeId.endsWith("_bed")) {
            return 0.5;
        }
    } catch {
    }

    return 1.0;
}

// this checks if a block resets fall height mid-air
function isMidAirFallResetBlock(block) {
    if (!block) return false;
    try {
        if (block.isWaterlogged) return true;
        return typeof block.typeId === "string" && MIDAIR_FALL_RESET_BLOCKS.has(block.typeId);
    } catch {
        return false;
    }
}

// this checks the block at and under the entity's feet for landing reduction
function getLandingBlockMultiplier(entity, loc) {
    const dimension = entity.dimension;
    if (!dimension) return 1.0;

    const bx = Math.floor(loc.x);
    const bz = Math.floor(loc.z);
    const feetY = Math.floor(loc.y);
    const belowY = Math.floor(loc.y - 0.2);

    const feetBlock = safeGetBlock(dimension, bx, feetY, bz);
    let mult = getBlockFallMultiplier(feetBlock);
    if (mult <= 0) return 0.0;

    if (belowY !== feetY) {
        const belowBlock = safeGetBlock(dimension, bx, belowY, bz);
        const belowMult = getBlockFallMultiplier(belowBlock);
        if (belowMult < mult) {
            mult = belowMult;
        }
    }

    return mult;
}

// this reads an enchantment level from an item
function readEnchantmentLevel(enchantable, id) {
    if (!enchantable || typeof enchantable.getEnchantment !== "function") return 0;
    try {
        const ench = enchantable.getEnchantment(id);
        if (ench && typeof ench.level === "number" && ench.level > 0) {
            return ench.level;
        }
    } catch {
        if (!id.includes(":")) {
            try {
                const ench = enchantable.getEnchantment(`minecraft:${id}`);
                if (ench && typeof ench.level === "number" && ench.level > 0) {
                    return ench.level;
                }
            } catch {
            }
        }
    }
    return 0;
}

// this adds up protection and feather falling across worn armor
function getFallProtectionEpf(entity) {
    let equippable;
    try {
        equippable = entity.getComponent?.("minecraft:equippable");
    } catch {
        return 0;
    }
    if (!equippable || typeof equippable.getEquipment !== "function") {
        return 0;
    }

    let totalEpf = 0;
    for (const slot of ARMOR_SLOTS) {
        let item;
        try {
            item = equippable.getEquipment(slot);
        } catch {
            continue;
        }
        if (!item) continue;

        let enchantable;
        try {
            enchantable = item.getComponent?.("minecraft:enchantable");
        } catch {
            continue;
        }
        if (!enchantable) continue;

        const protLevel = readEnchantmentLevel(enchantable, "protection");
        if (protLevel > 0) {
            totalEpf += protLevel;
        }

        if (slot === EquipmentSlot.Feet) {
            const ffLevel = readEnchantmentLevel(enchantable, "feather_falling");
            if (ffLevel > 0) {
                totalEpf += ffLevel * FEATHER_FALLING_EPF_PER_LEVEL;
            }
        }
    }

    return Math.min(MAX_EPF, totalEpf);
}

// this checks if an entity should skip fall damage completely
function isEntityFallImmune(entity) {
    if (isEntityExcludedFromGravity(entity)) {
        return true;
    }
    if (FALL_IMMUNE_TYPES.has(entity.typeId)) {
        return true;
    }

    // skip non-living entities without health
    let health;
    try {
        health = entity.getComponent?.("minecraft:health");
    } catch {
        return true;
    }
    if (!health) {
        return true;
    }
    if (typeof health.currentValue === "number" && health.currentValue <= 0) {
        return true;
    }

    // skip flying mobs and machine entities
    try {
        if (entity.getComponent?.("minecraft:can_fly")) {
            return true;
        }
        const typeFamily = entity.getComponent?.("minecraft:type_family");
        if (typeFamily?.hasTypeFamily?.("machine")) {
            return true;
        }
    } catch {
    }

    return false;
}

// this checks if a player is in creative or spectator mode
function isInvulnerableGameMode(entity) {
    if (entity.typeId !== "minecraft:player") return false;
    try {
        const gm = entity.getGameMode?.();
        return gm === GameMode.Creative || gm === GameMode.Spectator;
    } catch {
        return false;
    }
}

// this checks if swimming, climbing, flying, gliding, or riding resets the fall
function isInFallExemptMovementState(entity) {
    try {
        if (
            entity.isInWater ||
            entity.isSwimming ||
            entity.isClimbing ||
            Boolean(entity.isFlying) ||
            Boolean(entity.isGliding)
        ) {
            return true;
        }
        if (entity.getComponent?.("minecraft:riding")) {
            return true;
        }
    } catch {
        return true;
    }
    return false;
}

// this clears stored fall state for an entity id
export function clearFallState(entityId) {
    if (typeof entityId === "string" && entityId.length > 0) {
        fallStates.delete(entityId);
    }
}

// this cancels vanilla fall damage in space and cleans up fall state on remove or death
export function initFallDamageHandler() {
    if (handlerInitialized) return;
    handlerInitialized = true;

    world.beforeEvents.entityHurt.subscribe(
        (event) => {
            if (event.damageSource?.cause !== EntityDamageCause.fall) return;
            const hurtEntity = event.hurtEntity;
            if (!hurtEntity) return;

            if (isEntityFallManaged(hurtEntity)) {
                event.cancel = true;
            }
        },
        { allowedDamageCauses: [EntityDamageCause.fall] }
    );

    world.afterEvents.entityRemove?.subscribe((event) => {
        clearFallState(event.removedEntityId);
    });

    world.afterEvents.playerLeave?.subscribe((event) => {
        clearFallState(event.playerId);
    });

    world.afterEvents.entityDie?.subscribe((event) => {
        clearFallState(event.deadEntity?.id);
    });
}

// this calculates planetary fall damage from fall height, gravity, armor, and effects
export function computeHeightFallDamage(fallHeight, profile, entity = null, blockMult = 1.0) {
    if (typeof fallHeight !== "number" || !Number.isFinite(fallHeight) || fallHeight <= 0) {
        return 0;
    }
    if (typeof blockMult !== "number" || !Number.isFinite(blockMult) || blockMult <= 0) {
        return 0;
    }

    const resolvedProfile = profile ?? (entity ? getProfileForGravitySI(Gravity.of(entity).value) : null);
    if (!resolvedProfile || isZeroOrMicroGProfile(resolvedProfile)) {
        return 0;
    }

    const gSI = typeof resolvedProfile.gSI === "number" && Number.isFinite(resolvedProfile.gSI)
        ? resolvedProfile.gSI
        : VANILLA_G_SI;
    if (gSI <= MICRO_G_THRESHOLD_SI) {
        return 0;
    }

    // respect real slow falling potions while ignoring our 1-tick pulses
    if (entity) {
        try {
            const slowFalling = entity.getEffect?.("slow_falling");
            if (
                slowFalling &&
                typeof slowFalling.duration === "number" &&
                slowFalling.duration > POTION_SLOW_FALL_MIN_DURATION
            ) {
                return 0;
            }
        } catch {
        }
    }

    const gRatio = gSI / VANILLA_G_SI;
    const effectiveHeight = fallHeight * gRatio;

    // add jump boost bonus only for real multi-tick potions
    let potionJumpBonus = 0;
    if (entity) {
        try {
            const jumpEffect = entity.getEffect?.("jump_boost");
            if (
                jumpEffect &&
                typeof jumpEffect.amplifier === "number" &&
                jumpEffect.amplifier >= 0 &&
                typeof jumpEffect.duration === "number" &&
                jumpEffect.duration > POTION_JUMP_BOOST_MIN_DURATION
            ) {
                potionJumpBonus = (jumpEffect.amplifier + 1) * gRatio;
            }
        } catch {
        }
    }

    const safeEffectiveHeight = SAFE_EFFECTIVE_FALL_HEIGHT + potionJumpBonus;
    const excessEffectiveHeight = effectiveHeight - safeEffectiveHeight;
    if (excessEffectiveHeight <= 0) {
        return 0;
    }

    let rawDamage = Math.ceil(excessEffectiveHeight) * blockMult;
    if (rawDamage <= 0) {
        return 0;
    }

    if (entity) {
        const epf = getFallProtectionEpf(entity);
        if (epf > 0) {
            rawDamage = (rawDamage * (EPF_DENOMINATOR - Math.min(MAX_EPF, epf))) / EPF_DENOMINATOR;
        }

        try {
            const resistance = entity.getEffect?.("resistance");
            if (resistance && typeof resistance.amplifier === "number" && resistance.amplifier >= 0) {
                const remaining = Math.max(0, RESISTANCE_MAX_LEVELS - (resistance.amplifier + 1));
                rawDamage = (rawDamage * remaining) / RESISTANCE_MAX_LEVELS;
            }
        } catch {
        }
    }

    const floored = Math.floor(rawDamage + FLOAT_FLOOR_EPSILON);
    return floored >= 1 ? floored : 0;
}

// this tracks fall height and applies custom fall damage on landing
export function updateFallTracker(entity, profile) {
    if (!entity || !entity.isValid) {
        if (entity?.id) clearFallState(entity.id);
        return 0;
    }

    // skip non-living and fall-immune entities
    if (isEntityFallImmune(entity)) {
        clearFallState(entity.id);
        return 0;
    }

    let loc;
    let dimId;
    let isOnGround;
    try {
        loc = entity.location;
        dimId = entity.dimension?.id ?? "";
        isOnGround = Boolean(entity.isOnGround);
    } catch {
        clearFallState(entity.id);
        return 0;
    }

    if (!loc || !Number.isFinite(loc.y)) {
        return 0;
    }

    // skip vanilla entities where vanilla fall damage still runs
    if (!isEntityFallManaged(entity)) {
        clearFallState(entity.id);
        return 0;
    }

    const resolvedProfile = profile ?? getProfileForGravitySI(Gravity.of(entity).value);
    const id = entity.id;
    let state = fallStates.get(id);

    if (!state) {
        let exempt =
            isZeroOrMicroGProfile(resolvedProfile) ||
            isInvulnerableGameMode(entity) ||
            isInFallExemptMovementState(entity);
        if (!exempt && !isOnGround) {
            const feetBlock = safeGetBlock(
                entity.dimension,
                Math.floor(loc.x),
                Math.floor(loc.y),
                Math.floor(loc.z)
            );
            if (isMidAirFallResetBlock(feetBlock)) {
                exempt = true;
            }
        }
        state = {
            wasOnGround: isOnGround,
            fallStartY: loc.y,
            falling: !isOnGround && !exempt,
            lastY: loc.y,
            lastDimId: dimId
        };
        fallStates.set(id, state);
        return 0;
    }

    // reset fall tracking on dimension change
    if (dimId !== state.lastDimId) {
        resetFallState(state, loc.y, isOnGround, dimId);
        return 0;
    }

    // no fall height or damage in 0g or micro-g
    if (isZeroOrMicroGProfile(resolvedProfile)) {
        resetFallState(state, loc.y, isOnGround, dimId);
        return 0;
    }

    // creative and spectator players take no fall damage
    if (isInvulnerableGameMode(entity)) {
        resetFallState(state, loc.y, isOnGround, dimId);
        return 0;
    }

    // reset fall tracking when swimming, climbing, flying, gliding, or riding
    if (isInFallExemptMovementState(entity)) {
        resetFallState(state, loc.y, isOnGround, dimId);
        return 0;
    }

    // track peak height while airborne
    if (!isOnGround) {
        // reset fall height when passing through water, cobwebs, vines, or ladders
        const feetBlock = safeGetBlock(
            entity.dimension,
            Math.floor(loc.x),
            Math.floor(loc.y),
            Math.floor(loc.z)
        );
        if (isMidAirFallResetBlock(feetBlock)) {
            resetFallState(state, loc.y, false, dimId);
            return 0;
        }

        if (state.wasOnGround) {
            // just left the ground
            state.fallStartY = Math.max(state.lastY, loc.y);
            state.falling = true;
        } else if (loc.y - state.lastY > UPWARD_TELEPORT_SPIKE_THRESHOLD) {
            // ignore sudden upward teleport spikes
            state.fallStartY = loc.y;
            state.falling = true;
        } else if (!state.falling) {
            state.fallStartY = loc.y;
            state.falling = true;
        } else if (loc.y > state.fallStartY) {
            // keep the highest point of the fall
            state.fallStartY = loc.y;
        }

        state.wasOnGround = false;
        state.lastY = loc.y;
        state.lastDimId = dimId;
        return 0;
    }

    // apply fall damage when touching down
    if (!state.wasOnGround && isOnGround) {
        const fallHeight = state.falling ? Math.max(0, state.fallStartY - loc.y) : 0;
        resetFallState(state, loc.y, true, dimId);

        if (fallHeight <= 0) {
            return 0;
        }

        const landingMultiplier = getLandingBlockMultiplier(entity, loc);
        if (landingMultiplier <= 0) {
            return 0;
        }

        const dmg = computeHeightFallDamage(fallHeight, resolvedProfile, entity, landingMultiplier);
        if (dmg >= 1) {
            try {
                // use override damage since armor, resistance, and landing blocks are already factored in
                entity.applyDamage(dmg, { cause: EntityDamageCause.override });
                return dmg;
            } catch {
                return 0;
            }
        }
        return 0;
    }

    // stay synced while on the ground
    resetFallState(state, loc.y, true, dimId);
    return 0;
}
