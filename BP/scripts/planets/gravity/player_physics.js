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
const VANILLA_STEP = G0 * D0;

const ZERO_G_ASCENT_VY = 0.16;
const ZERO_G_DESCENT_VY = -0.16;
const ZERO_G_SERVO_GAIN = 0.25;
const ZERO_G_HOVER_POS_GAIN = 0.07;
const ZERO_G_HOVER_MAX_POS_ERR = 0.35;
const ZERO_G_HOVER_LOCK_VY = 0.025;
const ZERO_G_HOVER_BREAK_DIST = 0.85;
const ZERO_G_HOVER_BLOCK_STALL_ERR = 0.15;
const ZERO_G_HOVER_BLOCK_STALL_DY = 0.002;
const ZERO_G_MAX_UP_IMPULSE = 0.24;
const ZERO_G_MAX_DOWN_IMPULSE = -0.18;
const ZERO_G_ASCENT_FALLBACK_AMP = 2;
const ZERO_G_PURE_EFFECT_FLOOR_VY = -0.0125;

const MICRO_G_MIN_DRIFT_SPEED = 0.03;
const MICRO_G_MAX_DRIFT_SPEED = 0.08;
const MICRO_G_ASCENT_DRAG = 0.955;
const MICRO_G_SNEAK_DESCENT_VY = -0.16;
const MICRO_G_MAX_UP_IMPULSE = 0.22;
const MICRO_G_MAX_DOWN_IMPULSE = -0.15;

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
        zeroGGroundJumpTicks: 0,
        zeroGHoverY: null,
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

// this stops any active jump lift or 0g hover state
function cancelLiftState(state) {
    state.liftTicksRemaining = 0;
    state.liftAmplifier = 0;
    state.liftElapsedTicks = 0;
    state.zeroGGroundJumpTicks = 0;
    state.zeroGHoverY = null;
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

// this computes the exact vertical impulse to steer vy toward targetVy under vanilla gravity
function computeVerticalServoImpulse(vy, targetVy, gain, minImp, maxImp) {
    const raw = VANILLA_STEP + (1 - D0 - gain) * vy + gain * targetVy;
    return clamp(raw, minImp, maxImp);
}

// this handles 0g flight with continuous counter-gravity impulses so vy=0 never hits slow_falling cliffs
function tickZeroG(player, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld) {
    state.liftTicksRemaining = 0;
    state.liftElapsedTicks = 0;

    if (isOnGround) {
        state.zeroGHoverY = null;
        if (isJumpHeld && !isSneakHeld) {
            state.zeroGMode = "ascent";
            // let vanilla jump lift off on the first tick, then nudge if bedrock jump cooldown stalls takeoff
            if (state.zeroGGroundJumpTicks >= 1) {
                const liftoffImp = VANILLA_STEP + ZERO_G_ASCENT_VY;
                if (!applyVerticalMicroImpulse(player, liftoffImp)) {
                    applyOneTickEffect(player, "levitation", ZERO_G_ASCENT_FALLBACK_AMP);
                }
            }
            state.zeroGGroundJumpTicks += 1;
        } else {
            state.zeroGGroundJumpTicks = 0;
            state.zeroGMode = "grounded";
        }
        return;
    }

    state.zeroGGroundJumpTicks = 0;

    // hold jump to rise at a steady controlled speed
    if (isJumpHeld && !isSneakHeld) {
        state.zeroGHoverY = null;
        state.zeroGMode = "ascent";
        const imp = computeVerticalServoImpulse(
            vy,
            ZERO_G_ASCENT_VY,
            ZERO_G_SERVO_GAIN,
            ZERO_G_MAX_DOWN_IMPULSE,
            ZERO_G_MAX_UP_IMPULSE
        );
        if (!applyVerticalMicroImpulse(player, imp)) {
            applyOneTickEffect(player, "levitation", ZERO_G_ASCENT_FALLBACK_AMP);
        }
        return;
    }

    // hold sneak to descend symmetrically with jump
    if (isSneakHeld && !isJumpHeld) {
        state.zeroGHoverY = null;
        state.zeroGMode = "descent";
        const imp = computeVerticalServoImpulse(
            vy,
            ZERO_G_DESCENT_VY,
            ZERO_G_SERVO_GAIN,
            ZERO_G_MAX_DOWN_IMPULSE,
            ZERO_G_MAX_UP_IMPULSE
        );
        if (!applyVerticalMicroImpulse(player, imp)) {
            applyOneTickEffect(player, "slow_falling", 0);
        }
        return;
    }

    // neutral hover: cancel the 1-tick edge drop immediately when stepping off a deck
    state.zeroGMode = "hover";
    if (justTookOff && vy < 0) {
        state.zeroGHoverY = state.prevY;
        const catchImp = clamp(VANILLA_STEP - D0 * vy + 0.02, 0, ZERO_G_MAX_UP_IMPULSE);
        if (applyVerticalMicroImpulse(player, catchImp)) {
            return;
        }
    }

    // lock hover altitude once settled and release lock if pushed externally or blocked by a floor/ceiling
    let targetVy = 0;
    if (state.zeroGHoverY === null) {
        if (Math.abs(vy) <= ZERO_G_HOVER_LOCK_VY) {
            state.zeroGHoverY = currentY;
        }
    } else {
        const rawErr = state.zeroGHoverY - currentY;
        const absStepDy = Math.abs(currentY - state.prevY);
        if (
            Math.abs(rawErr) > ZERO_G_HOVER_BREAK_DIST ||
            (Math.abs(rawErr) > ZERO_G_HOVER_BLOCK_STALL_ERR && absStepDy < ZERO_G_HOVER_BLOCK_STALL_DY)
        ) {
            state.zeroGHoverY = currentY;
        } else {
            targetVy = clamp(rawErr, -ZERO_G_HOVER_MAX_POS_ERR, ZERO_G_HOVER_MAX_POS_ERR) * ZERO_G_HOVER_POS_GAIN;
        }
    }

    const imp = computeVerticalServoImpulse(
        vy,
        targetVy,
        ZERO_G_SERVO_GAIN,
        ZERO_G_MAX_DOWN_IMPULSE,
        ZERO_G_MAX_UP_IMPULSE
    );
    if (!applyVerticalMicroImpulse(player, imp)) {
        applyOneTickEffect(player, "slow_falling", 0);
        if (vy <= ZERO_G_PURE_EFFECT_FLOOR_VY) {
            applyOneTickEffect(player, "levitation", 0);
        }
    }
}

// this handles micro-g movement like asteroids with smooth low-g arcs and gentle descent
function tickMicroG(player, profile, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld) {
    const effects = profile.effects;
    const engineG = Number.isFinite(profile.g) ? profile.g : siToEngineG(profile.gSI);
    const drag = Number.isFinite(profile.drag) ? profile.drag : 0.998;
    state.zeroGGroundJumpTicks = 0;
    state.zeroGHoverY = null;
    state.zeroGMode = "inactive";

    if (isOnGround) {
        cancelLiftState(state);
        return;
    }

    // sneaking steers smoothly downward for landing
    if (isSneakHeld) {
        const imp = computeVerticalServoImpulse(
            vy,
            MICRO_G_SNEAK_DESCENT_VY,
            ZERO_G_SERVO_GAIN,
            MICRO_G_MAX_DOWN_IMPULSE,
            MICRO_G_MAX_UP_IMPULSE
        );
        if (!applyVerticalMicroImpulse(player, imp)) {
            applyOneTickEffect(player, "slow_falling", effects?.slowFallingAmp ?? 0);
        }
        return;
    }

    // integrate true micro-g continuously across both ascent and descent with no slow_falling cliff
    const driftTerminal = clamp(
        Math.sqrt(Math.max(engineG, 0.0001) * 2.5),
        MICRO_G_MIN_DRIFT_SPEED,
        MICRO_G_MAX_DRIFT_SPEED
    );
    const effectiveDrag = vy > 0 ? MICRO_G_ASCENT_DRAG : drag;
    const targetVy = Math.max(-driftTerminal, (vy - engineG) * effectiveDrag);
    const imp = clamp(targetVy - (vy - G0) * D0, MICRO_G_MAX_DOWN_IMPULSE, MICRO_G_MAX_UP_IMPULSE);

    if (!applyVerticalMicroImpulse(player, imp)) {
        applyOneTickEffect(player, "slow_falling", effects?.slowFallingAmp ?? 0);
        if (vy <= -driftTerminal) {
            applyOneTickEffect(player, "levitation", 0);
        }
    }
}

// this handles low-g movement like moon, mars, and venus using 1-tick effects
function tickLowG(player, profile, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld) {
    const effects = profile.effects;
    state.zeroGGroundJumpTicks = 0;
    state.zeroGHoverY = null;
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
            // soften the first tick off a ledge before slow_falling activates on vy < 0
            if (justTookOff && vy < 0) {
                const engineG = Number.isFinite(profile.g) ? profile.g : siToEngineG(profile.gSI);
                const ledgeImp = clamp((G0 - Math.max(engineG, SLOW_FALLING_G)) * D0, 0, GROUND_SAFE_IMPULSE);
                applyVerticalMicroImpulse(player, ledgeImp);
            }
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
        tickZeroG(player, state, isOnGround, justTookOff, currentY, vy, isJumpHeld, isSneakHeld);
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
