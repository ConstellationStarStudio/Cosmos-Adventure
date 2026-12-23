
const AllMultiBlocks = {}

for (const multi_block in AllMultiBlocks) AllMultiBlocks[multi_block].ui = `§${multi_block.split('').join('§')}`
export default AllMultiBlocks;