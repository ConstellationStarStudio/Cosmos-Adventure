import { system } from "@minecraft/server";
import { detach_wires, attach_to_wires } from "../blocks/aluminum_wire"
import { attach_to_machine, attach_pipes, detach_pipes } from "../blocks/fluid_pipe";
import { rotate_base } from "../mullti_blocks/blocks/MinerBase";

const directions = ["north", "east", "south", "west"]

function rotate(block, perm) {
  const direction = perm.getState("minecraft:cardinal_direction")
  const turn_to = directions[directions.indexOf(direction) + 1] ?? "north"
  block.setPermutation(perm.withState("minecraft:cardinal_direction", turn_to))
  system.runTimeout(()=>{
    detach_wires(block)
    attach_to_wires(block)
    detach_pipes(block, block.permutation, undefined, "machine")
    attach_pipes(block)
  }, 1)
}

export function remove(block) {
  detach_wires(block)
  detach_pipes(block, block.permutation, undefined, "machine")
  const {dimension, location: {x, y, z}} = block
  const coords = `${x} ${y} ${z}`
  dimension.runCommand(`fill ${coords} ${coords} air destroy`)
}

export const wrench_component = {
  onUseOn({block, source:player, usedOnBlockPermutation:perm}){
    rotate_base(block, perm);
    if (block.typeId == 'cosmos:arc_lamp') {
      let direction = perm.getState("cosmos:lamp_direction");
      direction = (direction < 3)? direction + 1: 0;
      block.setPermutation(perm.withState('cosmos:lamp_direction', direction));
      return;
    }
    if(block.hasTag("fluid_pipe") && !block.hasTag("sealed_fluid_pipe")) attach_to_machine(block)
    if (!block.hasTag("machine") || block.typeId == "cosmos:parachest") return
    if (player.isSneaking) { remove(block) } else rotate(block, perm)
  }
}