// Planetary gravity, native player.json 0-G, entity/projectile scaling, and Java Galacticraft fall damage.

import {
    world, system, EntityDamageCause, EquipmentSlot, GameMode, InputButton, ButtonState
} from "@minecraft/server";

export const EFFECT_DURATION_TICKS = 1;
export const SPACE_DIMENSIONS = Object.freeze([
    "cosmos:moon", "cosmos:mars", "cosmos:venus", "cosmos:asteroids", "cosmos:space_stations"
]);

const G0 = 0.08, D0 = 0.98, VANILLA_G_SI = 9.81, SLOW_FALLING_G = 0.01;
const GRAVITY_PROP = "sert:gravity";
const BASE_PROJ_G_PROP = "cosmos:base_proj_g";
const BASE_PROJ_INERTIA_PROP = "cosmos:base_proj_inertia";
const ZERO_G_ENABLE_EVENT = "cosmos:enable_zero_g";
const ZERO_G_DISABLE_EVENT = "cosmos:disable_zero_g";

const SPACE_DIM_SET = new Set(SPACE_DIMENSIONS);
const DIM_GRAVITY_SI = { "cosmos:moon": 1.62, "cosmos:mars": 3.72, "cosmos:venus": 8.87, "cosmos:asteroids": 0.05, "cosmos:space_stations": 0.0 };

const EXCLUDED_TYPES = new Set([
    "cosmos:sky_box", "cosmos:cosmos_sky_box", "cosmos:lander", "cosmos:landing_balloons",
    "cosmos:rocket_tier_1", "cosmos:rocket_tier_2", "cosmos:rocket_tier_3"
]);
const STATIC_TYPES = new Set([
    "cosmos:parachest", "cosmos:inv_ent", "cosmos:player_seat", "cosmos:astro_miner",
    "cosmos:astro_miner_base", "cosmos:cargo_rocket", "cosmos:gengrapple", "cosmos:vgrapple",
    "cosmos:dishbase", "cosmos:nasa_workbench", "cosmos:treasure_chest", "cosmos:hydraulic_platform"
]);
const NON_LIVING_TYPES = new Set([
    "minecraft:item", "minecraft:xp_orb", "minecraft:tnt", "minecraft:falling_block",
    "minecraft:boat", "minecraft:chest_boat", "minecraft:minecart", "minecraft:chest_minecart",
    "minecraft:hopper_minecart", "minecraft:tnt_minecart", "minecraft:command_block_minecart",
    "cosmos:parachute_chest_entity", "cosmos:moon_buggy"
]);
const FALL_IMMUNE_TYPES = new Set([
    "minecraft:chicken", "minecraft:cat", "minecraft:ocelot", "minecraft:iron_golem", "minecraft:snow_golem",
    "minecraft:blaze", "minecraft:ghast", "minecraft:happy_ghast", "minecraft:phantom", "minecraft:bat",
    "minecraft:bee", "minecraft:parrot", "minecraft:vex", "minecraft:allay", "minecraft:wither",
    "minecraft:ender_dragon", "minecraft:shulker", "minecraft:breeze", "minecraft:slime", "minecraft:magma_cube",
    "minecraft:armor_stand", "cosmos:parachute_chest_entity", "cosmos:moon_buggy", "cosmos:fallen_meteor",
    "cosmos:grapple_general", "cosmos:grapple_visual", ...STATIC_TYPES
]);
const FALL_RESET_BLOCKS = new Set([
    "minecraft:water", "minecraft:flowing_water", "minecraft:bubble_column", "minecraft:web", "minecraft:cobweb",
    "minecraft:powder_snow", "minecraft:scaffolding", "minecraft:sweet_berry_bush", "minecraft:ladder",
    "minecraft:vine", "minecraft:twisting_vines", "minecraft:weeping_vines", "minecraft:cave_vines",
    "minecraft:cave_vines_body_with_berries", "minecraft:cave_vines_head_with_berries"
]);
const ARMOR_SLOTS = [EquipmentSlot.Head, EquipmentSlot.Chest, EquipmentSlot.Legs, EquipmentSlot.Feet];

const playerStates = new Map();
const zeroGRestoredIds = new Set();
const fallStates = new Map();
const trackedEntities = new Map();
const entityMeta = new Map();
const profileCache = new Map();
let initialized = false;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const isSpaceDim = (id) => typeof id === "string" && SPACE_DIM_SET.has(id);

function getEntitySpec(typeId) {
    if (typeId === "minecraft:item" || typeId === "cosmos:parachute_chest_entity") return { g0: 0.04, d0: D0, maxZeroG: 0.25 };
    if (typeId === "minecraft:xp_orb") return { g0: 0.03, d0: D0, maxZeroG: 0.25 };
    if (typeId === "minecraft:chicken") return { g0: 0.032, d0: D0, maxZeroG: 0.35 };
    if (typeId === "minecraft:tnt" || typeId === "minecraft:falling_block") return { g0: 0.04, d0: D0, maxZeroG: 0.4 };
    if (NON_LIVING_TYPES.has(typeId) && typeId !== "cosmos:moon_buggy") return { g0: 0.04, d0: D0, maxZeroG: 0.35 };
    return { g0: G0, d0: D0, maxZeroG: 0.5 };
}

function isExcluded(entity) {
    try {
        if (!entity?.isValid || EXCLUDED_TYPES.has(entity.typeId)) return true;
        return Boolean(entity.hasTag?.("cosmos_no_gravity") || entity.hasTag?.("gravity_disabled"));
    } catch { return true; }
}

function getDimensionGravitySI(entity) {
    if (!entity || typeof entity !== "object") return VANILLA_G_SI;
    try {
        const g = entity.getPlanet?.()?.gravity;
        if (typeof g === "number" && Number.isFinite(g) && g >= 0) return g === 0 ? 0 : g;
    } catch {}
    try {
        const id = entity.dimension?.id;
        if (id && id in DIM_GRAVITY_SI) return DIM_GRAVITY_SI[id];
    } catch {}
    return VANILLA_G_SI;
}

export class Gravity {
    static #cache = new WeakMap();
    static canSet(v) { return typeof v === "number" && Number.isFinite(v) && v >= 0; }
    static of(entity) {
        if (!entity || typeof entity !== "object") return new Gravity(null);
        return this.#cache.get(entity) ?? this.#cache.set(entity, new Gravity(entity)).get(entity);
    }
    constructor(entity) { this._entity = entity ?? null; this._temp = undefined; }
    get entity() { return this._entity; }
    canSet(v) { return Gravity.canSet(v); }
    get value() {
        if (Gravity.canSet(this._temp)) return this._temp;
        try {
            const p = this._entity?.isValid !== false ? this._entity?.getDynamicProperty?.(GRAVITY_PROP) : undefined;
            if (Gravity.canSet(p)) return p === 0 ? 0 : p;
        } catch {}
        return getDimensionGravitySI(this._entity);
    }
    set(v) {
        if (!Gravity.canSet(v) || !this._entity?.setDynamicProperty) return false;
        try { this._entity.setDynamicProperty(GRAVITY_PROP, v === 0 ? 0 : v); return true; } catch { return false; }
    }
    setTemp(v) { if (!Gravity.canSet(v)) return false; this._temp = v === 0 ? 0 : v; return true; }
    clearTemp() { this._temp = undefined; }
    reset() { this._temp = undefined; try { this._entity?.setDynamicProperty?.(GRAVITY_PROP, undefined); } catch {} }
    get isZeroG() { return this.value <= 0.001; }
    get isVanilla() { return Math.abs(this.value - VANILLA_G_SI) < 0.05 || this.value === 9.8; }
    get profile() { return getProfileForGravitySI(this.value); }
}

export function getProfileForGravitySI(rawG) {
    const gSI = typeof rawG === "number" && Number.isFinite(rawG) ? Math.max(0, rawG) : VANILLA_G_SI;
    const key = Math.round(gSI * 1000);
    const cached = profileCache.get(key);
    if (cached) return cached;

    const isZeroG = gSI <= 0.001;
    const isMicroG = !isZeroG && gSI <= 0.15;
    const isVanilla = Math.abs(gSI - VANILLA_G_SI) < 0.05 || gSI === 9.8;
    const isLowG = !isVanilla && gSI < VANILLA_G_SI;
    const isVenus = Math.abs(gSI - 8.87) < 0.05;
    const g = isZeroG ? 0 : G0 * (gSI / VANILLA_G_SI);
    const drag = isZeroG ? 1.0 : isMicroG ? 0.998 : isVenus ? 0.96 : D0;
    const terminal = isZeroG ? 0.25 : isMicroG ? 0.5 : isVenus ? 1.2 : isVanilla ? 3.92
        : gSI <= 2.0 ? 2.0 : gSI <= 4.5 ? 3.0 : clamp((g * drag) / (1 - drag), 0.5, 7.84);

    let slowFallingAmp = null, jumpBoostAmp = null, lift = null;
    if (isMicroG) {
        slowFallingAmp = 0; jumpBoostAmp = 1; lift = { amp: 2, ticks: 192 };
    } else if (!isZeroG && isLowG && g < G0 * 0.5) {
        slowFallingAmp = 0;
        const lunar = gSI <= 2.5;
        jumpBoostAmp = lunar ? 1 : 0;
        const ticks = Math.abs(gSI - 1.62) < 0.15 ? 21 : Math.abs(gSI - 3.72) < 0.15 ? 8
            : clamp(Math.round(30 * Math.pow(0.0132 / Math.max(g, 0.002), 0.65)), 5, 40);
        lift = { amp: lunar ? 1 : 0, ticks };
    } else if (!isZeroG && isLowG && g < G0 * 0.85) {
        jumpBoostAmp = clamp(Math.round((G0 / g - 1) * 0.8), 0, 2);
    }

    const profile = Object.freeze({
        gSI, g, drag, terminal, isZeroG, isMicroG, isLowG, isVanilla,
        effects: Object.freeze({ zeroG: isZeroG, microG: isMicroG, slowFallingAmp, jumpBoostAmp, lift })
    });
    if (profileCache.size >= 128) profileCache.clear();
    profileCache.set(key, profile);
    return profile;
}

// --- Fall damage (Java Galacticraft reference) ---
// Reference: micdoodle8/Galacticraft EventHandlerGC.java#onEntityFall:
//   event.setDistance(event.getDistance() * ((IGalacticraftWorldProvider) world.provider).getFallDamageModifier());
//   WorldProviderMoon = 0.18F, WorldProviderMars = 0.38F, WorldProviderAsteroids = 0.10F
// Reference: TeamGalacticraft/Galacticraft LivingEntityMixin.java#gc$adjustSafeFallDistance & #gc$adjustFallDamage:
//   SAFE_FALL_DISTANCE = 3.0 / gravityRatio; damage = ceil((distance - safe) * gravityRatio) = ceil(distance * gravityRatio - 3.0)
// Reference: Vanilla net.minecraft.entity.EntityLivingBase#fall(float distance, float damageMultiplier):
//   int dmg = MathHelper.ceil((distance - 3.0F - jumpBoostBonus) * damageMultiplier)
function getFallDamageModifier(gSI) {
    if (gSI <= 0.001) return 0;
    if (gSI <= 0.15) return 0.10;                 // WorldProviderAsteroids.getFallDamageModifier()
    if (Math.abs(gSI - 1.62) < 0.15) return 0.18; // WorldProviderMoon.getFallDamageModifier()
    if (Math.abs(gSI - 3.72) < 0.15) return 0.38; // WorldProviderMars.getFallDamageModifier()
    return gSI / VANILLA_G_SI;                    // LivingEntityMixin.java (Venus 8.87/9.81 = 0.904)
}

function getBlockFallMult(block) {
    if (!block) return 1.0;
    try {
        if (block.isWaterlogged) return 0;
        const id = block.typeId;
        if (FALL_RESET_BLOCKS.has(id) || id === "minecraft:slime" || id === "minecraft:slime_block") return 0;
        if (id === "minecraft:hay_block" || id === "minecraft:honey_block") return 0.2;
        if (id === "minecraft:bed" || id?.endsWith("_bed")) return 0.5;
    } catch {}
    return 1.0;
}

export function computeHeightFallDamage(fallHeight, profile, entity = null, blockMult = 1.0) {
    if (!Number.isFinite(fallHeight) || fallHeight <= 0 || !Number.isFinite(blockMult) || blockMult <= 0) return 0;
    const p = profile ?? (entity ? getProfileForGravitySI(Gravity.of(entity).value) : null);
    if (!p || p.isZeroG) return 0;
    try { if ((entity?.getEffect?.("slow_falling")?.duration ?? 0) > 5) return 0; } catch {}

    const mod = getFallDamageModifier(p.gSI);
    if (mod <= 0) return 0;

    let jumpBonus = 0;
    try {
        const jb = entity?.getEffect?.("jump_boost");
        if (jb && jb.duration > 2 && jb.amplifier >= 0) jumpBonus = jb.amplifier + 1;
    } catch {}

    const excess = fallHeight * mod - 3.0 - jumpBonus;
    if (excess <= 0) return 0;

    let dmg = Math.ceil(excess) * blockMult;
    if (entity) {
        let epf = 0;
        try {
            const eq = entity.getComponent?.("minecraft:equippable");
            for (const slot of ARMOR_SLOTS) {
                const ench = eq?.getEquipment(slot)?.getComponent?.("minecraft:enchantable");
                if (!ench) continue;
                epf += ench.getEnchantment("protection")?.level ?? 0;
                if (slot === EquipmentSlot.Feet) epf += (ench.getEnchantment("feather_falling")?.level ?? 0) * 3;
            }
        } catch {}
        if (epf > 0) dmg = (dmg * (25 - Math.min(20, epf))) / 25;
        try {
            const res = entity.getEffect?.("resistance");
            if (res && res.amplifier >= 0) dmg = (dmg * Math.max(0, 4 - res.amplifier)) / 5;
        } catch {}
    }
    const finalDmg = Math.floor(dmg + 1e-9);
    return finalDmg >= 1 ? finalDmg : 0;
}

function isEntityFallManaged(entity) {
    try { return isSpaceDim(entity.dimension?.id) || !Gravity.of(entity).isVanilla; } catch { return false; }
}

function updateFallTracker(entity, profile) {
    if (!entity?.isValid || isExcluded(entity) || FALL_IMMUNE_TYPES.has(entity.typeId)) { fallStates.delete(entity?.id); return; }
    try {
        const hp = entity.getComponent?.("minecraft:health");
        if (!hp || hp.currentValue <= 0 || entity.getComponent?.("minecraft:can_fly") ||
            entity.getComponent?.("minecraft:type_family")?.hasTypeFamily?.("machine")) {
            fallStates.delete(entity.id); return;
        }
    } catch { return; }

    let loc, dimId, onGround;
    try { loc = entity.location; dimId = entity.dimension?.id ?? ""; onGround = Boolean(entity.isOnGround); } catch { return; }
    if (!isEntityFallManaged(entity)) { fallStates.delete(entity.id); return; }

    const exempt = profile.isZeroG || entity.isInWater || entity.isSwimming || entity.isClimbing ||
        Boolean(entity.isFlying) || Boolean(entity.isGliding) || Boolean(entity.getComponent?.("minecraft:riding")) ||
        (entity.typeId === "minecraft:player" && (entity.getGameMode?.() === GameMode.Creative || entity.getGameMode?.() === GameMode.Spectator));

    let st = fallStates.get(entity.id);
    if (!st || dimId !== st.dimId || exempt) {
        fallStates.set(entity.id, { wasOnGround: onGround, startY: loc.y, falling: !onGround && !exempt, lastY: loc.y, dimId });
        return;
    }

    if (!onGround) {
        try {
            const b = entity.dimension.getBlock({ x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) });
            if (b && (b.isWaterlogged || FALL_RESET_BLOCKS.has(b.typeId))) {
                st.startY = loc.y; st.falling = false; st.wasOnGround = false; st.lastY = loc.y; return;
            }
        } catch {}
        if (st.wasOnGround) { st.startY = Math.max(st.lastY, loc.y); st.falling = true; }
        else if (loc.y - st.lastY > 8.0 || !st.falling) { st.startY = loc.y; st.falling = true; }
        else if (loc.y > st.startY) st.startY = loc.y;
        st.wasOnGround = false; st.lastY = loc.y;
        return;
    }

    if (!st.wasOnGround && st.falling) {
        const height = Math.max(0, st.startY - loc.y);
        let mult = 1.0;
        try {
            const bx = Math.floor(loc.x), bz = Math.floor(loc.z);
            mult = Math.min(
                getBlockFallMult(entity.dimension.getBlock({ x: bx, y: Math.floor(loc.y), z: bz })),
                getBlockFallMult(entity.dimension.getBlock({ x: bx, y: Math.floor(loc.y - 0.2), z: bz }))
            );
        } catch {}
        const dmg = computeHeightFallDamage(height, profile, entity, mult);
        if (dmg >= 1) { try { entity.applyDamage(dmg, { cause: EntityDamageCause.override }); } catch {} }
    }
    st.wasOnGround = true; st.startY = loc.y; st.falling = false; st.lastY = loc.y;
}

// --- Player physics (native player.json 0-G + 1-tick planetary effects) ---
function addOneTickEffect(entity, id, amp = 0) {
    try { entity.addEffect(id, EFFECT_DURATION_TICKS, { amplifier: clamp(Math.floor(amp), 0, 255), showParticles: false }); return true; } catch { return false; }
}

function impulseY(entity, dy) {
    if (!Number.isFinite(dy) || Math.abs(dy) < 1e-6) return true;
    try { entity.applyImpulse({ x: 0, y: dy, z: 0 }); return true; } catch { return false; }
}

function setZeroGPhysics(player, st, enabled) {
    if (!player?.isValid) return false;
    if (st && st.zeroGActive === enabled) return true;
    try {
        player.triggerEvent(enabled ? ZERO_G_ENABLE_EVENT : ZERO_G_DISABLE_EVENT);
        if (enabled) zeroGRestoredIds.delete(player.id);
        else zeroGRestoredIds.add(player.id);
        if (st) {
            st.zeroGActive = enabled;
            if (!enabled) { st.zeroGTarget = "hover"; st.zeroGCommandedVy = 0; st.zeroGCooldown = 0; st.zeroGBlocked = false; st.zeroGRetry = false; }
        }
        return true;
    } catch { return false; }
}

function disableZeroGPhysics(player, force = false) {
    if (!player?.isValid) return;
    const st = playerStates.get(player.id);
    if (force || st?.zeroGActive || !zeroGRestoredIds.has(player.id)) {
        try { player.triggerEvent(ZERO_G_DISABLE_EVENT); zeroGRestoredIds.add(player.id); } catch {}
    }
    if (st) { st.zeroGActive = false; st.zeroGTarget = "hover"; st.zeroGCommandedVy = 0; st.zeroGCooldown = 0; st.zeroGBlocked = false; st.zeroGRetry = false; }
}

function isVerticalPathClear(player, loc, wantVy) {
    try {
        const y = Math.floor(wantVy > 0 ? loc.y + 1.85 : loc.y - 0.05);
        for (const ox of [-0.28, 0.28]) {
            for (const oz of [-0.28, 0.28]) {
                const b = player.dimension.getBlock({ x: Math.floor(loc.x + ox), y, z: Math.floor(loc.z + oz) });
                if (b && !b.isAir) return false;
            }
        }
        return true;
    } catch { return true; }
}

function tickZeroG(player, st, loc, vy, jumpHeld, sneakHeld) {
    st.liftTicks = 0; st.liftElapsed = 0;
    if (!st.zeroGActive) {
        if (!setZeroGPhysics(player, st, true)) { addOneTickEffect(player, "slow_falling", 0); return; }
        st.zeroGTarget = "hover"; st.zeroGCommandedVy = vy; st.zeroGCooldown = 0; st.zeroGRetryCd = 0; st.zeroGBlocked = false; st.zeroGRetry = false;
    }
    if (st.zeroGCooldown > 0) st.zeroGCooldown--;
    if (st.zeroGRetryCd > 0) st.zeroGRetryCd--;

    const wantMode = jumpHeld && !sneakHeld ? "ascent" : sneakHeld && !jumpHeld ? "descent" : "hover";
    const wantVy = wantMode === "ascent" ? 0.16 : wantMode === "descent" ? -0.16 : 0;

    if (wantMode !== st.zeroGTarget) {
        const baseVy = st.zeroGCooldown > 0 && !st.zeroGBlocked && !st.zeroGRetry ? st.zeroGCommandedVy : vy;
        const delta = clamp(wantVy - baseVy, -0.35, 0.35);
        st.zeroGTarget = wantMode; st.zeroGCommandedVy = wantVy; st.zeroGRetryCd = 0; st.zeroGBlocked = false; st.zeroGRetry = false;
        if (Math.abs(delta) > 0.008) { impulseY(player, delta); st.zeroGCooldown = 4; }
        return;
    }
    if (st.zeroGCooldown > 0) return;

    if (wantMode === "hover") {
        st.zeroGBlocked = false; st.zeroGRetry = false;
        if (Math.abs(vy) <= 0.008) { st.zeroGCommandedVy = 0; return; }
        st.zeroGCommandedVy = 0;
        impulseY(player, clamp(-vy, -0.35, 0.35));
        st.zeroGCooldown = 4;
        return;
    }

    st.zeroGCommandedVy = vy;
    if (Math.abs(vy - wantVy) <= 0.025) { st.zeroGBlocked = false; st.zeroGRetry = false; return; }

    if (Math.abs(loc.y - st.prevY) < 0.003 && Math.abs(vy) < 0.008) {
        if (!st.zeroGBlocked) { st.zeroGBlocked = true; st.bx = loc.x; st.bz = loc.z; return; }
        const moved = (loc.x - st.bx) ** 2 + (loc.z - st.bz) ** 2 >= 0.0064;
        if (st.zeroGRetryCd === 0 && (moved || isVerticalPathClear(player, loc, wantVy))) {
            st.bx = loc.x; st.bz = loc.z; st.zeroGRetryCd = 6; st.zeroGRetry = true;
            impulseY(player, clamp(wantVy - vy, -0.35, 0.35));
            st.zeroGCommandedVy = wantVy; st.zeroGCooldown = 4;
        }
        return;
    }

    st.zeroGBlocked = false; st.zeroGRetry = false;
    impulseY(player, clamp(wantVy - vy, -0.35, 0.35));
    st.zeroGCommandedVy = wantVy; st.zeroGCooldown = 4;
}

function tickPlayerPhysics(player, profile) {
    let loc, vy, onGround, dimId;
    try { loc = player.location; vy = player.getVelocity().y; onGround = Boolean(player.isOnGround); dimId = player.dimension?.id ?? ""; } catch { return; }
    let st = playerStates.get(player.id);
    if (!st) {
        st = { wasOnGround: onGround, prevY: loc.y, dimId, liftTicks: 0, liftAmp: 0, liftElapsed: 0, zeroGActive: false, zeroGTarget: "hover", zeroGCommandedVy: 0, zeroGCooldown: 0, zeroGRetryCd: 0, zeroGBlocked: false, zeroGRetry: false, bx: 0, bz: 0 };
        playerStates.set(player.id, st);
    }
    if (st.dimId !== dimId) {
        st.liftTicks = 0; st.liftElapsed = 0; st.dimId = dimId; st.prevY = loc.y; st.wasOnGround = onGround;
        if (st.zeroGActive) setZeroGPhysics(player, st, false);
    }

    const exempt = player.isFlying || player.isGliding || player.isSwimming || player.isInWater || player.isClimbing ||
        Boolean(player.getComponent?.("minecraft:riding")) || player.getGameMode?.() === GameMode.Spectator;
    if (profile.isVanilla || exempt) {
        st.liftTicks = 0;
        if (st.zeroGActive) setZeroGPhysics(player, st, false);
        st.wasOnGround = onGround; st.prevY = loc.y;
        return;
    }

    let jumpHeld = Boolean(player.isJumping), sneakHeld = Boolean(player.isSneaking);
    try {
        if (!jumpHeld) jumpHeld = player.inputInfo?.getButtonState?.(InputButton.Jump) === ButtonState.Pressed;
        if (!sneakHeld) sneakHeld = player.inputInfo?.getButtonState?.(InputButton.Sneak) === ButtonState.Pressed;
    } catch {}

    if (profile.isZeroG) { tickZeroG(player, st, loc, vy, jumpHeld, sneakHeld); st.wasOnGround = onGround; st.prevY = loc.y; return; }
    if (st.zeroGActive) setZeroGPhysics(player, st, false);
    const fx = profile.effects;

    if (!profile.isLowG) {
        st.liftTicks = 0;
        if (!onGround && profile.g > G0 + 1e-4) impulseY(player, -clamp((profile.g - G0) * D0, 0, 0.12));
        st.wasOnGround = onGround; st.prevY = loc.y;
        return;
    }

    if (onGround) {
        st.liftTicks = 0; st.liftElapsed = 0;
        if (fx.jumpBoostAmp !== null) addOneTickEffect(player, "jump_boost", fx.jumpBoostAmp);
        // Warm up 1-tick slow_falling on ground so stepping off a ledge has zero -0.08 activation delay.
        if (fx.slowFallingAmp !== null && !sneakHeld) addOneTickEffect(player, "slow_falling", fx.slowFallingAmp);
        st.wasOnGround = true; st.prevY = loc.y;
        return;
    }

    if (st.wasOnGround && (vy > 0.05 || jumpHeld) && fx.lift) { st.liftTicks = fx.lift.ticks; st.liftAmp = fx.lift.amp; st.liftElapsed = 0; }
    if (fx.jumpBoostAmp !== null) addOneTickEffect(player, "jump_boost", fx.jumpBoostAmp);

    if (st.liftTicks > 0) {
        const stalled = vy < -0.05 || (st.liftElapsed >= 2 && (loc.y - st.prevY) < 0.005 && vy < 0.02);
        if (stalled || (profile.isMicroG && sneakHeld)) {
            st.liftTicks = 0; st.liftElapsed = 0;
        } else {
            addOneTickEffect(player, "levitation", st.liftAmp);
            if (st.liftTicks === 1 && fx.slowFallingAmp !== null && !sneakHeld) addOneTickEffect(player, "slow_falling", fx.slowFallingAmp);
            st.liftTicks--; st.liftElapsed++; st.wasOnGround = false; st.prevY = loc.y;
            return;
        }
    }

    if (!sneakHeld) {
        if (fx.slowFallingAmp !== null) addOneTickEffect(player, "slow_falling", fx.slowFallingAmp);
        else if (profile.drag < D0 && vy < -profile.terminal) addOneTickEffect(player, "slow_falling", 0);
    }

    if (profile.isMicroG && !sneakHeld && vy < 0) {
        const driftMax = -clamp(Math.sqrt(Math.max(profile.g, 1e-4) * 2.5), 0.03, 0.08);
        const imp = clamp(Math.min(-0.002, Math.max(driftMax, (vy - profile.g) * profile.drag)) - (vy - SLOW_FALLING_G) * D0, 0, 0.025);
        if (imp > 1e-5) impulseY(player, imp);
    }
    st.wasOnGround = false; st.prevY = loc.y;
}

// --- Non-player entities & projectiles ---
function shouldTrackEntity(e) {
    try {
        if (!e?.isValid || e.typeId === "minecraft:player" || isExcluded(e) || STATIC_TYPES.has(e.typeId)) return false;
        const fam = e.getComponent?.("minecraft:type_family");
        if (fam?.hasTypeFamily?.("machine") || fam?.hasTypeFamily?.("rocket")) return false;
        return isSpaceDim(e.dimension.id) || !Gravity.of(e).isVanilla;
    } catch { return false; }
}

function trackEntity(e, spawnTick = -1000) {
    if (!shouldTrackEntity(e)) return;
    if (!trackedEntities.has(e.id)) entityMeta.set(e.id, { spawnTick, released: false });
    trackedEntities.set(e.id, e);
}

function refreshSpaceEntities() {
    for (const [id, e] of trackedEntities) if (!shouldTrackEntity(e)) { trackedEntities.delete(id); entityMeta.delete(id); }
    const dims = new Set();
    try {
        for (const p of world.getAllPlayers()) {
            const id = p?.isValid ? p.dimension?.id : null;
            if (id && (isSpaceDim(id) || id === "minecraft:the_end")) dims.add(id);
        }
    } catch { return; }
    for (const id of dims) {
        try { for (const e of world.getDimension(id).getEntities({ excludeTypes: ["minecraft:player"] })) trackEntity(e); } catch {}
    }
}

function tickEntityPhysics(entity, profile) {
    try {
        if (entity.knockback || entity.isInWater || entity.isSwimming ||
            entity.getComponent?.("minecraft:can_fly") || entity.getComponent?.("minecraft:riding")) return;
    } catch { return; }

    const proj = entity.getComponent?.("minecraft:projectile");
    if (proj) {
        const ratio = profile.gSI / VANILLA_G_SI;
        let baseG = entity.getDynamicProperty?.(BASE_PROJ_G_PROP);
        if (typeof baseG !== "number") { baseG = proj.gravity ?? 0.05; try { entity.setDynamicProperty(BASE_PROJ_G_PROP, baseG); } catch {} }
        try { proj.gravity = profile.isZeroG ? 0 : Math.max(0, baseG * ratio); } catch {}
        if (typeof proj.airInertia === "number") {
            let baseIn = entity.getDynamicProperty?.(BASE_PROJ_INERTIA_PROP);
            if (typeof baseIn !== "number") { baseIn = proj.airInertia; try { entity.setDynamicProperty(BASE_PROJ_INERTIA_PROP, baseIn); } catch {} }
            const targetIn = (profile.isZeroG || profile.isMicroG) ? 1.0
                : profile.drag < D0 ? clamp(baseIn * (profile.drag / D0), 0.85, 1.0)
                : Math.min(1.0, baseIn + (1 - baseIn) * (1 - ratio));
            try { proj.airInertia = targetIn; } catch {}
        }
        return;
    }

    let vy, onGround;
    try { vy = entity.getVelocity().y; onGround = Boolean(entity.isOnGround); } catch { return; }
    if (!Number.isFinite(vy)) return;
    const spec = getEntitySpec(entity.typeId);
    const resting = onGround && Math.abs(vy) < 0.005;
    const isNonLiving = NON_LIVING_TYPES.has(entity.typeId) || !entity.getComponent?.("minecraft:health");

    if (isNonLiving) {
        if (entity.typeId === "cosmos:parachute_chest_entity" && (entity.getEffect?.("slow_falling")?.duration ?? 0) > 1) return;
        if (profile.isZeroG) {
            if (resting) {
                const m = entityMeta.get(entity.id);
                if (m && !m.released && (entity.typeId === "minecraft:item" || entity.typeId === "minecraft:xp_orb") && system.currentTick - m.spawnTick <= 2) {
                    m.released = true; impulseY(entity, spec.g0 * spec.d0 + 0.035);
                }
                return;
            }
            impulseY(entity, spec.g0 - vy * (Math.abs(vy) > spec.maxZeroG ? 0.18 : 0.06));
            return;
        }
        if (resting) return;
    } else if (profile.isZeroG) {
        if (resting) return;
        const ex = vy > 0.01 ? vy - 0.01 : vy < -0.01 ? vy + 0.01 : 0;
        if (!impulseY(entity, clamp(spec.g0 * spec.d0 - 0.12 * ex, 0, 0.14))) addOneTickEffect(entity, "slow_falling", 0);
        return;
    } else {
        if (onGround && profile.gSI <= 4.5) addOneTickEffect(entity, "jump_boost", profile.gSI <= 2.0 ? 2 : 1);
        if (resting) return;
        if (profile.gSI <= 2.0 && vy < -0.02 && addOneTickEffect(entity, "slow_falling", 0)) return;
        if (vy < -0.15 && profile.gSI <= 4.5) {
            try {
                const hit = entity.dimension.getBlockFromRay(entity.location, { x: 0, y: -1, z: 0 }, { maxDistance: Math.ceil(-vy * 3), includePassableBlocks: false });
                if (hit && entity.location.y - (hit.block.location.y + (hit.faceLocation?.y ?? 1)) < -vy * 2.5 && addOneTickEffect(entity, "slow_falling", 0)) return;
            } catch {}
        }
    }

    const ratio = profile.gSI / VANILLA_G_SI;
    let dy = (spec.g0 - spec.g0 * ratio) * spec.d0;
    if (profile.drag < spec.d0 && vy < 0) dy += (profile.drag - spec.d0) * (vy - spec.g0);
    const maxUp = profile.drag < spec.d0 ? Math.max(spec.g0 * spec.d0, -(vy - spec.g0) * spec.d0) : spec.g0 * spec.d0;
    dy = clamp(dy, 0, maxUp);
    const nextVy = (vy - spec.g0) * spec.d0 + dy;
    if (nextVy < -profile.terminal) dy += -profile.terminal - nextVy;
    if (vy < 0 && (vy - spec.g0) * spec.d0 + dy > 0) dy = Math.max(0, -(vy - spec.g0) * spec.d0);
    impulseY(entity, dy);
}

// --- Lifecycle & main tick ---
export function initGravitySystem() {
    if (initialized) return;
    initialized = true;

    world.beforeEvents.entityHurt.subscribe((ev) => {
        if (ev.damageSource?.cause === EntityDamageCause.fall && ev.hurtEntity && isEntityFallManaged(ev.hurtEntity)) ev.cancel = true;
    }, { allowedDamageCauses: [EntityDamageCause.fall] });

    world.afterEvents.entitySpawn.subscribe((ev) => { if (ev.entity) trackEntity(ev.entity, system.currentTick); });
    world.afterEvents.entityLoad.subscribe((ev) => { if (ev.entity) trackEntity(ev.entity); });
    world.afterEvents.entityRemove.subscribe((ev) => { trackedEntities.delete(ev.removedEntityId); entityMeta.delete(ev.removedEntityId); fallStates.delete(ev.removedEntityId); });
    world.afterEvents.entityDie.subscribe((ev) => { const id = ev.deadEntity?.id; if (id) { trackedEntities.delete(id); entityMeta.delete(id); fallStates.delete(id); } });
    world.afterEvents.playerLeave.subscribe((ev) => { if (ev.playerId) { playerStates.delete(ev.playerId); zeroGRestoredIds.delete(ev.playerId); fallStates.delete(ev.playerId); } });
    world.afterEvents.playerSpawn.subscribe((ev) => { if (ev.player?.isValid && !getProfileForGravitySI(Gravity.of(ev.player).value).isZeroG) disableZeroGPhysics(ev.player, true); });
    world.afterEvents.playerDimensionChange.subscribe((ev) => { if (ev.player) { disableZeroGPhysics(ev.player, true); playerStates.delete(ev.player.id); fallStates.delete(ev.player.id); } });
    world.afterEvents.worldLoad?.subscribe(() => refreshSpaceEntities());
    try { system.run(() => refreshSpaceEntities()); } catch {}
}

export function tickGravitySystem() {
    if (!initialized) initGravitySystem();
    if (system.currentTick % 20 === 0) refreshSpaceEntities();

    let players = [];
    try { players = world.getAllPlayers(); } catch {}
    for (const player of players) {
        if (!player?.isValid) continue;
        try {
            const profile = getProfileForGravitySI(Gravity.of(player).value);
            updateFallTracker(player, profile);
            if (!profile.isVanilla && !isExcluded(player)) tickPlayerPhysics(player, profile);
            else { disableZeroGPhysics(player); playerStates.delete(player.id); }
        } catch {}
    }

    for (const [id, entity] of trackedEntities) {
        if (!shouldTrackEntity(entity)) { trackedEntities.delete(id); entityMeta.delete(id); continue; }
        try {
            const profile = getProfileForGravitySI(Gravity.of(entity).value);
            updateFallTracker(entity, profile);
            if (!profile.isVanilla) tickEntityPhysics(entity, profile);
        } catch {}
    }
}

export function player_gravity() { tickGravitySystem(); }

initGravitySystem();
