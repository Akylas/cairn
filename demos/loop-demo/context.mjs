// What a route runs through, read from cairn's own vector basemap (rhone-alpes.pmtiles,
// OpenMapTiles schema): share of the route in forest, and near water. In the app the same
// questions would be answered from the map's vector tile datasource.

import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { PMTiles } from 'pmtiles';

const require = createRequire(new URL('../../package.json', import.meta.url));
const { PbfReader } = require('pbf');
const { VectorTile } = require('@mapbox/vector-tile');

const ZOOM = 14;
const EXTENT = 4096;
const SAMPLE_STEP = 50;
const WATERWAY_CLASSES = new Set(['river', 'stream', 'canal']);
// what counts as town, and what as a trail, when looking for where the town ends
const URBAN_CLASSES = new Set(['residential', 'commercial', 'industrial', 'retail', 'garages', 'railway']);
const TRAIL_CLASSES = new Set(['path', 'track']);
const BUILDING_REACH = 40;
const EARTH_RADIUS = 6371008.8;

class FileSource {
    constructor(path) {
        this.path = path;
    }
    getKey() {
        return this.path;
    }
    async getBytes(offset, length) {
        const handle = await open(this.path, 'r');
        try {
            const buffer = Buffer.alloc(length);
            await handle.read(buffer, 0, length, offset);
            return { data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + length) };
        } finally {
            await handle.close();
        }
    }
}

// 2 = gzip in the pmtiles header
const decompress = async (data, compression) => {
    if (compression !== 2) {
        return data;
    }
    const out = gunzipSync(Buffer.from(data));
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.length);
};

function boundsOf(rings) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const ring of rings) {
        for (const { x, y } of ring) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
        }
    }
    return { minX, minY, maxX, maxY };
}

function insideRings(rings, x, y) {
    let inside = false;
    for (const ring of rings) {
        for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
            const a = ring[index];
            const b = ring[previous];
            if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
                inside = !inside;
            }
        }
    }
    return inside;
}

function segmentDistance(x, y, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length)) : 0;
    return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}

function ringsDistance(rings, x, y) {
    let best = Infinity;
    for (const ring of rings) {
        for (let index = 1; index < ring.length; index++) {
            best = Math.min(best, segmentDistance(x, y, ring[index - 1], ring[index]));
        }
    }
    return best;
}

export function createContext(basemapPath) {
    const archive = new PMTiles(new FileSource(basemapPath), undefined, decompress);
    const tiles = new Map();

    async function loadTile(tileX, tileY) {
        const key = `${tileX}/${tileY}`;
        if (!tiles.has(key)) {
            tiles.set(
                key,
                (async () => {
                    const tile = { forest: [], water: [], waterway: [], urban: [], buildings: [], paths: [] };
                    const result = await archive.getZxy(ZOOM, tileX, tileY);
                    if (!result) {
                        return tile;
                    }
                    const decoded = new VectorTile(new PbfReader(new Uint8Array(result.data)));
                    const collect = (name, accept, into) => {
                        const layer = decoded.layers[name];
                        for (let index = 0; layer && index < layer.length; index++) {
                            const feature = layer.feature(index);
                            if (accept(feature.properties)) {
                                const rings = feature.loadGeometry();
                                into.push({ rings, bounds: boundsOf(rings) });
                            }
                        }
                    };
                    collect('landcover', (props) => props.class === 'wood', tile.forest);
                    collect('water', (props) => props.class !== 'swimming_pool', tile.water);
                    collect('waterway', (props) => WATERWAY_CLASSES.has(props.class), tile.waterway);
                    collect('landuse', (props) => URBAN_CLASSES.has(props.class), tile.urban);
                    collect('building', () => true, tile.buildings);
                    const roads = decoded.layers.transportation;
                    for (let index = 0; roads && index < roads.length; index++) {
                        const feature = roads.feature(index);
                        if (TRAIL_CLASSES.has(feature.properties.class)) {
                            tile.paths.push(feature.loadGeometry());
                        }
                    }
                    return tile;
                })()
            );
        }
        return tiles.get(key);
    }

    /** shape: [[lon, lat], ...]. Returns shares 0..1 of the route that is in forest / within `waterDistance` m of water. */
    async function analyze(shape, { waterDistance = 120 } = {}) {
        const samples = [];
        let carried = 0;
        for (let index = 1; index < shape.length; index++) {
            const [lon1, lat1] = shape[index - 1];
            const [lon2, lat2] = shape[index];
            const dy = ((lat2 - lat1) * Math.PI * EARTH_RADIUS) / 180;
            const dx = ((lon2 - lon1) * Math.PI * EARTH_RADIUS * Math.cos((lat1 * Math.PI) / 180)) / 180;
            const length = Math.hypot(dx, dy);
            for (let position = SAMPLE_STEP - carried; position <= length; position += SAMPLE_STEP) {
                const ratio = position / length;
                samples.push([lon1 + (lon2 - lon1) * ratio, lat1 + (lat2 - lat1) * ratio]);
            }
            carried = (carried + length) % SAMPLE_STEP;
        }
        const count = 2 ** ZOOM;
        let forest = 0;
        let water = 0;
        for (const [lon, lat] of samples) {
            const tileXf = ((lon + 180) / 360) * count;
            const sin = Math.sin((lat * Math.PI) / 180);
            const tileYf = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * count;
            const tile = await loadTile(Math.floor(tileXf), Math.floor(tileYf));
            const x = (tileXf - Math.floor(tileXf)) * EXTENT;
            const y = (tileYf - Math.floor(tileYf)) * EXTENT;
            const unitsPerMeter = (EXTENT * count) / (40075016.686 * Math.cos((lat * Math.PI) / 180));
            const reach = waterDistance * unitsPerMeter;
            const near = (box) => x >= box.minX - reach && x <= box.maxX + reach && y >= box.minY - reach && y <= box.maxY + reach;

            if (tile.forest.some((feature) => near(feature.bounds) && insideRings(feature.rings, x, y))) {
                forest++;
            }
            const nearWater =
                tile.water.some((feature) => near(feature.bounds) && (insideRings(feature.rings, x, y) || ringsDistance(feature.rings, x, y) <= reach)) ||
                tile.waterway.some((feature) => near(feature.bounds) && ringsDistance(feature.rings, x, y) <= reach);
            if (nearWater) {
                water++;
            }
        }
        return { forestShare: samples.length ? forest / samples.length : 0, waterShare: samples.length ? water / samples.length : 0, samples: samples.length };
    }

    const tileOf = (lon, lat) => {
        const count = 2 ** ZOOM;
        const sin = Math.sin((lat * Math.PI) / 180);
        return { x: ((lon + 180) / 360) * count, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * count };
    };

    /** true when the point is inside a built-up landuse polygon or next to a building */
    async function isTown(lon, lat) {
        const { x: tileXf, y: tileYf } = tileOf(lon, lat);
        const tile = await loadTile(Math.floor(tileXf), Math.floor(tileYf));
        const x = (tileXf - Math.floor(tileXf)) * EXTENT;
        const y = (tileYf - Math.floor(tileYf)) * EXTENT;
        if (tile.urban.some((feature) => x >= feature.bounds.minX && x <= feature.bounds.maxX && y >= feature.bounds.minY && y <= feature.bounds.maxY && insideRings(feature.rings, x, y))) {
            return true;
        }
        const reach = BUILDING_REACH * ((EXTENT * 2 ** ZOOM) / (40075016.686 * Math.cos((lat * Math.PI) / 180)));
        return tile.buildings.some(
            (feature) => x >= feature.bounds.minX - reach && x <= feature.bounds.maxX + reach && y >= feature.bounds.minY - reach && y <= feature.bounds.maxY + reach && (insideRings(feature.rings, x, y) || ringsDistance(feature.rings, x, y) <= reach)
        );
    }

    /**
     * Where the town ends: when (lon, lat) is in town, the points of paths and tracks outside it, nearest first and at
     * least `separation` m apart. A start that is not in town has none to look for: { town: false }.
     */
    async function trailheads(lon, lat, { radius = 4000, max = 6, separation = 250 } = {}) {
        if (!(await isTown(lon, lat))) {
            return { town: false, candidates: [] };
        }
        const metersPerDegreeLat = (Math.PI * EARTH_RADIUS) / 180;
        const metersPerDegreeLon = metersPerDegreeLat * Math.cos((lat * Math.PI) / 180);
        const low = tileOf(lon - radius / metersPerDegreeLon, lat + radius / metersPerDegreeLat);
        const high = tileOf(lon + radius / metersPerDegreeLon, lat - radius / metersPerDegreeLat);
        const found = [];
        const count = 2 ** ZOOM;
        for (let tileX = Math.floor(low.x); tileX <= Math.floor(high.x); tileX++) {
            for (let tileY = Math.floor(low.y); tileY <= Math.floor(high.y); tileY++) {
                const tile = await loadTile(tileX, tileY);
                for (const lines of tile.paths) {
                    for (const line of lines) {
                        for (const point of line) {
                            const pointLon = ((tileX + point.x / EXTENT) / count) * 360 - 180;
                            const merc = Math.PI * (1 - (2 * (tileY + point.y / EXTENT)) / count);
                            const pointLat = (Math.atan(Math.sinh(merc)) * 180) / Math.PI;
                            const meters = Math.hypot((pointLon - lon) * metersPerDegreeLon, (pointLat - lat) * metersPerDegreeLat);
                            if (meters > radius) {
                                continue;
                            }
                            found.push({ lon: pointLon, lat: pointLat, meters });
                        }
                    }
                }
            }
        }
        found.sort((first, second) => first.meters - second.meters);
        const candidates = [];
        const checked = [];
        for (const point of found) {
            if (candidates.length >= max) {
                break;
            }
            if (checked.some((other) => Math.hypot((other.lon - point.lon) * metersPerDegreeLon, (other.lat - point.lat) * metersPerDegreeLat) < separation / 4)) {
                continue;
            }
            checked.push(point);
            if (await isTown(point.lon, point.lat)) {
                continue;
            }
            if (candidates.some((other) => Math.hypot((other.lon - point.lon) * metersPerDegreeLon, (other.lat - point.lat) * metersPerDegreeLat) < separation)) {
                continue;
            }
            candidates.push({ lon: point.lon, lat: point.lat, crowMeters: Math.round(point.meters) });
        }
        return { town: true, candidates };
    }

    return { analyze, trailheads };
}
