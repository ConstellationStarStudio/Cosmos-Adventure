// promethean tech
// this holds gravity constants, per-entity gravity state, and effect math

// 1 tick keeps hud effect icons hidden
export const EFFECT_DURATION_TICKS = 1;
export const G0 = 0.08;
export const D0 = 0.98;
export const JUMP_V0 = 0.42;
export const VANILLA_G_SI = 9.81;
export const VANILLA_TERMINAL = 3.92;
export const GROUND_SAFE_IMPULSE = 0.0784;
export const GRAVITY_PROPERTY_KEY = "sert:gravity";

// space dimensions and their default surface gravity
export const SPACE_DIMENSIONS = Object.freeze([
    "cosmos:moon",
    "cosmos:mars",
    "cosmos:venus",
    "cosmos:asteroids",
    "cosmos:space_stations"
]);

const SPACE_DIMENSION_SET = new Set(SPACE_DIMENSIONS);

export const DIMENSION_DEFAULT_GRAVITY_SI = Object.freeze({
    "cosmos:moon": 1.62,
    "cosmos:mars": 3.72,
    "cosmos:venus": 8.87,
    "cosmos:asteroids": 0.05,
    "cosmos:space_stations": 0.0
});

// entities skipped by planetary gravity
export const GRAVITY_EXCLUDED_TYPES = new Set([
    "cosmos:sky_box",
    "cosmos:cosmos_sky_box",
    "cosmos:lander",
    "cosmos:landing_balloons",
    "cosmos:rocket_tier_1",
    "cosmos:rocket_tier_2",
    "cosmos:rocket_tier_3"
]);

// per-entity native gravity, drag, and 0g speed caps
export const DEFAULT_ENTITY_PHYSICS_SPEC = Object.freeze({
    g0: 0.08,
    d0: 0.98,
    maxZeroGSpeed: 0.5
});

const ITEM_SPEC = Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.25 });
const XP_ORB_SPEC = Object.freeze({ g0: 0.03, d0: 0.98, maxZeroGSpeed: 0.25 });
const FALLING_SPEC = Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.4 });
const CHICKEN_SPEC = Object.freeze({ g0: 0.032, d0: 0.98, maxZeroGSpeed: 0.35 });
const VEHICLE_SPEC = Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.35 });
const PARACHEST_SPEC = Object.freeze({ g0: 0.04, d0: 0.98, maxZeroGSpeed: 0.25 });

export const ENTITY_PHYSICS_SPECS = Object.freeze({
    "minecraft:item": ITEM_SPEC,
    "minecraft:xp_orb": XP_ORB_SPEC,
    "minecraft:tnt": FALLING_SPEC,
    "minecraft:falling_block": FALLING_SPEC,
    "minecraft:chicken": CHICKEN_SPEC,
    "minecraft:minecart": VEHICLE_SPEC,
    "minecraft:chest_minecart": VEHICLE_SPEC,
    "minecraft:hopper_minecart": VEHICLE_SPEC,
    "minecraft:tnt_minecart": VEHICLE_SPEC,
    "minecraft:command_block_minecart": VEHICLE_SPEC,
    "minecraft:boat": VEHICLE_SPEC,
    "minecraft:chest_boat": VEHICLE_SPEC,
    "cosmos:parachute_chest_entity": PARACHEST_SPEC,
    "cosmos:parachest": PARACHEST_SPEC
});

// effect solver tuning constants and caches
const ZERO_G_THRESHOLD_SI = 0.001;
const MICRO_G_THRESHOLD_SI = 0.15;
const VANILLA_TOLERANCE_SI = 0.05;
const VENUS_G_SI = 8.87;
const VENUS_TOLERANCE_SI = 0.05;
const VENUS_DRAG = 0.96;
const VENUS_TERMINAL = 1.73;

const JUMP_BOOST_BONUS = 0.1;
const MAX_JUMP_BOOST_AMPLIFIER = 7;
const SLOW_FALLING_BELOW = G0 * 0.5;
const APEX_EASE_CEILING = 32;
const LEVITATION_SPEED_PER_LEVEL = 0.045;
const LEVITATION_LERP = 0.2;
const MAX_LIFT_AMPLIFIER = 3;
const MIN_LIFT_TICKS = 4;
const MAX_LIFT_TICKS = 200;
const APEX_ERROR_WEIGHT_TICKS = 20;
const LOCAL_LIFT_LATENCY_TICKS = 1;

const MAX_CACHE_ENTRIES = 256;
const effectsCache = new Map();
const profileCache = new Map();

// this cleans up invalid or negative gravity values
function normalizeGravitySI(gSI) {
    if (typeof gSI !== "number" || !Number.isFinite(gSI)) {
        return VANILLA_G_SI;
    }
    if (gSI <= 0) return 0;
    return gSI;
}

// this checks if a gravity value matches earth gravity
function isVanillaGravitySI(gSI) {
    return Math.abs(gSI - VANILLA_G_SI) < VANILLA_TOLERANCE_SI || gSI === 9.8;
}

// this converts m/s^2 gravity to bedrock blocks per tick squared
export function siToEngineG(gSI) {
    if (typeof gSI !== "number" || !Number.isFinite(gSI) || gSI <= 0) return 0;
    return G0 * (gSI / VANILLA_G_SI);
}

// this converts bedrock engine gravity back to m/s^2
export function engineToSiG(engineG) {
    if (typeof engineG !== "number" || !Number.isFinite(engineG) || engineG <= 0) return 0;
    return VANILLA_G_SI * (engineG / G0);
}

// this checks if a dimension id is one of our space dimensions
export function isSpaceDimension(dimId) {
    const id = typeof dimId === "string" ? dimId : dimId?.id;
    return typeof id === "string" && SPACE_DIMENSION_SET.has(id);
}

// this looks up the native gravity and drag values for an entity type
export function getEntityPhysicsSpec(typeId) {
    if (typeof typeId === "string") {
        if (Object.prototype.hasOwnProperty.call(ENTITY_PHYSICS_SPECS, typeId)) {
            return ENTITY_PHYSICS_SPECS[typeId];
        }
        const lower = typeId.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(ENTITY_PHYSICS_SPECS, lower)) {
            return ENTITY_PHYSICS_SPECS[lower];
        }
    }
    return DEFAULT_ENTITY_PHYSICS_SPEC;
}

// this checks if an entity should be skipped by gravity
export function isEntityExcludedFromGravity(entity) {
    try {
        if (!entity?.isValid) return true;
        if (GRAVITY_EXCLUDED_TYPES.has(entity.typeId)) return true;
        if (typeof entity.hasTag === "function") {
            if (entity.hasTag("cosmos_no_gravity") || entity.hasTag("gravity_disabled")) {
                return true;
            }
        }
        return false;
    } catch {
        return true;
    }
}

// this checks what gravity a planet or dimension uses
export function getDimensionGravitySI(entity) {
    if (!entity || typeof entity !== "object") {
        return VANILLA_G_SI;
    }

    try {
        if (typeof entity.getPlanet === "function") {
            const planet = entity.getPlanet();
            const raw = planet?.gravity;
            if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
                return raw === 0 ? 0 : raw;
            }
        }
    } catch {
    }

    try {
        const dimId = entity.dimension?.id;
        if (typeof dimId === "string" && Object.prototype.hasOwnProperty.call(DIMENSION_DEFAULT_GRAVITY_SI, dimId)) {
            return DIMENSION_DEFAULT_GRAVITY_SI[dimId];
        }
    } catch {
    }

    return VANILLA_G_SI;
}

// this tracks and overrides gravity for a single entity
export class Gravity {
    static #log = new WeakMap();

    // this checks if a gravity value is valid, including 0 for zero-g
    static canSet(value) {
        return typeof value === "number" && Number.isFinite(value) && value >= 0;
    }

    // this gets or creates the gravity wrapper for an entity
    static of(entity) {
        if (!entity || (typeof entity !== "object" && typeof entity !== "function")) {
            return new Gravity(null);
        }
        let instance = this.#log.get(entity);
        if (!instance) {
            instance = new Gravity(entity);
            this.#log.set(entity, instance);
        }
        return instance;
    }

    constructor(entity) {
        this._entity = entity ?? null;
        this._tempValue = undefined;
    }

    get entity() {
        return this._entity;
    }

    canSet(value) {
        return Gravity.canSet(value);
    }

    // this gets effective gravity from temp override, dynamic property, or dimension
    get value() {
        if (Gravity.canSet(this._tempValue)) {
            return this._tempValue;
        }
        const entity = this._entity;
        if (entity && entity.isValid !== false && typeof entity.getDynamicProperty === "function") {
            try {
                const prop = entity.getDynamicProperty(GRAVITY_PROPERTY_KEY);
                if (Gravity.canSet(prop)) {
                    return prop === 0 ? 0 : prop;
                }
            } catch {
            }
        }
        return getDimensionGravitySI(entity);
    }

    // this saves a custom gravity value on the entity
    set(value) {
        if (!this.canSet(value)) {
            return false;
        }
        const normalized = value === 0 ? 0 : value;
        const entity = this._entity;
        if (!entity || entity.isValid === false || typeof entity.setDynamicProperty !== "function") {
            return false;
        }
        try {
            entity.setDynamicProperty(GRAVITY_PROPERTY_KEY, normalized);
            return true;
        } catch {
            return false;
        }
    }

    // this sets a temporary in-memory gravity override
    setTemp(value) {
        if (!this.canSet(value)) {
            return false;
        }
        this._tempValue = value === 0 ? 0 : value;
        return true;
    }

    // this clears the temporary gravity override
    clearTemp() {
        this._tempValue = undefined;
    }

    // this clears both temp and saved gravity overrides
    reset() {
        this._tempValue = undefined;
        const entity = this._entity;
        if (entity && entity.isValid !== false && typeof entity.setDynamicProperty === "function") {
            try {
                entity.setDynamicProperty(GRAVITY_PROPERTY_KEY, undefined);
            } catch {
            }
        }
    }

    get isZeroG() {
        return this.value <= ZERO_G_THRESHOLD_SI;
    }

    get isMicroG() {
        return this.value <= MICRO_G_THRESHOLD_SI;
    }

    get isVanilla() {
        return isVanillaGravitySI(this.value);
    }

    get engineG() {
        return siToEngineG(this.value);
    }

    get profile() {
        return getProfileForGravitySI(this.value);
    }
}

// this predicts next tick vertical speed under vanilla gravity
export function clientNext(vy, g0 = G0, d0 = D0) {
    return (vy - g0) * d0;
}

// this predicts next tick vertical speed under a gravity profile
export function targetNext(vy, profile) {
    return Math.max(-profile.terminal, (vy - profile.g) * profile.drag);
}

// this calculates the vertical impulse needed to match target gravity
export function impulseFor(vy, profile) {
    return targetNext(vy, profile) - clientNext(vy);
}

// this calculates counter-gravity and drag impulse scaled for an entity spec
export function verticalImpulse(vy, profile, spec = DEFAULT_ENTITY_PHYSICS_SPEC) {
    const g0 = spec?.g0 ?? G0;
    const d0 = spec?.d0 ?? D0;
    const targetG = g0 * (profile.g / G0);
    const dg = (g0 - targetG) * profile.drag;
    const dd = (profile.drag - d0) * (vy - g0);
    let dy = dg + dd;

    const predictedVy = (vy - g0) * d0 + dy;
    if (predictedVy < -profile.terminal) {
        dy += -profile.terminal - predictedVy;
    }
    return dy;
}

// this gives a small safe lift boost on jump takeoff
export function takeoffCatchUp(profile) {
    const raw = Math.max(0, (G0 - profile.g) * D0);
    return Math.min(raw, GROUND_SAFE_IMPULSE);
}

// this calculates starting upward jump speed with jump boost
export function takeoffVelocity(amplifier) {
    if (amplifier === null || amplifier === undefined || amplifier < 0) {
        return JUMP_V0;
    }
    return JUMP_V0 + JUMP_BOOST_BONUS * (amplifier + 1);
}

// this simulates how high a jump reaches under vanilla gravity
export function jumpApex(v0) {
    let y = 0;
    let vy = v0;
    while (vy > 0) {
        y += vy;
        vy = (vy - G0) * D0;
    }
    return y;
}

// this calculates how high a standing jump should reach for a gravity value
export function targetApex(g) {
    const clamped = Math.max(g, 0.0004);
    const raw = jumpApex(JUMP_V0) * Math.pow(G0 / clamped, 0.75);
    const r = raw / APEX_EASE_CEILING;
    return raw / Math.sqrt(1 + r * r);
}

// this simulates jump height when pulsing 1-tick levitation
export function liftApex(v0, amplifier, ticks, latencyTicks = 0) {
    const targetVy = LEVITATION_SPEED_PER_LEVEL * (amplifier + 1);
    let y = 0;
    let vy = v0;
    for (let t = 0; t < latencyTicks; t++) {
        y += vy;
        vy = (vy - G0) * D0;
    }
    for (let t = 0; t < ticks; t++) {
        y += vy;
        vy += (targetVy - vy) * LEVITATION_LERP;
    }
    while (vy > 0) {
        y += vy;
        vy = (vy - G0) * D0;
    }
    return y;
}

// this picks the closest jump boost level for moderate low gravity
function solveJumpBoostOnly(g, wantApex) {
    let bestAmp = null;
    let bestErr = Math.abs(jumpApex(JUMP_V0) - wantApex);
    for (let amp = 0; amp <= MAX_JUMP_BOOST_AMPLIFIER; amp++) {
        const err = Math.abs(jumpApex(takeoffVelocity(amp)) - wantApex);
        if (err < bestErr) {
            bestErr = err;
            bestAmp = amp;
        }
    }
    return bestAmp;
}

// this picks the best levitation level and pulse duration for low-g jumps
function solveLiftPlan(g, v0, wantApex) {
    const rawRise = Math.round(Math.sqrt((2 * wantApex) / Math.max(g, 1e-6)));
    const idealRiseTicks = Math.min(MAX_LIFT_TICKS, Math.max(MIN_LIFT_TICKS, rawRise));

    let bestAmp = 0;
    let bestDuration = MIN_LIFT_TICKS;
    let bestScore = Infinity;

    for (let amp = 0; amp <= MAX_LIFT_AMPLIFIER; amp++) {
        let bestT = MIN_LIFT_TICKS;
        let bestApexErr = Infinity;
        for (let t = MIN_LIFT_TICKS; t <= MAX_LIFT_TICKS; t++) {
            const err = Math.abs(liftApex(v0, amp, t, LOCAL_LIFT_LATENCY_TICKS) - wantApex);
            if (err < bestApexErr) {
                bestApexErr = err;
                bestT = t;
            }
        }
        const achieved = liftApex(v0, amp, bestT, LOCAL_LIFT_LATENCY_TICKS);
        const totalRise = bestT + LOCAL_LIFT_LATENCY_TICKS;
        const score = APEX_ERROR_WEIGHT_TICKS * Math.abs(achieved - wantApex) + Math.abs(totalRise - idealRiseTicks);
        if (score < bestScore) {
            bestScore = score;
            bestAmp = amp;
            bestDuration = bestT;
        }
    }

    return Object.freeze({
        amplifier: bestAmp,
        durationTicks: bestDuration
    });
}

// this figures out which 1-tick effects a player needs for a gravity value
export function solvePlayerEffects(gSI) {
    const normalized = normalizeGravitySI(gSI);
    const cacheKey = Math.round(normalized * 10000);
    const cached = effectsCache.get(cacheKey);
    if (cached) return cached;

    const zeroG = normalized <= ZERO_G_THRESHOLD_SI;
    const microG = normalized <= MICRO_G_THRESHOLD_SI;
    const isVanilla = isVanillaGravitySI(normalized);
    const g = siToEngineG(normalized);

    let slowFallingAmp = null;
    let jumpBoostAmp = null;
    let lift = null;

    if (zeroG) {
        // use 1-tick slow falling in 0g to block fall damage and cut pull
        slowFallingAmp = 0;
    } else if (!isVanilla && g < G0 * 0.95) {
        const want = targetApex(g);
        if (g < SLOW_FALLING_BELOW) {
            slowFallingAmp = 0;
            // small takeoff boost so the jump feels snappy before lift kicks in
            jumpBoostAmp = want >= 4.0 ? 1 : 0;
            lift = solveLiftPlan(g, takeoffVelocity(jumpBoostAmp), want);
        } else {
            jumpBoostAmp = solveJumpBoostOnly(g, want);
        }
    }

    const result = Object.freeze({
        zeroG,
        microG,
        slowFallingAmp,
        jumpBoostAmp,
        lift
    });

    if (effectsCache.size >= MAX_CACHE_ENTRIES) {
        effectsCache.clear();
    }
    effectsCache.set(cacheKey, result);
    return result;
}

// this builds and caches the full gravity profile for an m/s^2 value
export function getProfileForGravitySI(gSI) {
    const normalized = normalizeGravitySI(gSI);
    const cacheKey = Math.round(normalized * 10000);
    const cached = profileCache.get(cacheKey);
    if (cached) return cached;

    const g = siToEngineG(normalized);
    const isZeroG = normalized <= ZERO_G_THRESHOLD_SI;
    const isMicroG = normalized <= MICRO_G_THRESHOLD_SI;
    const isVanilla = isVanillaGravitySI(normalized);
    const isLowG = !isVanilla && normalized < VANILLA_G_SI;
    const isVenus = Math.abs(normalized - VENUS_G_SI) < VENUS_TOLERANCE_SI;

    let drag;
    let terminal;

    if (isZeroG) {
        drag = 1.0;
        terminal = 0.25;
    } else if (isMicroG) {
        drag = 0.998;
        terminal = 0.5;
    } else if (isVenus) {
        drag = VENUS_DRAG;
        terminal = VENUS_TERMINAL;
    } else if (isVanilla) {
        drag = D0;
        terminal = VANILLA_TERMINAL;
    } else {
        drag = D0;
        if (normalized <= 2.0) {
            terminal = 2.0;
        } else if (normalized <= 4.5) {
            terminal = 3.0;
        } else {
            const naturalTerminal = (g * drag) / (1 - drag);
            terminal = Math.max(0.5, Math.min(VANILLA_TERMINAL * 2, naturalTerminal));
        }
    }

    const profile = Object.freeze({
        gSI: normalized,
        g,
        drag,
        terminal,
        isZeroG,
        isMicroG,
        isLowG,
        isVanilla,
        effects: solvePlayerEffects(normalized)
    });

    if (profileCache.size >= MAX_CACHE_ENTRIES) {
        profileCache.clear();
    }
    profileCache.set(cacheKey, profile);
    return profile;
}
