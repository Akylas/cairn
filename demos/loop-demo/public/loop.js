// Loop generator on top of two Valhalla calls only: /route and /trace_attributes.
// Those are the two the massif SDK can issue (calculateRoute / matchRoute), so what works
// here ports to the app without any SDK change. Pure ES module, no DOM: runs in node too.
// Forest / water come from /api/context (cairn's local vector basemap); optional.

import { ACTIVITIES, activityOf, gradeBinsOf } from './activity.js';

const EARTH_RADIUS = 6371008.8;
const toRad = (deg) => (deg * Math.PI) / 180;
const toDeg = (rad) => (rad * 180) / Math.PI;

export const UNPAVED = new Set(['compacted', 'dirt', 'gravel', 'path']);
// steepest road as a fraction, and what the 2 m steps of the elevation data add to that
const STEEPEST_GRADE = 0.35;
const ELEVATION_SLACK = 6;
// a rise or a fall smaller than this is the noise of the elevation data, not a climb
const ELEVATION_DEADBAND = 5;
export const BUSY = new Set(['motorway', 'trunk', 'primary', 'secondary']);
// motor traffic share by road class, for the exposure term
const CLASS_EXPOSURE = { motorway: 1, trunk: 1, primary: 1, secondary: 0.8, tertiary: 0.5, unclassified: 0.25, residential: 0.15 };
const MOTOR_USE = new Set(['road', 'ramp', 'turn_channel']);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

export function destination([lon, lat], bearingDeg, meters) {
    const angular = meters / EARTH_RADIUS;
    const bearing = toRad(bearingDeg);
    const lat1 = toRad(lat);
    const lon1 = toRad(lon);
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing));
    const lon2 = lon1 + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2));
    return [toDeg(lon2), toDeg(lat2)];
}

export function haversine([lon1, lat1], [lon2, lat2]) {
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(a));
}

function bearingOf([lon1, lat1], [lon2, lat2]) {
    return toDeg(Math.atan2((lon2 - lon1) * Math.cos(toRad(lat1)), lat2 - lat1));
}

export function decodePolyline(encoded, precision = 6) {
    const factor = 10 ** precision;
    const points = [];
    let index = 0;
    let lat = 0;
    let lon = 0;
    const next = () => {
        let result = 0;
        let shift = 0;
        let byte;
        do {
            byte = encoded.charCodeAt(index++) - 63;
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);
        return result & 1 ? ~(result >> 1) : result >> 1;
    };
    while (index < encoded.length) {
        lat += next();
        lon += next();
        points.push([lon / factor, lat / factor]);
    }
    return points;
}

export function encodePolyline(points, precision = 6) {
    const factor = 10 ** precision;
    let output = '';
    let lastLat = 0;
    let lastLon = 0;
    const write = (value) => {
        let number = value < 0 ? ~(value << 1) : value << 1;
        while (number >= 0x20) {
            output += String.fromCharCode((0x20 | (number & 0x1f)) + 63);
            number >>= 5;
        }
        output += String.fromCharCode(number + 63);
    };
    for (const [lon, lat] of points) {
        const latInt = Math.round(lat * factor);
        const lonInt = Math.round(lon * factor);
        write(latInt - lastLat);
        write(lonInt - lastLon);
        lastLat = latInt;
        lastLon = lonInt;
    }
    return output;
}

/** Points every `step` metres along the line. */
export function resample(shape, step) {
    const points = [shape[0]];
    let carried = 0;
    for (let index = 1; index < shape.length; index++) {
        const length = haversine(shape[index - 1], shape[index]);
        let position = step - carried;
        while (position <= length) {
            const ratio = position / length;
            points.push([shape[index - 1][0] + (shape[index][0] - shape[index - 1][0]) * ratio, shape[index - 1][1] + (shape[index][1] - shape[index - 1][1]) * ratio]);
            position += step;
        }
        carried = (carried + length) % step;
    }
    return points;
}

const RESAMPLE_STEP = 20;

function cluster(indices, gap) {
    const groups = [];
    for (const index of indices) {
        const last = groups[groups.length - 1];
        if (last && index - last[last.length - 1] <= gap) {
            last.push(index);
        } else {
            groups.push([index]);
        }
    }
    return groups.map((group) => group[Math.floor(group.length / 2)]);
}

/**
 * U-turns: points where the road 60 m and 100 m before is (nearly) the road 60 m and 100 m
 * after, i.e. the route goes out and comes straight back. A hairpin does not match (its two
 * legs are apart), a dead-end spur does. Returns indices into `points` (spaced RESAMPLE_STEP).
 */
export function findRetraces(points, tolerance) {
    const hits = [];
    for (let index = 5; index < points.length - 5; index++) {
        if (haversine(points[index - 3], points[index + 3]) < tolerance && haversine(points[index - 5], points[index + 5]) < tolerance * 1.5) {
            hits.push(index);
        }
    }
    return cluster(hits, 8);
}

/** Sharp turns (> 100 degrees within 40 m) that are not U-turns: hairpins, tight junction turns. */
export function findSharpTurns(points, retraces) {
    const hits = [];
    for (let index = 2; index < points.length - 2; index++) {
        const before = bearingOf(points[index - 2], points[index]);
        const after = bearingOf(points[index], points[index + 2]);
        const turn = Math.abs(((after - before + 540) % 360) - 180);
        // `turn` is the angle between the two chords: 180 = straight on
        if (180 - turn > 100 && !retraces.some((retrace) => Math.abs(retrace - index) < 8)) {
            hits.push(index);
        }
    }
    return cluster(hits, 4);
}

const DETOUR_STEP = 10;

/**
 * Small loops and spurs: the route leaves a point, wanders, and is back within `closeness` m of it
 * between `minLength` and `maxLength` m later (it crosses or touches itself). `shape` is the route
 * line; it is resampled every DETOUR_STEP m. Excursions around a U-turn (see findRetraces, indices
 * in 20 m samples) are left to that check. Returns { start, end, apex } as indices into the 10 m
 * resampled line, plus that line as `points`.
 */
export function findDetours(shape, { minLength, maxLength, closeness }, retraces = []) {
    const points = resample(shape, DETOUR_STEP);
    const lat0 = toRad(points[0][1]);
    const xs = points.map(([lon]) => toRad(lon) * Math.cos(lat0) * EARTH_RADIUS);
    const ys = points.map(([, lat]) => toRad(lat) * EARTH_RADIUS);
    const closeSquared = closeness * closeness;
    const minSteps = Math.max(3, Math.round(minLength / DETOUR_STEP));
    const maxSteps = Math.round(maxLength / DETOUR_STEP);
    const detours = [];
    let index = 0;
    while (index < points.length - minSteps) {
        let found = null;
        const last = Math.min(points.length - 1, index + maxSteps);
        for (let end = index + minSteps; end <= last && !found; end++) {
            if ((xs[index] - xs[end]) ** 2 + (ys[index] - ys[end]) ** 2 >= closeSquared) {
                continue;
            }
            let reach = 0;
            let apex = index;
            for (let probe = index; probe <= end; probe++) {
                const distance = (xs[index] - xs[probe]) ** 2 + (ys[index] - ys[probe]) ** 2;
                if (distance > reach) {
                    reach = distance;
                    apex = probe;
                }
            }
            // standing still is not an excursion
            if (reach > closeSquared * 4) {
                found = { start: index, end, apex };
            }
        }
        if (found) {
            // retraces are indices in 20 m samples: compare in metres along the line
            const spanFrom = found.start * DETOUR_STEP;
            const spanTo = found.end * DETOUR_STEP;
            const isUturn = retraces.some((retrace) => retrace * RESAMPLE_STEP >= spanFrom - 100 && retrace * RESAMPLE_STEP <= spanTo + 100);
            if (!isUturn) {
                detours.push({ ...found, lengthM: (found.end - found.start) * DETOUR_STEP });
            }
            index = found.end;
        } else {
            index++;
        }
    }
    return detours.map((detour) => ({ ...detour, coordinates: points.slice(detour.start, detour.end + 1), apexPoint: points[detour.apex] }));
}

/**
 * Waypoints on an ellipse that passes through `start`. `semiAxis` (m) is the half-length along
 * `bearing`, `aspect` stretches it against the perpendicular axis. The ellipse centre is one
 * semi-axis away from the start, so the start sits at its far end. `tweaks[k]` ({ radial, angle })
 * moves waypoint k toward/away from the centre and around it.
 */
export function loopWaypoints(start, bearing, semiAxis, aspect, count, tweaks = []) {
    const along = semiAxis * Math.sqrt(aspect);
    const across = semiAxis / Math.sqrt(aspect);
    const center = destination(start, bearing, along);
    const waypoints = [];
    for (let step = 1; step <= count; step++) {
        const tweak = tweaks[step - 1] ?? { radial: 1, angle: 0 };
        const angle = Math.PI + (step * 2 * Math.PI) / (count + 1) + tweak.angle;
        const x = along * Math.cos(angle) * tweak.radial;
        const y = across * Math.sin(angle) * tweak.radial;
        waypoints.push(destination(center, bearing + toDeg(Math.atan2(y, x)), Math.hypot(x, y)));
    }
    return waypoints;
}

/** Position of `point` around the loop: 0 at the start, growing the way loopWaypoints steps (0..2pi). */
function loopAngle(center, bearing, point) {
    const offset = toRad(bearingOf(center, point) - bearing);
    const theta = Math.atan2(Math.sin(offset), Math.cos(offset));
    return (((theta - Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

/**
 * Generated waypoints plus the user's must-pass points, in loop order. A generated waypoint that
 * sits within `clearance` m of a must-pass point is left out. `index` is the generated index, -1 for a must-pass point.
 */
function withViaPoints(generated, via, center, bearing, clearance) {
    const entries = [
        ...generated.filter(({ point }) => via.every((fixed) => haversine(point, fixed) > clearance)),
        ...via.map((point) => ({ point, index: -1 }))
    ];
    return entries.map((entry) => ({ ...entry, angle: loopAngle(center, bearing, entry.point) })).sort((first, second) => first.angle - second.angle);
}

/** Valhalla `costing_options` from a profile config, keyed by the costing: the one the requests use. */
export function costingOptions(config, gainPerKm) {
    // for a bike the gain target never takes the grade penalty away altogether: at 1 a 50% path costs the same as a gentle track
    const hills = config.hillsFromTarget && gainPerKm ? Math.min(clamp(gainPerKm / 30, 0, 1), config.hillsCap ?? 1) : config.useHills;
    if (config.costing === 'pedestrian') {
        return {
            pedestrian: {
                walking_speed: config.walkingSpeed,
                max_hiking_difficulty: config.maxHikingDifficulty,
                walkway_factor: round(config.walkwayFactor),
                sidewalk_factor: round(config.sidewalkFactor),
                step_penalty: config.stepPenalty,
                unpaved_preference: round(config.trailPreference ?? 0),
                use_hills: round(hills),
                use_living_streets: round(config.useLivingStreets),
                maneuver_penalty: config.maneuverPenalty
            }
        };
    }
    return {
        bicycle: {
            bicycle_type: config.bicycleType,
            use_roads: round(config.useRoads),
            avoid_bad_surfaces: round(config.avoidBadSurfaces),
            use_hills: round(hills),
            use_living_streets: round(config.useLivingStreets),
            maneuver_penalty: config.maneuverPenalty,
            non_network_penalty: config.nonNetworkPenalty ?? 0,
            ...(config.excludeUnpaved ? { exclude_unpaved: true } : {}),
            unpaved_preference: round(config.unpavedPreference ?? 0)
        }
    };
}

const TRACE_CHUNK = 600;

export function makeApi(base = '') {
    const post = async (path, body) => {
        const response = await fetch(`${base}/api/${path}`, { method: 'POST', body: JSON.stringify(body) });
        const json = await response.json();
        if (!response.ok) {
            throw new Error(json.error || json.error_message || `HTTP ${response.status}`);
        }
        return json;
    };
    const traceChunk = async (shape, options) => {
        const body = {
            costing: Object.keys(options)[0],
            costing_options: options,
            encoded_polyline: encodePolyline(shape),
            filters: {
                action: 'include',
                attributes: [
                    'edge.id',
                    'edge.length',
                    'edge.surface',
                    'edge.road_class',
                    'edge.use',
                    'edge.bicycle_network',
                    'edge.cycle_lane',
                    'edge.mean_elevation',
                    'edge.sidewalk',
                    'edge.weighted_grade',
                    'edge.max_upward_grade',
                    'edge.max_downward_grade',
                    'edge.sac_scale',
                    'edge.names',
                    'edge.begin_shape_index',
                    'edge.end_shape_index'
                ]
            }
        };
        // exact edge walk first, map matching when the shape is not exactly on the edges
        return (await post('trace', { ...body, shape_match: 'walk_or_snap' })).edges;
    };
    return {
        /** locations: [{ point: [lon, lat], type: 'break' | 'through', radius }] */
        async route(locations, options, { excludePoints } = {}) {
            const json = await post('route', {
                locations: locations.map(({ point: [lon, lat], type, radius }) => ({ lat, lon, type, ...(radius ? { radius } : {}) })),
                ...(excludePoints?.length ? { exclude_locations: excludePoints.map(([lon, lat]) => ({ lat, lon })) } : {}),
                costing: Object.keys(options)[0],
                costing_options: options,
                units: 'kilometers'
            });
            const shape = [];
            for (const leg of json.trip.legs) {
                const points = decodePolyline(leg.shape);
                shape.push(...(shape.length ? points.slice(1) : points));
            }
            return { shape, lengthKm: json.trip.summary.length, timeSeconds: json.trip.summary.time };
        },
        /** Paths and tracks outside the town around a start that is in town, nearest first (basemap vector tiles). */
        async trailheads(lon, lat, radius = 4000) {
            const response = await fetch(`${base}/api/trailhead?lat=${lat}&lon=${lon}&radius=${radius}`);
            return response.json();
        },
        /** The server's round_trip action: loops come back already built, with their stats. */
        async roundTrip(body) {
            const json = await post('round_trip', body);
            const routes = [json.trip, ...(json.alternates ?? []).map((alternate) => alternate.trip)].map((route) => {
                const legs = route.legs.map((leg) => decodePolyline(leg.shape));
                const shape = [];
                for (const points of legs) {
                    shape.push(...(shape.length ? points.slice(1) : points));
                }
                return {
                    shape,
                    lengthKm: route.summary.length,
                    timeSeconds: route.summary.time,
                    stops: legs.slice(0, -1).map((points) => points[points.length - 1]),
                    info: route.round_trip
                };
            });
            routes.warnings = json.trip.warnings ?? [];
            return routes;
        },
        // edge_walk recurses once per edge: a 50 km shape overflows valhalla_service's thread stack
        // (SIGBUS in RouteMatcher::FormPath), so long shapes are matched in chunks
        async trace(shape, options) {
            const edges = [];
            for (let from = 0; from < shape.length - 1; from += TRACE_CHUNK) {
                const chunk = shape.slice(from, from + TRACE_CHUNK + 1);
                for (const edge of await traceChunk(chunk, options)) {
                    edges.push({ ...edge, begin_shape_index: edge.begin_shape_index + from, end_shape_index: edge.end_shape_index + from });
                }
            }
            return edges;
        },
        async context(shape, waterDistance) {
            try {
                return await post('context', { shape, waterDistance });
            } catch {
                return null;
            }
        }
    };
}

/** Share of the route that re-travels ground (within ~35 m) it already covered `gap` m earlier. */
export function overlapShare(shape, gap) {
    const step = 40;
    const cell = 0.00025;
    const visited = new Map();
    const samples = [];
    let travelled = 0;
    let carried = 0;
    for (let index = 1; index < shape.length; index++) {
        const length = haversine(shape[index - 1], shape[index]);
        let position = step - carried;
        while (position <= length) {
            const ratio = position / length;
            samples.push([shape[index - 1][0] + (shape[index][0] - shape[index - 1][0]) * ratio, shape[index - 1][1] + (shape[index][1] - shape[index - 1][1]) * ratio, travelled + position]);
            position += step;
        }
        carried = (carried + length) % step;
        travelled += length;
    }
    let overlapped = 0;
    for (const [lon, lat, distance] of samples) {
        const cellY = Math.floor(lat / cell);
        const cellX = Math.floor(lon / (cell / Math.cos(toRad(lat))));
        let seen = false;
        for (let dy = -1; dy <= 1 && !seen; dy++) {
            for (let dx = -1; dx <= 1 && !seen; dx++) {
                const earlier = visited.get(`${cellY + dy}:${cellX + dx}`);
                seen = earlier !== undefined && distance - earlier > gap;
            }
        }
        if (seen) {
            overlapped++;
        }
        const key = `${cellY}:${cellX}`;
        if (!visited.has(key)) {
            visited.set(key, distance);
        }
    }
    return samples.length ? overlapped / samples.length : 0;
}

// weighted_grade is the edge's average grade in %; a climb starts at CLIMB_ENTER and goes on
// while the grade stays above CLIMB_STAY, so one flatter edge does not cut a climb in two
const MIN_GRADE_SECTION = 60;
const MIN_SURFACE_SECTION = 30;
/** Upper bounds (exclusive) of the grade bins, in %, for a bike. Other activities: gradeBinsOf(activity). */
export const GRADE_BINS = gradeBinsOf(ACTIVITIES.bicycle);

/** How bad a surface is for the activity: for a bike path / technical trail, loose dirt or gravel, bumpy tarmac. */
function roughKind(edge, activity) {
    const { rough } = activity;
    if ((rough.path && (edge.surface === 'path' || edge.surface === 'impassable')) || (edge.sac_scale ?? 0) >= rough.technical) {
        return 'veryRough';
    }
    if (rough.loose && (edge.surface === 'dirt' || edge.surface === 'gravel')) {
        return 'loose';
    }
    return rough.bumpy && edge.surface === 'paved_rough' ? 'bumpy' : null;
}

/** Consecutive edges that `kindOf(edge, currentKind)` puts in the same kind, as runs of edges. */
function scanRuns(edges, kindOf) {
    const runs = [];
    let distance = 0;
    let run = null;
    for (const edge of edges) {
        const kind = kindOf(edge, run?.kind);
        if (kind && run && run.kind === kind) {
            run.edges.push(edge);
        } else {
            run = kind ? { kind, edges: [edge], startKm: distance } : null;
            if (run) {
                runs.push(run);
            }
        }
        distance += edge.length ?? 0;
    }
    return runs.map((run) => ({ ...run, lengthM: run.edges.reduce((sum, edge) => sum + (edge.length ?? 0), 0) * 1000 }));
}

const runCoordinates = (run, shape) => shape.slice(run.edges[0].begin_shape_index, run.edges[run.edges.length - 1].end_shape_index + 1);

/**
 * Steep stretches (with their grade) and rough-surface stretches of a route, to draw on the map.
 * Each: { group: 'grade' | 'surface', kind, startKm, lengthM, label, avgGrade?, maxGrade?, names, coordinates }
 */
export function routeSections(edges, shape, activity = ACTIVITIES.bicycle) {
    const grade = (edge) => edge.weighted_grade ?? 0;
    const { enter, stay, very } = activity.grade;
    const gradeRuns = scanRuns(edges, (edge, current) => {
        if (grade(edge) >= enter || (current === 'up' && grade(edge) >= stay)) {
            return 'up';
        }
        return grade(edge) <= -enter || (current === 'down' && grade(edge) <= -stay) ? 'down' : null;
    }).filter((run) => run.lengthM >= MIN_GRADE_SECTION);
    const sections = gradeRuns.map((run) => {
        const avgGrade = run.edges.reduce((sum, edge) => sum + grade(edge) * (edge.length ?? 0) * 1000, 0) / run.lengthM;
        const maxGrade = run.kind === 'up' ? Math.max(...run.edges.map((edge) => edge.max_upward_grade ?? 0)) : Math.min(...run.edges.map((edge) => edge.max_downward_grade ?? 0));
        const sign = run.kind === 'up' ? '+' : '−';
        return {
            group: 'grade',
            kind: run.kind === 'down' ? 'descent' : avgGrade >= very ? 'climbVery' : 'climb',
            startKm: run.startKm,
            lengthM: run.lengthM,
            avgGrade,
            maxGrade,
            label: `${sign}${Math.abs(Math.round(avgGrade))}%`,
            names: [...new Set(run.edges.flatMap((edge) => edge.names ?? []))].slice(0, 2),
            from: run.edges[0].begin_shape_index,
            to: run.edges[run.edges.length - 1].end_shape_index,
            coordinates: runCoordinates(run, shape)
        };
    });
    for (const run of scanRuns(edges, (edge) => roughKind(edge, activity)).filter((candidate) => candidate.lengthM >= MIN_SURFACE_SECTION)) {
        const technical = Math.max(...run.edges.map((edge) => edge.sac_scale ?? 0));
        const surfaces = [...new Set(run.edges.map((edge) => edge.surface))];
        sections.push({
            group: 'surface',
            kind: run.kind,
            startKm: run.startKm,
            lengthM: run.lengthM,
            label: technical >= activity.rough.technical ? `technical (SAC ${technical})` : surfaces.join(' / ').replace('paved_rough', 'bumpy tarmac'),
            names: [...new Set(run.edges.flatMap((edge) => edge.names ?? []))].slice(0, 2),
            from: run.edges[0].begin_shape_index,
            to: run.edges[run.edges.length - 1].end_shape_index,
            coordinates: runCoordinates(run, shape)
        });
    }
    return sections;
}

/** Everything the scoring and the UI need, from trace_attributes edges. Lengths are km. */
export function analyze(edges, shape, config, context) {
    const activity = activityOf(config);
    const gradeBins = gradeBinsOf(activity);
    let total = 0;
    let unpaved = 0;
    let busy = 0;
    let exposure = 0;
    let infra = 0;
    let gain = 0;
    let loss = 0;
    let previousElevation = null;
    let sinceElevation = 0;
    let turn = 0;
    let direction = 0;
    const profile = [];
    const surfaces = {};
    const uses = {};
    const roadClasses = {};
    const gradeKm = gradeBins.map(() => 0);
    let maxUp = 0;
    let maxDown = 0;
    for (const edge of edges) {
        const length = edge.length ?? 0;
        if (edge.mean_elevation !== undefined) {
            profile.push({ km: total, ele: edge.mean_elevation });
        }
        total += length;
        if (UNPAVED.has(edge.surface)) {
            unpaved += length;
        }
        if (BUSY.has(edge.road_class)) {
            busy += length;
        }
        surfaces[edge.surface] = (surfaces[edge.surface] ?? 0) + length;
        uses[edge.use] = (uses[edge.use] ?? 0) + length;
        if (edge.use === 'road') {
            roadClasses[edge.road_class] = (roadClasses[edge.road_class] ?? 0) + length;
        }
        gradeKm[gradeBins.findIndex((bin) => (edge.weighted_grade ?? 0) < bin.below)] += length;
        maxUp = Math.max(maxUp, edge.max_upward_grade ?? 0);
        maxDown = Math.min(maxDown, edge.max_downward_grade ?? 0);
        // what keeps a road's traffic away: a cycle lane or network for a bike, a sidewalk for a walker
        const hasInfra = activity.sidewalk ? Boolean(edge.sidewalk) && edge.sidewalk !== 'none' : (edge.bicycle_network ?? 0) > 0 || edge.cycle_lane === 'dedicated' || edge.cycle_lane === 'separated';
        if (hasInfra) {
            infra += length;
        }
        if (MOTOR_USE.has(edge.use)) {
            exposure += length * (CLASS_EXPOSURE[edge.road_class] ?? 0) * (hasInfra ? config.infraDiscount : 1);
        }
        // climb from the edge-to-edge change of mean elevation. weighted_grade * length is the
        // other option and lands within ~25% either way: no ground truth here to pick by
        // a change that no road is steep enough for, between the middles of two edges, is a glitch of
        // the elevation data (the round_trip action leaves the same ones out)
        const lengthM = length * 1000;
        sinceElevation += lengthM;
        if (edge.mean_elevation !== undefined) {
            const climb = previousElevation === null ? 0 : edge.mean_elevation - previousElevation;
            if (previousElevation === null || Math.abs(climb) <= STEEPEST_GRADE * (sinceElevation - lengthM / 2) + ELEVATION_SLACK) {
                // counted from the last peak or valley once it is as big as the deadband (as the round_trip action does)
                const fromTurn = previousElevation === null ? 0 : edge.mean_elevation - turn;
                if (previousElevation === null) {
                    turn = edge.mean_elevation;
                } else if (fromTurn > 0 && (direction > 0 || fromTurn >= ELEVATION_DEADBAND)) {
                    gain += fromTurn;
                    direction = 1;
                    turn = edge.mean_elevation;
                } else if (fromTurn < 0 && (direction < 0 || -fromTurn >= ELEVATION_DEADBAND)) {
                    loss -= fromTurn;
                    direction = -1;
                    turn = edge.mean_elevation;
                }
                previousElevation = edge.mean_elevation;
                sinceElevation = lengthM / 2;
            }
        }
    }
    if (profile.length) {
        profile.push({ km: total, ele: profile[profile.length - 1].ele });
    }
    const sections = routeSections(edges, shape, activity);
    const points = resample(shape, RESAMPLE_STEP);
    const retraces = activity.defects ? findRetraces(points, config.retraceTolerance) : [];
    // a turn costs a walker nothing: not looked for
    const sharpTurns = activity.sharpTurns ? findSharpTurns(points, retraces) : [];
    const detours = activity.defects ? findDetours(shape, { minLength: config.detourMinLength, maxLength: config.detourMaxLength, closeness: config.detourCloseness }, retraces) : [];
    return {
        distanceKm: total,
        unpavedShare: total ? unpaved / total : 0,
        busyShare: total ? busy / total : 0,
        exposure: total ? exposure / total : 0,
        infraShare: total ? infra / total : 0,
        gain: Math.round(gain),
        loss: Math.round(loss),
        overlap: overlapShare(shape, config.overlapGap),
        uturns: retraces.length,
        uturnPoints: retraces.map((index) => points[index]),
        sharpTurns: sharpTurns.length,
        sharpTurnsPerKm: total ? sharpTurns.length / total : 0,
        sharpTurnPoints: sharpTurns.map((index) => points[index]),
        detours: detours.map(({ coordinates, apexPoint, lengthM }) => ({ coordinates, apex: apexPoint, lengthM })),
        detourLengthM: detours.reduce((sum, { lengthM }) => sum + lengthM, 0),
        forestShare: context?.forestShare ?? null,
        waterShare: context?.waterShare ?? null,
        surfaces,
        uses,
        roadClasses,
        gradeKm,
        gradeBins,
        activity,
        maxUp,
        maxDown,
        sections,
        steepKm: sections.filter((section) => section.kind === 'climb' || section.kind === 'climbVery').reduce((sum, section) => sum + section.lengthM, 0) / 1000,
        veryRoughKm: sections.filter((section) => section.kind === 'veryRough').reduce((sum, section) => sum + section.lengthM, 0) / 1000,
        minElevation: profile.length ? Math.min(...profile.map((point) => point.ele)) : null,
        maxElevation: profile.length ? Math.max(...profile.map((point) => point.ele)) : null,
        profile
    };
}

/**
 * 0..100, plus the terms. Each term is a 0..1 penalty; weights (0 = ignored) say what the user
 * cares about. Terms with no data (forest / water without a context) are skipped.
 */
export function score(stats, { distanceKm, gainTarget }, config) {
    // inside the tolerance band the term is satisfied: no reward for hitting the target to the metre
    const outside = (error, tolerance, falloff) => clamp((error - tolerance) / falloff, 0, 1);
    const gainError = gainTarget ? Math.abs(stats.gain - gainTarget) / Math.max(gainTarget, 200) : 0;
    const terms = {
        distance: { penalty: outside(Math.abs(stats.distanceKm - distanceKm) / distanceKm, config.distanceTolerance, 0.15), weight: config.wDistance },
        surface: { penalty: clamp(Math.abs(stats.unpavedShare - config.targetUnpaved) / 0.5, 0, 1), weight: config.wSurface },
        exposure: { penalty: clamp(stats.exposure / config.exposureLimit, 0, 1), weight: config.wExposure },
        overlap: { penalty: clamp(stats.overlap / config.overlapLimit, 0, 1), weight: config.wOverlap },
        uturn: { penalty: clamp(stats.uturns / 2, 0, 1), weight: config.wUturn },
        detour: { penalty: clamp(stats.detours.length / 2, 0, 1), weight: config.wDetour },
        smooth: { penalty: clamp(stats.sharpTurnsPerKm / config.sharpTurnsPerKm, 0, 1), weight: config.wSmooth },
        gain: { penalty: outside(gainError, config.gainTolerance, 0.5), weight: gainTarget ? config.wGain : 0 },
        forest: { penalty: stats.forestShare === null ? 0 : 1 - clamp(stats.forestShare / config.forestTarget, 0, 1), weight: stats.forestShare === null ? 0 : config.wForest },
        water: { penalty: stats.waterShare === null ? 0 : 1 - clamp(stats.waterShare / config.waterTarget, 0, 1), weight: stats.waterShare === null ? 0 : config.wWater }
    };
    let weighted = 0;
    let weights = 0;
    for (const { penalty, weight } of Object.values(terms)) {
        weighted += penalty * weight;
        weights += weight;
    }
    return { total: weights ? Math.round(100 * (1 - weighted / weights)) : 0, terms, gainOk: !gainTarget || gainError <= config.gainTolerance };
}

/** Ranking: loops inside the gain tolerance always come before the ones outside, then by score. */
export function byRank(first, second) {
    return Number(second.score.gainOk) - Number(first.score.gainOk) || second.score.total - first.score.total;
}

function mulberry32(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

const MIN_WAYPOINTS_AFTER_REPAIR = 2;

async function finalizeCandidate(spec, best, options, request, config, api) {
    const edges = await api.trace(best.shape, options);
    const context = await api.context(best.shape, config.waterDistance);
    const stats = analyze(edges, best.shape, config, context);
    return { ...spec, ...best, edges, stats, options, score: score(stats, request, config) };
}

const locationsFor = (start, waypoints, config) => [
    { point: start, type: 'break', radius: config.snapRadius },
    ...waypoints.map((point) => ({ point, type: config.through ? 'through' : 'break', radius: config.snapRadius })),
    { point: start, type: 'break', radius: config.snapRadius }
];

/** Index of the shape point closest to each waypoint, and how far it is. */
function snapIndices(points, waypoints) {
    return waypoints.map((waypoint) => {
        let best = 0;
        let bestDistance = Infinity;
        points.forEach((point, index) => {
            const distance = haversine(point, waypoint);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = index;
            }
        });
        return { index: best, distance: bestDistance };
    });
}

/**
 * Which waypoint is responsible for a defect spanning points[from..to] (apex = its far point)?
 * The one the route passes inside the span, else the closest one within 800 m.
 */
function blameWaypoint(points, waypoints, activeIndices, from, to, apex) {
    const snapped = snapIndices(points, waypoints);
    let choice = -1;
    let choiceDistance = Infinity;
    snapped.forEach(({ index, distance }, position) => {
        const inside = index >= from - 5 && index <= to + 5;
        const apexDistance = Math.abs(index - apex);
        if ((inside || distance < 800) && apexDistance < choiceDistance) {
            choice = activeIndices[position];
            choiceDistance = apexDistance;
        }
    });
    return choice;
}

async function buildCandidate(spec, request, config, api) {
    const { start, bearing, aspect, count, distanceKm, random, calibration } = spec;
    const via = request.via ?? [];
    const farthestVia = Math.max(0, ...via.map((point) => haversine(start, point)));
    const options = costingOptions(config, request.gainTarget ? request.gainTarget / distanceKm : null);
    // perimeter of the ellipse ~ 2*pi*semiAxis, and roads wander
    // with must-pass points the far end of the ellipse has to reach the farthest one
    const minSemiAxis = (farthestVia / 2 / Math.sqrt(aspect)) * 1.05;
    // routed length / ellipse perimeter: the first loops measure it, the next ones start from it
    const detour = calibration?.samples ? calibration.sum / calibration.samples : config.detour;
    let semiAxis = Math.max(minSemiAxis, (distanceKm * 1000) / detour / (2 * Math.PI));
    const tweaks = Array.from({ length: count }, () => ({ radial: 1, angle: 0 }));
    const active = Array.from({ length: count }, () => true);
    let best = null;
    let lastError = null;
    let rescales = 0;
    let repairs = 0;
    let fewestIssues = Infinity;
    let stalled = 0;
    for (let attempt = 0; attempt < config.maxIterations + config.repairs + 2; attempt++) {
        const all = loopWaypoints(start, bearing, semiAxis, aspect, count, tweaks);
        const generated = all.map((point, index) => ({ point, index })).filter(({ index }) => active[index]);
        const center = destination(start, bearing, semiAxis * Math.sqrt(aspect));
        const ordered = via.length ? withViaPoints(generated, via, center, bearing, semiAxis * 0.3) : generated;
        const activeIndices = ordered.map(({ index }) => index);
        const waypoints = ordered.map(({ point }) => point);
        let result;
        try {
            result = await api.route(locationsFor(start, waypoints, config), options);
        } catch (error) {
            lastError = error;
            if (best || ++rescales > config.maxIterations) {
                break;
            }
            semiAxis *= 0.8;
            continue;
        }
        if (calibration && attempt === 0 && !via.length && repairs === 0) {
            calibration.sum += (result.lengthKm * 1000) / (2 * Math.PI * semiAxis);
            calibration.samples++;
        }
        const lengthError = result.lengthKm / distanceKm - 1;
        const points = resample(result.shape, RESAMPLE_STEP);
        const defects = activityOf(config).defects;
        const retraces = defects ? findRetraces(points, config.retraceTolerance) : [];
        const detours = !defects ? [] : findDetours(result.shape, { minLength: config.detourMinLength, maxLength: config.detourMaxLength, closeness: config.detourCloseness }, retraces);
        const issues = retraces.length + detours.length;
        // defects weigh more than being a bit off the target length; inside the tolerance length does not matter
        const cost = 2 * Math.max(0, Math.abs(lengthError) - config.distanceTolerance) + 0.05 * Math.abs(lengthError) + 0.1 * issues;
        if (!best || cost < best.cost) {
            best = { ...result, lengthError, cost, waypoints, attempts: attempt + 1, repairs };
        }
        // repairs that do not bring the defect count down are mostly wasted route calls
        stalled = issues < fewestIssues ? 0 : stalled + 1;
        fewestIssues = Math.min(fewestIssues, issues);
        if (issues && repairs < config.repairs && stalled < (config.repairPatience ?? Infinity)) {
            // a spur or small loop at a waypoint: drop that waypoint (or pull it in when only two are left) and route again
            const spans = [...retraces.map((index) => ({ from: index, to: index, apex: index })), ...detours.map(({ start: from, end: to, apex }) => ({ from: from / 2, to: to / 2, apex: apex / 2 }))];
            let changed = false;
            for (const { from, to, apex } of spans) {
                const blamed = blameWaypoint(points, waypoints, activeIndices, from, to, apex);
                if (blamed < 0 || !active[blamed]) {
                    continue;
                }
                if (active.filter(Boolean).length > MIN_WAYPOINTS_AFTER_REPAIR) {
                    active[blamed] = false;
                } else {
                    tweaks[blamed].radial *= 0.75;
                    tweaks[blamed].angle += (random() - 0.5) * 0.6;
                }
                changed = true;
            }
            if (changed) {
                repairs++;
                continue;
            }
        }
        if (Math.abs(lengthError) <= config.distanceTolerance || ++rescales > config.maxIterations) {
            break;
        }
        semiAxis = Math.max(minSemiAxis, semiAxis * (distanceKm / result.lengthKm) ** 0.9);
    }
    if (!best) {
        throw lastError ?? new Error('no route');
    }
    return finalizeCandidate(spec, best, options, request, config, api);
}

/** A candidate whose gain misses the target: build it again in other directions, keep the closest. */
async function improveGain(candidate, request, config, api) {
    const target = request.gainTarget;
    const miss = (item) => Math.abs(item.stats.gain - target);
    const hasVia = Boolean(request.via?.length);
    // must-pass points mostly decide the climb: one other direction is all that is worth trying
    const retries = hasVia ? Math.min(1, config.gainRetries ?? 0) : (config.gainRetries ?? 0);
    const { random } = candidate;
    let best = candidate;
    for (let retry = 0; retry < retries && !best.score.gainOk; retry++) {
        const retrySpec = {
            index: candidate.index,
            start: candidate.start,
            distanceKm: candidate.distanceKm,
            count: candidate.count,
            random,
            calibration: candidate.calibration,
            bearing: hasVia ? (candidate.bearing + (random() - 0.5) * 140 + 360) % 360 : random() * 360,
            aspect: config.aspectMin + random() * (config.aspectMax - config.aspectMin)
        };
        // too much climbing: also stop asking the router for hills
        const retryConfig = best.stats.gain > target ? { ...config, hillsFromTarget: false, useHills: 0 } : config;
        try {
            const next = await buildCandidate(retrySpec, request, retryConfig, api);
            if (next.score.gainOk || miss(next) < miss(best)) {
                best = next;
            }
        } catch {
            // keep what we have
        }
    }
    return best;
}

const OUT_DETOUR = 1.3;

/**
 * Prototype: out to a far point, then back with every edge of the outbound path excluded
 * (Valhalla exclude_locations), so the loop cannot overlap itself. The first and last stretch
 * stay allowed: they may be the only way out of the start.
 */
async function buildOutBack(spec, request, config, api) {
    const { start, bearing, distanceKm, calibration } = spec;
    const options = costingOptions(config, request.gainTarget ? request.gainTarget / distanceKm : null);
    // routed loop length per metre of straight reach, learned from the first loops
    const ratio = calibration?.samples ? calibration.sum / calibration.samples : 2 * OUT_DETOUR;
    let reach = (distanceKm * 1000) / ratio;
    let best = null;
    let calls = 0;
    for (let attempt = 0; attempt < config.maxIterations; attempt++) {
        const far = destination(start, bearing, reach);
        const out = await api.route([{ point: start, type: 'break', radius: config.snapRadius }, { point: far, type: 'break', radius: config.snapRadius }], options);
        calls++;
        const turn = out.shape[out.shape.length - 1];
        const points = resample(out.shape, 40);
        let back = null;
        for (const trim of [300, 700, 1500]) {
            const middle = points.slice(Math.ceil(trim / 40), Math.max(0, points.length - Math.ceil(trim / 40)));
            try {
                back = await api.route([{ point: turn, type: 'break' }, { point: start, type: 'break', radius: config.snapRadius }], options, { excludePoints: middle });
                calls++;
                break;
            } catch {
                calls++;
            }
        }
        if (!back) {
            reach *= 0.8;
            continue;
        }
        const shape = [...out.shape, ...back.shape.slice(1)];
        const lengthKm = out.lengthKm + back.lengthKm;
        const lengthError = lengthKm / distanceKm - 1;
        if (!best || Math.abs(lengthError) < Math.abs(best.lengthError)) {
            best = { shape, lengthKm, timeSeconds: out.timeSeconds + back.timeSeconds, lengthError, cost: 0, waypoints: [turn], attempts: calls, repairs: 0, reach };
        }
        if (calibration && attempt === 0) {
            calibration.sum += (lengthKm * 1000) / reach;
            calibration.samples++;
        }
        if (Math.abs(lengthError) <= config.distanceTolerance) {
            break;
        }
        reach *= (distanceKm / lengthKm) ** 0.9;
    }
    if (!best) {
        throw new Error('no out-and-back route');
    }
    return finalizeCandidate(spec, best, options, request, config, api);
}

export async function generateOutBack(request, config, api, { onCandidate, signal } = {}) {
    const base = mulberry32(request.seed ?? 1)() * 360;
    const calibration = { sum: 0, samples: 0 };
    const specs = Array.from({ length: request.count }, (_, index) => ({
        index,
        start: request.start,
        distanceKm: request.distanceKm,
        bearing: (base + (index * 360) / request.count) % 360,
        aspect: 1,
        count: 1,
        random: mulberry32(index + 1),
        calibration
    }));
    const finished = [];
    let cursor = 0;
    await Promise.all(
        Array.from({ length: config.concurrency }, async () => {
            while (cursor < specs.length && !signal?.aborted) {
                try {
                    const candidate = await buildOutBack(specs[cursor++], request, config, api);
                    finished.push(candidate);
                    onCandidate?.(candidate);
                } catch {
                    // skip this direction
                }
            }
        })
    );
    return finished.sort(byRank);
}

/** Route the same loop through another set of waypoints (user edit): no rescaling, no repair. */
export async function rerouteCandidate(candidate, waypoints, request, config, api) {
    const result = await api.route(locationsFor(candidate.start, waypoints, config), candidate.options);
    const best = { ...result, lengthError: result.lengthKm / request.distanceKm - 1, cost: 0, waypoints, attempts: candidate.attempts + 1, repairs: candidate.repairs };
    const finalized = await finalizeCandidate(candidate, best, candidate.options, request, config, api);
    return { ...finalized, edited: true, originalWaypoints: candidate.originalWaypoints ?? candidate.waypoints };
}

/** Same result as generateLoops, but the loops come from one call to the server's round_trip action. */
export async function generateServerLoops(request, config, api, { onCandidate, onProgress, onWarnings, signal } = {}) {
    const options = costingOptions(config, request.gainTarget ? request.gainTarget / request.distanceKm : null);
    const place = ([lon, lat]) => ({ lat, lon });
    const routes = await api.roundTrip({
        // with an approach the person starts there and the loop is around the pin: the server wants the person first
        locations: [...(request.approach ? [place(request.approach)] : []), place(request.start), ...(request.via ?? []).map(place)],
        costing: Object.keys(options)[0],
        costing_options: options,
        round_trip: {
            length: request.distanceKm,
            length_tolerance: config.distanceTolerance,
            candidates: request.count,
            seed: request.seed ?? 0,
            ...(request.heading != null ? { heading: request.heading } : {}),
            ...(activityOf(config).defects ? {} : { avoid_defects: false }),
            ...(request.approach ? { approach: true } : {}),
            ...(request.gainTarget ? { elevation_gain: { target: request.gainTarget, tolerance: config.gainTolerance } } : {})
        },
        directions_type: 'none'
    });
    onWarnings?.(routes.warnings);
    const finished = [];
    let done = 0;
    await Promise.all(
        routes.map(async (route, index) => {
            if (signal?.aborted) {
                return;
            }
            const spec = { index, start: request.approach ?? request.start, distanceKm: request.distanceKm, bearing: 0, aspect: 1, count: route.stops.length, random: Math.random };
            const best = { shape: route.shape, lengthKm: route.lengthKm, timeSeconds: route.timeSeconds, lengthError: route.lengthKm / request.distanceKm - 1, cost: 0, waypoints: route.stops, attempts: 1, repairs: 0 };
            // one loop that cannot be analysed must not take the others with it
            let error;
            try {
                const candidate = await finalizeCandidate(spec, best, options, request, config, api);
                finished.push(candidate);
                onCandidate?.(candidate);
            } catch (failure) {
                error = failure.message;
                console.warn(`loop ${index} of ${routes.length} dropped: ${error}`);
            }
            onProgress?.({ done: ++done, total: routes.length, error });
        })
    );
    return finished.sort(byRank);
}

/**
 * request: { start:[lon,lat], distanceKm, gainTarget (m, 0 = any), count, seed }
 * config: the flat global + profile settings (see settings.js)
 * Candidates are reported through onCandidate as they finish.
 */
export async function generateLoops(request, config, api, { onCandidate, onFirstPass, onProgress, signal } = {}) {
    const base = mulberry32(request.seed ?? 1)() * 360;
    const via = request.via ?? [];
    // with must-pass points the loops fan out around the direction of those points instead of all around the start
    const viaCenter = via.length ? [via.reduce((sum, point) => sum + point[0], 0) / via.length, via.reduce((sum, point) => sum + point[1], 0) / via.length] : null;
    const waypointsMax = Math.max(config.waypointsMin, config.waypointsMax);
    const calibration = { sum: 0, samples: 0 };
    const specs = Array.from({ length: request.count }, (_, index) => {
        const random = mulberry32((request.seed ?? 1) * 1000 + index);
        return {
            index,
            start: request.start,
            distanceKm: request.distanceKm,
            // the loops fan out over a quarter of the compass around the heading that was asked for
            bearing: viaCenter
                ? (bearingOf(request.start, viaCenter) + ((index + 0.5) / request.count - 0.5) * 140 + 360) % 360
                : request.heading != null
                  ? (request.heading + ((index + 0.5) / request.count - 0.5) * 90 + 360) % 360
                  : (base + (index * 360) / request.count + (random() - 0.5) * 20) % 360,
            aspect: config.aspectMin + random() * (config.aspectMax - config.aspectMin),
            count: config.waypointsMin + Math.floor(random() * (waypointsMax - config.waypointsMin + 1)),
            random,
            calibration
        };
    });
    const finished = [];
    let done = 0;
    let cursor = 0;
    const pool = (work) => Promise.all(Array.from({ length: config.concurrency }, work));
    // first pass: one build per candidate, shown as soon as it is ready
    await pool(async () => {
        while (cursor < specs.length && !signal?.aborted) {
            const spec = specs[cursor++];
            try {
                const candidate = await buildCandidate(spec, request, config, api);
                finished.push(candidate);
                onCandidate?.(candidate);
            } catch (error) {
                onProgress?.({ done, total: specs.length, error: error.message });
            }
            onProgress?.({ done: ++done, total: specs.length });
        }
    });
    onFirstPass?.();
    // second pass: the best of the loops that miss the gain target get other directions
    if (request.gainTarget && config.gainRetries) {
        const misses = finished.filter((candidate) => !candidate.score.gainOk).sort(byRank).slice(0, Math.max(2, Math.ceil(request.count / 2)));
        let next = 0;
        await pool(async () => {
            while (next < misses.length && !signal?.aborted) {
                const candidate = misses[next++];
                const better = await improveGain(candidate, request, config, api);
                if (better !== candidate) {
                    finished[finished.indexOf(candidate)] = better;
                    onCandidate?.(better, candidate);
                }
            }
        });
    }
    return finished.sort(byRank);
}

/**
 * When the start is in town: the nearest way out of it, to start the loop there. The edge of town comes from the
 * vector tiles (built-up land and buildings), the way out is the shortest walk to the nearest paths and tracks beyond
 * it. Nothing when the start is not in town, or when going there and back is more than `approachShare` of the
 * distance: then the loop starts where the start is.
 */
export async function findApproach(request, config, api) {
    const { town, candidates } = await api.trailheads(request.start[0], request.start[1]);
    if (!town || !candidates?.length) {
        return null;
    }
    const options = costingOptions(config, null);
    const routed = await Promise.all(
        candidates.map(async ({ lon, lat }) => {
            try {
                const route = await api.route(
                    [
                        { point: request.start, type: 'break' },
                        { point: [lon, lat], type: 'break' }
                    ],
                    options
                );
                return { point: [lon, lat], km: route.lengthKm };
            } catch {
                return null;
            }
        })
    );
    const best = routed.filter(Boolean).sort((first, second) => first.km - second.km)[0];
    return best && 2 * best.km <= config.approachShare * request.distanceKm ? best : null;
}
