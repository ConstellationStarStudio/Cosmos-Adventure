import coal_generator from './blocks/CoalGenerator'
import energy_storage from './blocks/EnergyStorage'
import oxygen_collector from './blocks/OxygenCollector'
import compressor from './blocks/Compressor'
import circuit_fabricator from './blocks/CircuitFabricator'
import refinery from './blocks/Refinery'
import electric_compressor from './blocks/ElectricCompressor'
import oxygen_compressor from './blocks/OxygenCompressor'
import oxygen_decompressor from './blocks/OxygenDecompressor'
import oxygen_storage_module from './blocks/OxygenStorage'
import fuel_loader from './blocks/FuelLoader'
import water_electrolyzer from './blocks/WaterElectrolyzer'
import gas_liquefier from './blocks/GasLiquefier'
import electric_furnace from './blocks/ElectricFurnace'
import oxygen_distributor from './blocks/OxygenDistributor'
import solar_panel from './blocks/SolarPanel'
import deconstructor from './blocks/Deconstructor'
import methane_synthesizer from './blocks/MethaneSynthesizer'
import parachest from './blocks/Parachest'

export default {
	coal_generator,
	compressor,
	energy_storage_module: energy_storage.module,
	energy_storage_cluster: energy_storage.cluster,
	electric_compressor: electric_compressor.basic,
	advanced_compressor: electric_compressor.advanced,
	electric_furnace: electric_furnace.basic,
	electric_arc_furnace: electric_furnace.advanced,
	basic_solar_panel: solar_panel.basic,
	advanced_solar_panel: solar_panel.advanced,
	oxygen_collector,
	oxygen_compressor,
	oxygen_distributor,
	oxygen_decompressor,
	oxygen_storage_module,
	circuit_fabricator,
	refinery,
	fuel_loader,
	water_electrolyzer,
	gas_liquefier,
	deconstructor,
    methane_synthesizer,

	// TODO: this is not a machine
	parachest,
}
