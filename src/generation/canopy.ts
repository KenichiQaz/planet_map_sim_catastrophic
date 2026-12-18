// Pre-event atmosphere: a water canopy that masks axial tilt completely.

import type { SimParams } from '../core/types.ts';
import type { WorldState } from '../core/world.ts';

export const CANOPY_TEMPERATURE = 22;
export const CANOPY_PRESSURE = 1.3;
export const CANOPY_HUMIDITY = 0.85;
/** canopyWaterMass 1.0 == a 4000 m global-equivalent water layer. */
export const CANOPY_WATER_SCALE = 4000;

export function initCanopy(state: WorldState, params: SimParams): void {
  state.canopyActive = true;
  state.canopyCollapseProgress = 0;
  state.uniformTemperature = CANOPY_TEMPERATURE;
  state.atmosphericPressure = CANOPY_PRESSURE;
  state.temperature.fill(CANOPY_TEMPERATURE);
  state.humidity.fill(CANOPY_HUMIDITY);
  state.precipitation.fill(0.6 * CANOPY_HUMIDITY); // mist-watered surface
  state.canopyWaterRemaining = params.canopyWaterMass * CANOPY_WATER_SCALE * state.grid.cellCount;
}
