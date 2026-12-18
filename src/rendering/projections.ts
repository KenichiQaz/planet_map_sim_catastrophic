// Map projections for the 2D exporter. Each maps normalized page coordinates
// (u, v) in [0, 1] (u left→right, v top→bottom) to latitude/longitude in
// radians and back. Longitude follows the globe convention of raster.ts:
// x = cos(lat)·sin(lon), y = sin(lat), z = cos(lat)·cos(lon).

export type ProjectionId = 'equirectangular' | 'mercator' | 'equal-earth' | 'mollweide' | 'hemispheres';

export interface Projection {
  id: ProjectionId;
  label: string;
  /** Page width / height. */
  aspect: number;
  /** True when the left and right page edges are the same meridian. */
  wraps: boolean;
  /** Writes [lat, lon] into out; false if (u, v) lies outside the map. */
  inverse(u: number, v: number, out: Float64Array): boolean;
  /** Page coordinates of a point, or null if it is not drawn. */
  forward(lat: number, lon: number): [number, number] | null;
  /** Outline polylines in page coordinates (empty when the page edge is the outline). */
  outline(): [number, number][][];
  /** True when a line between these longitudes would cross a gap in the map. */
  splits?(lonA: number, lonB: number): boolean;
}

const PI = Math.PI;
const HALF_PI = PI / 2;

const equirectangular: Projection = {
  id: 'equirectangular',
  label: 'Equirectangular',
  aspect: 2,
  wraps: true,
  inverse(u, v, out) {
    out[0] = (0.5 - v) * PI;
    out[1] = (2 * u - 1) * PI;
    return true;
  },
  forward(lat, lon) {
    return [(lon + PI) / (2 * PI), (HALF_PI - lat) / PI];
  },
  outline: () => [],
};

/** Mercator, cut at ±82° where the polar stretch becomes useless. */
const MERC_MAX_LAT = (82 * PI) / 180;
const MERC_Y = Math.log(Math.tan(PI / 4 + MERC_MAX_LAT / 2));
const mercator: Projection = {
  id: 'mercator',
  label: 'Mercator',
  aspect: PI / MERC_Y,
  wraps: true,
  inverse(u, v, out) {
    out[0] = 2 * Math.atan(Math.exp((1 - 2 * v) * MERC_Y)) - HALF_PI;
    out[1] = (2 * u - 1) * PI;
    return true;
  },
  forward(lat, lon) {
    if (Math.abs(lat) > MERC_MAX_LAT) return null;
    const y = Math.log(Math.tan(PI / 4 + lat / 2));
    return [(lon + PI) / (2 * PI), 0.5 - y / (2 * MERC_Y)];
  },
  outline: () => [],
};

// Equal Earth (Šavrič, Patterson & Jenny 2018).
const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796;
const SQRT3 = Math.sqrt(3);
const eeY = (t: number) => t * (A1 + A2 * t * t + t ** 6 * (A3 + A4 * t * t));
const eeDY = (t: number) => A1 + 3 * A2 * t * t + t ** 6 * (7 * A3 + 9 * A4 * t * t);
const EE_X = (2 * SQRT3 * PI) / (3 * A1);
const EE_Y = eeY(PI / 3);
function meridianOutline(p: Projection): [number, number][][] {
  const lines: [number, number][][] = [];
  for (const lon of [-PI, PI]) {
    const pts: [number, number][] = [];
    for (let d = -90; d <= 90; d += 1) {
      const q = p.forward((d * PI) / 180, lon);
      if (q) pts.push(q);
    }
    lines.push(pts);
  }
  return lines;
}
const equalEarth: Projection = {
  id: 'equal-earth',
  label: 'Equal Earth',
  aspect: EE_X / EE_Y,
  wraps: false,
  inverse(u, v, out) {
    const X = (2 * u - 1) * EE_X;
    const Y = (1 - 2 * v) * EE_Y;
    if (Math.abs(Y) > EE_Y) return false;
    let t = Y / A1;
    for (let k = 0; k < 8; k++) t -= (eeY(t) - Y) / eeDY(t);
    const lon = (3 * X * eeDY(t)) / (2 * SQRT3 * Math.cos(t));
    if (Math.abs(lon) > PI) return false;
    out[0] = Math.asin(Math.max(-1, Math.min(1, (2 * Math.sin(t)) / SQRT3)));
    out[1] = lon;
    return true;
  },
  forward(lat, lon) {
    const t = Math.asin((SQRT3 / 2) * Math.sin(lat));
    const X = (2 * SQRT3 * lon * Math.cos(t)) / (3 * eeDY(t));
    return [0.5 + X / (2 * EE_X), 0.5 - eeY(t) / (2 * EE_Y)];
  },
  outline() {
    return meridianOutline(this);
  },
};

const SQRT2 = Math.SQRT2;
const mollweide: Projection = {
  id: 'mollweide',
  label: 'Mollweide',
  aspect: 2,
  wraps: false,
  inverse(u, v, out) {
    const X = (2 * u - 1) * 2 * SQRT2;
    const Y = (1 - 2 * v) * SQRT2;
    if ((X * X) / 8 + (Y * Y) / 2 > 1) return false;
    const t = Math.asin(Math.max(-1, Math.min(1, Y / SQRT2)));
    out[0] = Math.asin(Math.max(-1, Math.min(1, (2 * t + Math.sin(2 * t)) / PI)));
    const c = Math.cos(t);
    out[1] = c > 1e-9 ? (PI * X) / (2 * SQRT2 * c) : 0;
    return Math.abs(out[1]) <= PI;
  },
  forward(lat, lon) {
    let t = lat;
    const k = PI * Math.sin(lat);
    for (let i = 0; i < 12; i++) {
      const d = 2 + 2 * Math.cos(2 * t);
      if (d < 1e-9) break;
      t -= (2 * t + Math.sin(2 * t) - k) / d;
    }
    const X = ((2 * SQRT2) / PI) * lon * Math.cos(t);
    const Y = SQRT2 * Math.sin(t);
    return [0.5 + X / (4 * SQRT2), 0.5 - Y / (2 * SQRT2)];
  },
  outline() {
    return meridianOutline(this);
  },
};

/** Two orthographic hemispheres side by side, centred on 90°W and 90°E. */
const HEMI_R = 0.47; // disc radius, in page heights
const hemiCentre = (east: boolean) => (east ? 1.5 : 0.5); // in page heights from the left
const hemispheres: Projection = {
  id: 'hemispheres',
  label: 'Twin hemispheres',
  aspect: 2,
  wraps: false,
  splits: (a, b) => a >= 0 !== b >= 0,
  inverse(u, v, out) {
    const px = u * 2;
    const east = px >= 1;
    const dx = (px - hemiCentre(east)) / HEMI_R;
    const dy = (0.5 - v) / HEMI_R;
    const r2 = dx * dx + dy * dy;
    if (r2 > 1) return false;
    out[0] = Math.asin(dy);
    out[1] = (east ? HALF_PI : -HALF_PI) + Math.atan2(dx, Math.sqrt(1 - r2));
    return true;
  },
  forward(lat, lon) {
    const east = lon >= 0;
    const d = lon - (east ? HALF_PI : -HALF_PI);
    const dx = Math.cos(lat) * Math.sin(d);
    const dy = Math.sin(lat);
    return [(hemiCentre(east) + dx * HEMI_R) / 2, 0.5 - dy * HEMI_R];
  },
  outline() {
    const lines: [number, number][][] = [];
    for (const east of [false, true]) {
      const pts: [number, number][] = [];
      for (let a = 0; a <= 360; a += 2) {
        const r = (a * PI) / 180;
        pts.push([(hemiCentre(east) + Math.cos(r) * HEMI_R) / 2, 0.5 - Math.sin(r) * HEMI_R]);
      }
      lines.push(pts);
    }
    return lines;
  },
};

export const PROJECTIONS: Projection[] = [equirectangular, mercator, equalEarth, mollweide, hemispheres];

export function getProjection(id: ProjectionId | string | undefined): Projection {
  return PROJECTIONS.find((p) => p.id === id) ?? equirectangular;
}
