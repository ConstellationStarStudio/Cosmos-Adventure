// this handles player low-g, micro-g, high-g, and native has_gravity:false 0g movement

import { system, InputButton, ButtonState } from "@minecraft/server";
import {
    EFFECT_DURATION_TICKS,
    G0,
    D0,
    siToEngineG
} from "./core.js";

// tuning constants for 0g, micro-g, jump lift, and high-g
const SLOW_FALLING_G = 0.01;

const ZERO_G_ENABLE_EVENT = "cosmos:enable_zero_g";
const ZERO_G_DISABLE_EVENT = "cosmos:disable_zero_g";
const ZERO_G_ASCENT_VY = 0.16;
const ZERO_G_DESCENT_VY = -0.16;
const ZERO_G_STOP_EPSILON = 0.008;
const ZERO_G_CRUISE_TOLERANCE = 0.025;
const ZERO_G_SYNC_COOLDOWN_TICKS = 4;
const ZERO_G_STALL_RETRY_TICKS = 6;
const ZERO_G_STALL_DY_EPSILON = 0.003;
const ZERO_G_STALL_MOVE_SQ = 0.0064;
const ZERO_G_MAX_STEP_IMPULSE = 0.35;
const ZERO_G_FALLBACK_HOVER_VY = -0.002;

const MICRO_G_MIN_DRIFT_SPEED = 0.03;
const MICRO_G_MAX_DRIFT_SPEED = 0.08;
const MICRO_G_MAX_MICRO_IMPULSE = 0.025;

const TAKEOFF_VY_THRESHOLD = 0.05;
const LIFT_CANCEL_VY_THRESHOLD = -0.05;
const CEILING_STALL_MIN_TICKS = 2;
const CEILING_STALL_DY_EPSILON = 0.005;
const CEILING_STALL_VY_EPSILON = 0.02;

const HIGH_G_MAX_DOWN_IMPULSE = 0.12;

// per-player movement state
const playerStates = new Map();
const zeroGVerifiedRestoredIds = new Set();

// this builds a fresh physics state object for a player
function createPlayerPhysicsState(initialY = 0, initialOnGround = true) {
    return {
        wasOnGround: initialOnGround,
        isOnGround: initialOnGround,
        airborne: !initialOnGround,
        airTicks: 0,
        liftTicksRemaining: 0,
        liftAmplifier: 0,
        liftElapsedTicks: 0,
        zeroGPhysicsActive: false,
        zeroGTargetMode: "hover",
        zeroGCommandedVy: 0,
        zeroGSyncCooldown: 0,
        zeroGStallRetryCooldown: 0,
        zeroGBlocked: false,
        zeroGBlockedX: 0,
        zeroGBlockedZ: 0,
        zeroGCommandedByRetry: false,
        zeroGMode: "inactive",
        takeoffY: initialY,
        peakY: initialY,
        prevY: initialY,
        peakDownSpeed: 0,
        lastFallSpeed: 0,
        lastFallHeight: 0,
        takeoffTick: -1,
        lastLandTick: -1,
        lastTick: -1,
        lastDimensionId: null,
        lastGravitySI: 9.81
    };
}

// this pulls the string id from a player object or id
function resolvePlayerId(playerOrId) {
    if (typeof playerOrId === "string") {
        return playerOrId.length > 0 ? playerOrId : null;
    }
    if (playerOrId && typeof playerOrId === "object" && typeof playerOrId.id === "string") {
        return playerOrId.id.length > 0 ? playerOrId.id : null;
    }
    return null;
}

// this gets or initializes stored physics state for a player
export function getPlayerPhysicsState(player) {
    const id = resolvePlayerId(player);
    if (!id) return undefined;

    let state = playerStates.get(id);
    if (!state) {
        let initialY = 0;
        let initialOnGround = true;
        if (player && typeof player === "object") {
            try {
                if (player.isValid !== false) {
                    if (player.location && Number.isFinite(player.location.y)) {
                        initialY = player.location.y;
                    }
                    initialOnGround = Boolean(player.isOnGround);
                }
            } catch {
            }
        }
        state = createPlayerPhysicsState(initialY, initialOnGround);
        playerStates.set(id, state);
    }
    return state;
}

// this clears stored physics state when a player leaves or switches dimensions
export function clearPlayerPhysicsState(playerId, resetRestoreFlag = false) {
    const id = resolvePlayerId(playerId);
    if (!id) return false;
    if (resetRestoreFlag) {
        zeroGVerifiedRestoredIds.delete(id);
    }
    return playerStates.delete(id);
}

// this runs 1-tick effects so no hud icon pops up
function applyOneTickEffect(player, effectId, amplifier = 0) {
    try {
        const clampedAmp = Math.max(0, Math.min(255, Math.floor(amplifier)));
        player.addEffect(effectId, EFFECT_DURATION_TICKS, {
            amplifier: clampedAmp,
            showParticles: false
        });
        return true;
    } catch {
        return false;
    }
}

// this applies a small vertical impulse while airborne
function applyVerticalMicroImpulse(player, dy) {
    if (!Number.isFinite(dy) || Math.abs(dy) < 1e-6) return true;
    try {
        if (typeof player.applyImpulse !== "function") return false;
        player.applyImpulse({ x: 0, y: dy, z: 0 });
        return true;
    } catch {
        return false;
    }
}

// this checks if the player is holding jump
function isJumpInputActive(player) {
    try {
        if (player.isJumping) return true;
        if (player.inputInfo && typeof player.inputInfo.getButtonState === "function") {
            return player.inputInfo.getButtonState(InputButton.Jump) === ButtonState.Pressed;
        }
    } catch {
    }
    return false;
}

// this checks if the player is holding sneak
function isSneakInputActive(player) {
    try {
        if (player.isSneaking) return true;
        if (player.inputInfo && typeof player.inputInfo.getButtonState === "function") {
            return player.inputInfo.getButtonState(InputButton.Sneak) === ButtonState.Pressed;
        }
    } catch {
    }
    return false;
}

// this checks if flying, gliding, water, climbing, riding, or spectator owns movement
function isPlayerMovementExempt(player) {
    try {
        if (
            player.isFlying ||
            player.isGliding ||
            player.isSwimming ||
            player.isInWater ||
            player.isClimbing
        ) {
            return true;
        }
        if (typeof player.getComponent === "function" && player.getComponent("minecraft:riding") !== undefined) {
            return true;
        }
        if (typeof player.getGameMode === "function") {
            const gm = player.getGameMode();
            if (gm === "Spectator" || gm === "spectator") {
                return true;
            }
        }
    } catch {
        return true;
    }
    return false;
}

// this stops any active jump lift timers
function cancelLiftState(state) {
    state.liftTicksRemaining = 0;
    state.liftAmplifier = 0;
    state.liftElapsedTicks = 0;
}

// this checks if the player bonked a ceiling during a jump lift
function isCeilingStalled(state, currentY, vy) {
    if (vy < LIFT_CANCEL_VY_THRESHOLD) return true;
    if (state.liftElapsedTicks < CEILING_STALL_MIN_TICKS) return false;
    return (currentY - state.prevY) < CEILING_STALL_DY_EPSILON && vy < CEILING_STALL_VY_EPSILON;
}

// this clamps a value between min and max
function clamp(val, min, max) {
    return val < min ? min : (val > max ? max : val);
}

// this toggles native player has_gravity via player.json component groups (fires once per transition)
function setZeroGPhysics(player, state, enabled) {
    if (!player || player.isValid === false) return false;
    if (state && state.zeroGPhysicsActive === enabled) return true;
    const id = resolvePlayerId(player);
    try {
        if (typeof player.triggerEvent !== "function") return false;
        player.triggerEvent(enabled ? ZERO_G_ENABLE_EVENT : ZERO_G_DISABLE_EVENT);
        if (id) {
            if (enabled) zeroGVerifiedRestoredIds.delete(id);
            else zeroGVerifiedRestoredIds.add(id);
        }
        if (state) {
            state.zeroGPhysicsActive = enabled;
            if (!enabled) {
                state.zeroGTargetMode = "hover";
                state.zeroGCommandedVy = 0;
                state.zeroGSyncCooldown = 0;
                state.zeroGStallRetryCooldown = 0;
                state.zeroGBlocked = false;
                state.zeroGCommandedByRetry = false;
            }
        }
        return true;
    } catch {
        return false;
    }
}

// this restores normal player gravity once when leaving 0g, changing dimensions, or spawning outside 0g
export function disableZeroGPhysics(player, force = false) {
    if (!player || player.isValid === false) return false;
    const id = resolvePlayerId(player);
    const state = id ? playerStates.get(id) : undefined;
    const needsEvent = force || Boolean(state?.zeroGPhysicsActive) || (id ? !zeroGVerifiedRestoredIds.has(id) : true);
    if (needsEvent) {
        try {
            if (typeof player.triggerEvent === "function") {
                player.triggerEvent(ZERO_G_DISABLE_EVENT);
            }
            if (id) zeroGVerifiedRestoredIds.add(id);
        } catch {
            return false;
        }
    }
    if (state) {
        state.zeroGPhysicsActive = false;
        state.zeroGTargetMode = "hover";
        state.zeroGCommandedVy = 0;
        state.zeroGSyncCooldown = 0;
        state.zeroGStallRetryCooldown = 0;
        state.zeroGBlocked = false;
        state.zeroGCommandedByRetry = false;
        state.zeroGMode = "inactive";
    }
    return true;
}

// this checks whether the 4 AABB corners immediately above head or below feet are open air
function isVerticalPathClear(player, loc, wantVy) {
    try {
        const dim = player.dimension;
        if (!dim || typeof dim.getBlock !== "function" || !loc) return true;
        const yCheck = Math.floor(wantVy > 0 ? loc.y + 1.85 : loc.y - 0.05);
        const offsets = [-0.28, 0.28];
        for (const ox of offsets) {
            for (const oz of offsets) {
                const block = dim.getBlock({
                    x: Math.floor(loc.x + ox),
                    y: yCheck,
                    z: Math.floor(loc.z + oz)
                });
                if (block && !block.isAir) return false;
            }
        }
        return true;
    } catch {
        return true;
    }
}

// this handles 0g flight via native client-synced has_gravity:false and edge-triggered impulses (0 packets while hovering)
function tickZeroG(player, state, loc, currentY, vy, isJumpHeld, isSneakHeld) {
    state.liftTicksRemaining = 0;
    state.liftElapsedTicks = 0;

    if (!state.zeroGPhysicsActive) {
        if (!setZeroGPhysics(player, state, true)) {
            // fallback if player.json zero-g event is missing
            applyOneTickEffect(player, "slow_falling", 0);
            return;
        }
        // sync initial velocity on entering 0g so residual fall speed gets damped cleanly once
        state.zeroGTargetMode = "hover";
        state.zeroGCommandedVy = vy;
        state.zeroGSyncCooldown = 0;
        state.zeroGStallRetryCooldown = 0;
        state.zeroGBlocked = false;
        state.zeroGCommandedByRetry = false;
    }

    if (state.zeroGSyncCooldown > 0) state.zeroGSyncCooldown -= 1;
    if (state.zeroGStallRetryCooldown > 0) state.zeroGStallRetryCooldown -= 1;

    let wantMode = "hover";
    let wantVy = 0;
    if (isJumpHeld && !isSneakHeld) {
        wantMode = "ascent";
        wantVy = ZERO_G_ASCENT_VY;
    } else if (isSneakHeld && !isJumpHeld) {
        wantMode = "descent";
        wantVy = ZERO_G_DESCENT_VY;
    }

    state.zeroGMode = wantMode;

    // edge transition: fire one single velocity step so rapid taps cancel cleanly without double-impulse
    if (wantMode !== state.zeroGTargetMode) {
        const useCommanded = state.zeroGSyncCooldown > 0 && !state.zeroGBlocked && !state.zeroGCommandedByRetry;
        const baseVy = useCommanded ? state.zeroGCommandedVy : vy;
        const delta = clamp(wantVy - baseVy, -ZERO_G_MAX_STEP_IMPULSE, ZERO_G_MAX_STEP_IMPULSE);
        state.zeroGTargetMode = wantMode;
        state.zeroGCommandedVy = wantVy;
        state.zeroGStallRetryCooldown = 0;
        state.zeroGBlocked = false;
        state.zeroGCommandedByRetry = false;
        if (Math.abs(delta) > ZERO_G_STOP_EPSILON) {
            applyVerticalMicroImpulse(player, delta);
            state.zeroGSyncCooldown = ZERO_G_SYNC_COOLDOWN_TICKS;
        }
        return;
    }

    // wait for the single transition packet to round-trip before checking live velocity
    if (state.zeroGSyncCooldown > 0) {
        return;
    }

    // steady neutral hover: zero packets sent while stationary; single brake if bumped externally
    if (wantMode === "hover") {
        state.zeroGBlocked = false;
        state.zeroGCommandedByRetry = false;
        if (Math.abs(vy) <= ZERO_G_STOP_EPSILON) {
            state.zeroGCommandedVy = 0;
            return;
        }
        const brake = clamp(-vy, -ZERO_G_MAX_STEP_IMPULSE, ZERO_G_MAX_STEP_IMPULSE);
        state.zeroGCommandedVy = 0;
        applyVerticalMicroImpulse(player, brake);
        state.zeroGSyncCooldown = ZERO_G_SYNC_COOLDOWN_TICKS;
        return;
    }

    // steady ascent or descent: zero packets while cruising at target speed
    state.zeroGCommandedVy = vy;
    if (Math.abs(vy - wantVy) <= ZERO_G_CRUISE_TOLERANCE) {
        state.zeroGBlocked = false;
        state.zeroGCommandedByRetry = false;
        return;
    }

    // stay completely silent while pressed against a ceiling or floor (0 packets until path opens or player shifts sideways)
    const blocked = Math.abs(currentY - state.prevY) < ZERO_G_STALL_DY_EPSILON && Math.abs(vy) < ZERO_G_STOP_EPSILON;
    if (blocked) {
        const curX = Number.isFinite(loc?.x) ? loc.x : 0;
        const curZ = Number.isFinite(loc?.z) ? loc.z : 0;
        if (!state.zeroGBlocked) {
            state.zeroGBlocked = true;
            state.zeroGBlockedX = curX;
            state.zeroGBlockedZ = curZ;
            return;
        }
        const dx = curX - state.zeroGBlockedX;
        const dz = curZ - state.zeroGBlockedZ;
        const movedSideways = (dx * dx + dz * dz) >= ZERO_G_STALL_MOVE_SQ;
        if (state.zeroGStallRetryCooldown === 0 && (movedSideways || isVerticalPathClear(player, loc, wantVy))) {
            state.zeroGBlockedX = curX;
            state.zeroGBlockedZ = curZ;
            state.zeroGStallRetryCooldown = ZERO_G_STALL_RETRY_TICKS;
            state.zeroGCommandedByRetry = true;
            const nudge = clamp(wantVy - vy, -ZERO_G_MAX_STEP_IMPULSE, ZERO_G_MAX_STEP_IMPULSE);
            applyVerticalMicroImpulse(player, nudge);
            state.zeroGCommandedVy = wantVy;
            state.zeroGSyncCooldown = ZERO_G_SYNC_COOLDOWN_TICKS;
        }
        return;
    }

    state.zeroGBlocked = false;
    state.zeroGCommandedByRetry = false;
    const corr = clamp(wantVy - vy, -ZERO_G_MAX_STEP_IMPULSE, ZERO_G_MAX_STEP_IMPULSE);
    state.zeroGCommandedVy = wantVy;
    applyVerticalMicroImpulse(player, corr);
    state.zeroGSyncCooldown = ZERO_G_SYNC_COOLDOWN_TICKS;
}

// this handles micro-g movement like asteroids with long hops and feather descent
function tickMicroG(player, profile, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld) {
    const effects = profile.effects;
    const engineG = Number.isFinite(profile.g) ? profile.g : siToEngineG(profile.gSI);
    const drag = Number.isFinite(profile.drag) ? profile.drag : 0.998;
    if (state.zeroGPhysicsActive) setZeroGPhysics(player, state, false);
    state.zeroGMode = "inactive";

    if (isOnGround) {
        cancelLiftState(state);
        if (effects && effects.jumpBoostAmp !== null && effects.jumpBoostAmp !== undefined) {
            applyOneTickEffect(player, "jump_boost", effects.jumpBoostAmp);
        }
        if (!isSneakHeld) {
            applyOneTickEffect(player, "slow_falling", effects?.slowFallingAmp ?? 0);
        }
        return;
    }

    // start jump lift curve when leaving the ground
    if (justTookOff && (vy > TAKEOFF_VY_THRESHOLD || isJumpHeld) && effects?.lift) {
        state.liftTicksRemaining = effects.lift.durationTicks;
        state.liftAmplifier = effects.lift.amplifier;
        state.liftElapsedTicks = 0;
    }

    // keep jump boost active
    if (effects && effects.jumpBoostAmp !== null && effects.jumpBoostAmp !== undefined) {
        applyOneTickEffect(player, "jump_boost", effects.jumpBoostAmp);
    }

    // keep slow falling warmed up during micro-g air time unless sneaking
    if (!isSneakHeld) {
        applyOneTickEffect(player, "slow_falling", effects?.slowFallingAmp ?? 0);
    }

    // pulse levitation while rising and cancel on sneak or ceiling hit
    if (state.liftTicksRemaining > 0) {
        if (isSneakHeld || isCeilingStalled(state, currentY, vy)) {
            cancelLiftState(state);
        } else {
            applyOneTickEffect(player, "levitation", state.liftAmplifier);
            state.liftTicksRemaining -= 1;
            state.liftElapsedTicks += 1;
            return;
        }
    }

    // sneaking drops faster for landing
    if (isSneakHeld) {
        applyOneTickEffect(player, "slow_falling", effects?.slowFallingAmp ?? 0);
        return;
    }

    // gentle downward drift under slow_falling without crossing vy >= 0
    if (vy < 0) {
        const driftTerminal = -clamp(Math.sqrt(Math.max(engineG, 0.0001) * 2.5), MICRO_G_MIN_DRIFT_SPEED, MICRO_G_MAX_DRIFT_SPEED);
        const sfPreNext = (vy - SLOW_FALLING_G) * D0;
        const targetVy = Math.min(ZERO_G_FALLBACK_HOVER_VY, Math.max(driftTerminal, (vy - engineG) * drag));
        const imp = clamp(targetVy - sfPreNext, 0, MICRO_G_MAX_MICRO_IMPULSE);
        if (imp > 1e-5 && !applyVerticalMicroImpulse(player, imp)) {
            if (vy <= driftTerminal) {
                applyOneTickEffect(player, "levitation", 0);
            }
        }
    }
}

// this handles low-g movement like moon, mars, and venus using only 1-tick effects
function tickLowG(player, profile, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld) {
    const effects = profile.effects;
    if (state.zeroGPhysicsActive) setZeroGPhysics(player, state, false);
    state.zeroGMode = "inactive";

    if (isOnGround) {
        cancelLiftState(state);
        if (effects && effects.jumpBoostAmp !== null && effects.jumpBoostAmp !== undefined) {
            applyOneTickEffect(player, "jump_boost", effects.jumpBoostAmp);
        }
        return;
    }

    // start jump lift curve when leaving the ground
    if (justTookOff && (vy > TAKEOFF_VY_THRESHOLD || isJumpHeld) && effects?.lift) {
        state.liftTicksRemaining = effects.lift.durationTicks;
        state.liftAmplifier = effects.lift.amplifier;
        state.liftElapsedTicks = 0;
    }

    // keep jump boost active
    if (effects && effects.jumpBoostAmp !== null && effects.jumpBoostAmp !== undefined) {
        applyOneTickEffect(player, "jump_boost", effects.jumpBoostAmp);
    }

    // pulse levitation while rising and cancel on ceiling hit
    if (state.liftTicksRemaining > 0) {
        if (isCeilingStalled(state, currentY, vy)) {
            cancelLiftState(state);
        } else {
            applyOneTickEffect(player, "levitation", state.liftAmplifier);
            state.liftTicksRemaining -= 1;
            state.liftElapsedTicks += 1;
            return;
        }
    }

    // use slow falling on descent unless sneaking
    if (!isSneakHeld) {
        if (effects && effects.slowFallingAmp !== null && effects.slowFallingAmp !== undefined) {
            applyOneTickEffect(player, "slow_falling", effects.slowFallingAmp);
        } else if (
            Number.isFinite(profile.drag) &&
            profile.drag < D0 &&
            Number.isFinite(profile.terminal) &&
            vy < -profile.terminal
        ) {
            // cushion deep falls in thick atmospheres like venus
            applyOneTickEffect(player, "slow_falling", 0);
        }
    }
}

// this pulls airborne players down faster under high gravity
function tickHighG(player, profile, state, isOnGround) {
    cancelLiftState(state);
    if (state.zeroGPhysicsActive) setZeroGPhysics(player, state, false);
    state.zeroGMode = "inactive";
    if (isOnGround) return;

    const engineG = Number.isFinite(profile.g) ? profile.g : siToEngineG(profile.gSI);
    if (engineG <= G0 + 1e-4) return;

    const extraDown = clamp((engineG - G0) * D0, 0, HIGH_G_MAX_DOWN_IMPULSE);
    applyVerticalMicroImpulse(player, -extraDown);
}

// this runs one tick of planetary gravity physics for a player
export function tickPlayerPhysics(player, profile) {
    if (!player || !player.isValid || !profile) return;

    const state = getPlayerPhysicsState(player);
    if (!state) return;

    let currentTick = 0;
    try {
        currentTick = system.currentTick;
    } catch {
        currentTick = state.lastTick + 1;
    }

    // skip if already updated on this tick
    if (state.lastTick === currentTick) return;

    let dimId = null;
    let loc;
    let vel;
    let isOnGround = true;
    try {
        dimId = player.dimension?.id ?? null;
        loc = player.location;
        vel = player.getVelocity();
        isOnGround = Boolean(player.isOnGround);
    } catch {
        return;
    }

    const currentY = Number.isFinite(loc?.y) ? loc.y : state.prevY;
    const vy = Number.isFinite(vel?.y) ? vel.y : 0;

    // reset flight state when changing dimensions
    if (state.lastDimensionId !== null && dimId !== null && state.lastDimensionId !== dimId) {
        cancelLiftState(state);
        if (state.zeroGPhysicsActive) setZeroGPhysics(player, state, false);
        state.zeroGMode = "inactive";
        state.airborne = !isOnGround;
        state.airTicks = 0;
        state.peakDownSpeed = 0;
        state.takeoffY = currentY;
        state.peakY = currentY;
        state.prevY = currentY;
        state.wasOnGround = isOnGround;
        state.isOnGround = isOnGround;
    }
    state.lastDimensionId = dimId;
    if (Number.isFinite(profile.gSI)) {
        state.lastGravitySI = profile.gSI;
    }

    // track jump takeoff, air time, and landing
    const justTookOff = state.wasOnGround && !isOnGround;
    const justLanded = !state.wasOnGround && isOnGround;

    if (justTookOff) {
        state.airborne = true;
        state.airTicks = 1;
        state.takeoffY = currentY;
        state.peakY = currentY;
        state.peakDownSpeed = vy < 0 ? -vy : 0;
        state.takeoffTick = currentTick;
    } else if (!isOnGround) {
        state.airborne = true;
        state.airTicks += 1;
        if (currentY > state.peakY) state.peakY = currentY;
        if (vy < 0 && -vy > state.peakDownSpeed) state.peakDownSpeed = -vy;
    } else {
        if (justLanded) {
            state.lastFallSpeed = state.peakDownSpeed;
            state.lastFallHeight = Math.max(0, state.peakY - currentY);
            state.lastLandTick = currentTick;
        }
        state.airborne = false;
        state.airTicks = 0;
        state.peakDownSpeed = 0;
        state.takeoffY = currentY;
        state.peakY = currentY;
    }
    state.isOnGround = isOnGround;

    // skip vanilla gravity or players in exempt movement states
    const exempt = isPlayerMovementExempt(player);
    if (profile.isVanilla || exempt) {
        cancelLiftState(state);
        if (state.zeroGPhysicsActive) setZeroGPhysics(player, state, false);
        state.zeroGMode = "inactive";
        if (exempt) {
            state.peakDownSpeed = 0;
            state.airTicks = 0;
            state.airborne = false;
        }
        state.wasOnGround = isOnGround;
        state.prevY = currentY;
        state.lastTick = currentTick;
        return;
    }

    const isJumpHeld = isJumpInputActive(player);
    const isSneakHeld = isSneakInputActive(player);

    // pick the right gravity controller for this profile
    if (profile.isZeroG || profile.effects?.zeroG) {
        tickZeroG(player, state, loc, currentY, vy, isJumpHeld, isSneakHeld);
    } else if (profile.isMicroG || profile.effects?.microG) {
        tickMicroG(player, profile, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld);
    } else if (profile.isLowG) {
        tickLowG(player, profile, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld);
    } else {
        tickHighG(player, profile, state, isOnGround);
    }

    state.wasOnGround = isOnGround;
    state.prevY = currentY;
    state.lastTick = currentTick;
}
