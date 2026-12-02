// this handles player low-g, micro-g, high-g, and 0g movement using 1-tick effects

import { system } from "@minecraft/server";
import {
    EFFECT_DURATION_TICKS,
    G0,
    D0,
    GROUND_SAFE_IMPULSE,
    siToEngineG
} from "./core.js";

// tuning constants for 0g, micro-g, jump lift, and high-g
const SLOW_FALLING_G = 0.01;
const SLOW_FALLING_STEP = SLOW_FALLING_G * D0;
const VANILLA_STEP = G0 * D0;

const ZERO_G_ASCENT_AMP = 2;
const ZERO_G_PUSHOFF_TICKS = 4;
const ZERO_G_DESCENT_TARGET_VY = -0.14;
const ZERO_G_HOVER_DAMP_GAIN = 0.20;
const ZERO_G_MAX_MICRO_IMPULSE = GROUND_SAFE_IMPULSE * 0.75;
const ZERO_G_PURE_EFFECT_FLOOR_VY = -0.0125;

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
        zeroGPushOffTicks: 0,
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
export function clearPlayerPhysicsState(playerId) {
    const id = resolvePlayerId(playerId);
    if (!id) return false;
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
            return player.inputInfo.getButtonState("Jump") === "Pressed";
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
            return player.inputInfo.getButtonState("Sneak") === "Pressed";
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

// this stops any active jump lift or push-off timers
function cancelLiftState(state) {
    state.liftTicksRemaining = 0;
    state.liftAmplifier = 0;
    state.liftElapsedTicks = 0;
    state.zeroGPushOffTicks = 0;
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

// this handles 0g flight with jump to rise, sneak to descend, and hover in neutral
function tickZeroG(player, state, isOnGround, currentY, vy, isJumpHeld, isSneakHeld) {
    state.liftTicksRemaining = 0;

    if (isOnGround) {
        if (isJumpHeld) {
            state.zeroGPushOffTicks = ZERO_G_PUSHOFF_TICKS;
            state.liftElapsedTicks = 0;
            state.zeroGMode = "ascent";
            applyOneTickEffect(player, "levitation", ZERO_G_ASCENT_AMP);
        } else {
            state.zeroGPushOffTicks = 0;
            state.liftElapsedTicks = 0;
            state.zeroGMode = "grounded";
        }
        return;
    }

    // hold jump to rise in 0g
    if (isJumpHeld) {
        state.zeroGPushOffTicks = 0;
        state.liftElapsedTicks += 1;
        state.zeroGMode = "ascent";
        applyOneTickEffect(player, "levitation", ZERO_G_ASCENT_AMP);
        return;
    }

    // keep brief push-off after jumping off a floor unless sneaking or hitting a ceiling
    if (state.zeroGPushOffTicks > 0) {
        if (isSneakHeld || isCeilingStalled(state, currentY, vy)) {
            state.zeroGPushOffTicks = 0;
            state.liftElapsedTicks = 0;
        } else {
            state.zeroGPushOffTicks -= 1;
            state.liftElapsedTicks += 1;
            state.zeroGMode = "ascent";
            applyOneTickEffect(player, "levitation", ZERO_G_ASCENT_AMP);
            return;
        }
    }

    state.liftElapsedTicks = 0;

    // hold sneak to descend smoothly
    if (isSneakHeld) {
        state.zeroGMode = "descent";
        applyOneTickEffect(player, "slow_falling", 0);
        if (vy < ZERO_G_DESCENT_TARGET_VY) {
            // slow down excess downward speed
            const desiredImp = SLOW_FALLING_STEP + (ZERO_G_DESCENT_TARGET_VY - vy) * 0.25;
            const imp = clamp(desiredImp, 0, ZERO_G_MAX_MICRO_IMPULSE);
            if (!applyVerticalMicroImpulse(player, imp)) {
                // fallback if impulse fails
                applyOneTickEffect(player, "levitation", 0);
            }
        }
        return;
    }

    // neutral hover cancels slow_falling pull and damps drift to zero
    state.zeroGMode = "hover";
    applyOneTickEffect(player, "slow_falling", 0);

    if (vy <= 0) {
        // cancel slow_falling drop and damp vertical drift
        const imp = clamp(SLOW_FALLING_STEP - vy * ZERO_G_HOVER_DAMP_GAIN, 0, ZERO_G_MAX_MICRO_IMPULSE);
        if (!applyVerticalMicroImpulse(player, imp)) {
            // fallback when impulse is not available
            if (vy <= ZERO_G_PURE_EFFECT_FLOOR_VY) {
                applyOneTickEffect(player, "levitation", 0);
            }
        }
    } else if (vy < G0) {
        // gently brake small upward drift before it flips downward
        const brakeImp = clamp(VANILLA_STEP - D0 * vy, 0, ZERO_G_MAX_MICRO_IMPULSE);
        applyVerticalMicroImpulse(player, brakeImp);
    }
}

// this handles micro-g movement like asteroids with long hops and feather descent
function tickMicroG(player, profile, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld) {
    const effects = profile.effects;
    const engineG = Number.isFinite(profile.g) ? profile.g : siToEngineG(profile.gSI);
    const drag = Number.isFinite(profile.drag) ? profile.drag : 0.998;
    state.zeroGPushOffTicks = 0;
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

    // float down with slow falling
    applyOneTickEffect(player, "slow_falling", effects?.slowFallingAmp ?? 0);

    // sneaking drops faster for landing
    if (isSneakHeld) {
        return;
    }

    // gentle downward drift when not sneaking
    if (vy <= 0) {
        const driftTerminal = -clamp(Math.sqrt(Math.max(engineG, 0.0001) * 2.5), MICRO_G_MIN_DRIFT_SPEED, MICRO_G_MAX_DRIFT_SPEED);
        const sfPredictedVy = (vy - SLOW_FALLING_G) * D0;
        const targetVy = Math.max(driftTerminal, (vy - engineG) * drag);
        const imp = clamp(targetVy - sfPredictedVy, 0, MICRO_G_MAX_MICRO_IMPULSE);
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
    state.zeroGPushOffTicks = 0;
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
        tickZeroG(player, state, isOnGround, currentY, vy, isJumpHeld, isSneakHeld);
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
