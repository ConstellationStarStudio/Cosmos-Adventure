import fs from "node:fs"
import config from "./config.json" with { type: 'json' }

const log_green = (message) => console.log(`\u001b[32m${message}\u001B[37m`)
const log_red = (message) => console.log(`\u001b[31m${message}\u001B[37m`)
const crash = (message) => { log_red(message); process.exit(1) }

if (!config.addon_name) crash("please specify addon_name in config.json")

const addon_name = config.addon_name
const source_bp = config.behavior_pack ?? 'BP'
const source_rp = config.resource_pack ?? 'RP'

const release_path = `${process.env.APPDATA}/Minecraft Bedrock/Users/Shared/games/com.mojang`
const preview_path = `${process.env.APPDATA}/Minecraft Bedrock Preview/Users/Shared/games/com.mojang`
const minecraft_path = config.preview ? preview_path : release_path

const behavior_packs = `${minecraft_path}/development_behavior_packs`
const resource_packs = `${minecraft_path}/development_resource_packs`

const behavior_pack = `${behavior_packs}/${addon_name}_bp`
const resource_pack = `${resource_packs}/${addon_name}_rp`

function reload(source, target) {
	if (!fs.existsSync(source)) crash(`missing source folder: ${source}`)
	fs.cpSync(source, target, { recursive: true })
	clean(source, target)
	log_green(`reloaded ${source}`)
}

function remove(path) {
	fs.rmSync(path, { recursive: true, force: true })
	const name = name
        .replace(`${behavior_packs}/`, '(BP) ')
        .replace(`${resource_packs}/`, '(RP) ')
	log_red(`removed ${name}`)
}

function clean(source, target, child) {
	for (const file of fs.readdirSync(`${target}/${child ?? ''}`)) {
		const child_file = child ? `${child}/${file}` : file
		const source_file = `${source}/${child_file}`
		const target_file = `${target}/${child_file}`
		if (!fs.existsSync(source_file)) remove(target_file)
		else if (fs.lstatSync(source_file).isDirectory()) clean(source, target, child_file)
	}
}

switch (process.argv[2]) {
	// show the available options
	case undefined: log_red('select an option: reload | remove'); break

	// copy source into destination and clean destination up
	case 'reload': switch (process.argv[3]) {
		// reload everything
		case 'all': case undefined: {
			reload(source_bp, behavior_pack)
			reload(source_rp, resource_pack)
		} break
		// reload behavior packs
		case 'bp': reload(source_bp, behavior_pack); break
		// reload the resource packs
		case 'rp': reload(source_rp, resource_pack); break
		// only reload bp/scripts
		case 'scripts': reload(`${source_bp}/scripts`, `${behavior_pack}/scripts`); break
		// only reload rp/ui and rp/textures/ui
		case 'ui': {
			reload(`${source_rp}/ui`, `${resource_pack}/ui`)
			reload(`${source_rp}/textures/ui`, `${resource_pack}/textures/ui`)
		} break
		// catch unknown options
		default: log_red(`invalid option: ${process.argv[3]}`)
	} break

	// delete the destination folders
	case 'remove': case 'delete': {
		remove(behavior_pack)
		remove(resource_pack)
	} break

	default: log_red(`invalid option: ${process.argv[2]}`)
}
