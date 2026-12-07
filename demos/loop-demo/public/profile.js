// Elevation profile of a candidate, drawn with everything the map shows (grade, surface, steep and
// rough sections, U-turns, small loops, sharp turns, waypoints) and linked to the map through
// positions measured in metres along the route.

import { GRADE_BINS, UNPAVED, haversine } from './loop.js';

export const COLORS = { paved: '#2b6cb0', unpaved: '#e07b00', path: '#7b2cbf' };
export const surfaceClass = (surface) => (surface === 'path' ? 'path' : UNPAVED.has(surface) ? 'unpaved' : 'paved');
export const GRADE_COLORS = ['#00838f', '#80cbc4', '#c8d6a0', '#d4e157', '#ffc107', '#fb8c00', '#d32f2f'];
export const SECTION_HEX = { climb: '#fb8c00', climbVery: '#d32f2f', descent: '#00838f', veryRough: '#212121', loose: '#8d6e63', bumpy: '#fdd835' };
export const gradeBin = (grade, bins = GRADE_BINS) => bins.findIndex((bin) => grade < bin.below);

const signed = (grade) => `${grade > 0.5 ? '+' : grade < -0.5 ? '−' : ''}${Math.abs(Math.round(grade))}%`;

/** Cumulative distance along the shape, and the edges placed on it, all in metres. */
export function buildTrack(candidate) {
    const { shape } = candidate;
    const cumulative = new Float64Array(shape.length);
    for (let index = 1; index < shape.length; index++) {
        cumulative[index] = cumulative[index - 1] + haversine(shape[index - 1], shape[index]);
    }
    let lastElevation = candidate.edges.find((edge) => edge.mean_elevation !== undefined)?.mean_elevation ?? 0;
    const edges = candidate.edges.map((edge) => {
        lastElevation = edge.mean_elevation ?? lastElevation;
        return {
            from: cumulative[edge.begin_shape_index],
            to: cumulative[edge.end_shape_index],
            elevation: lastElevation,
            grade: edge.weighted_grade ?? 0,
            maxUp: edge.max_upward_grade ?? 0,
            maxDown: edge.max_downward_grade ?? 0,
            surface: edge.surface,
            name: edge.names?.[0] ?? ''
        };
    });
    return { shape, cumulative, total: cumulative[cumulative.length - 1], edges };
}

/** [lon, lat] at `meters` along the route. */
export function pointAt(track, meters) {
    const { cumulative, shape } = track;
    let low = 0;
    let high = cumulative.length - 1;
    while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (cumulative[middle] <= meters) {
            low = middle;
        } else {
            high = middle;
        }
    }
    const span = cumulative[high] - cumulative[low] || 1;
    const ratio = Math.min(1, Math.max(0, (meters - cumulative[low]) / span));
    return [shape[low][0] + (shape[high][0] - shape[low][0]) * ratio, shape[low][1] + (shape[high][1] - shape[low][1]) * ratio];
}

/** Closest position on the route to [lon, lat]: { meters, distance }. Flat-earth projection per segment. */
export function locate(track, [lon, lat]) {
    const { cumulative, shape } = track;
    const scale = Math.cos((lat * Math.PI) / 180);
    const metersPerDegree = 111320;
    let best = { meters: 0, distance: Infinity };
    for (let index = 1; index < shape.length; index++) {
        const ax = (shape[index - 1][0] - lon) * scale * metersPerDegree;
        const ay = (shape[index - 1][1] - lat) * metersPerDegree;
        const bx = (shape[index][0] - lon) * scale * metersPerDegree;
        const by = (shape[index][1] - lat) * metersPerDegree;
        const dx = bx - ax;
        const dy = by - ay;
        const length = dx * dx + dy * dy;
        const ratio = length ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length)) : 0;
        const distance = Math.hypot(ax + dx * ratio, ay + dy * ratio);
        if (distance < best.distance) {
            best = { meters: cumulative[index - 1] + (cumulative[index] - cumulative[index - 1]) * ratio, distance };
        }
    }
    return best;
}

function edgeAt(track, meters) {
    return track.edges.find((edge) => meters >= edge.from && meters <= edge.to) ?? track.edges[track.edges.length - 1];
}

export function createProfile({ canvas, tip, onHover, onSelect }) {
    const context = canvas.getContext('2d');
    const pad = { left: 38, right: 8, top: 16, bottom: 38 };
    const state = { hover: null, pinned: null, highlight: null };
    let model = null;
    let width = 0;
    let height = 0;

    const xOf = (meters) => pad.left + (meters / model.track.total) * (width - pad.left - pad.right);
    const metersOf = (x) => Math.min(model.track.total, Math.max(0, ((x - pad.left) / (width - pad.left - pad.right)) * model.track.total));
    const plotHeight = () => height - pad.top - pad.bottom;
    const yOf = (elevation) => pad.top + (1 - (elevation - model.min) / model.range) * plotHeight();
    const elevationAt = (meters) => {
        const { boundaries } = model;
        let low = 0;
        let high = boundaries.length - 1;
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            if (boundaries[middle].meters <= meters) {
                low = middle;
            } else {
                high = middle;
            }
        }
        const span = boundaries[high].meters - boundaries[low].meters || 1;
        return boundaries[low].elevation + ((boundaries[high].elevation - boundaries[low].elevation) * (meters - boundaries[low].meters)) / span;
    };

    function layout() {
        const ratio = window.devicePixelRatio || 1;
        const box = canvas.getBoundingClientRect();
        width = box.width;
        height = box.height;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
    }

    function halo(text, x, y, color) {
        context.lineWidth = 3;
        context.strokeStyle = '#fff';
        context.strokeText(text, x, y);
        context.fillStyle = color;
        context.fillText(text, x, y);
    }

    function draw() {
        context.clearRect(0, 0, width, height);
        if (!model || !width) {
            return;
        }
        const { track, boundaries, sections, marks } = model;
        const baseY = pad.top + plotHeight();

        // km grid and axis
        context.font = '9px system-ui';
        context.textAlign = 'center';
        const totalKm = track.total / 1000;
        const step = [1, 2, 5, 10, 20, 50].find((candidate) => (candidate / totalKm) * (width - pad.left - pad.right) >= 38) ?? 50;
        for (let km = 0; km <= totalKm; km += step) {
            const x = xOf(km * 1000);
            context.strokeStyle = 'rgba(0,0,0,0.08)';
            context.lineWidth = 1;
            context.beginPath();
            context.moveTo(x, pad.top);
            context.lineTo(x, baseY);
            context.stroke();
            context.fillStyle = '#777';
            context.fillText(String(km), x, height - 3);
        }
        context.textAlign = 'left';
        context.fillStyle = '#777';
        context.fillText('km', width - 16, height - 3);

        // area under the curve, one trapezoid per edge, coloured by grade
        track.edges.forEach((edge, index) => {
            const x0 = xOf(edge.from);
            const x1 = Math.max(xOf(edge.to), x0 + 0.6);
            context.fillStyle = GRADE_COLORS[gradeBin(edge.grade, model.bins)];
            context.globalAlpha = 0.8;
            context.beginPath();
            context.moveTo(x0, baseY);
            context.lineTo(x0, yOf(boundaries[index].elevation));
            context.lineTo(x1 + 0.4, yOf(boundaries[index + 1].elevation));
            context.lineTo(x1 + 0.4, baseY);
            context.closePath();
            context.fill();
        });
        context.globalAlpha = 1;

        // small loops: band across the plot
        for (const loop of marks.loops) {
            context.fillStyle = 'rgba(233, 30, 140, 0.22)';
            context.fillRect(xOf(loop.from), pad.top, Math.max(2, xOf(loop.to) - xOf(loop.from)), plotHeight());
            context.fillStyle = '#e91e8c';
            context.fillRect(xOf(loop.from), pad.top - 3, Math.max(2, xOf(loop.to) - xOf(loop.from)), 3);
        }

        // outline
        context.beginPath();
        boundaries.forEach((point, index) => {
            const x = xOf(point.meters);
            if (index) {
                context.lineTo(x, yOf(point.elevation));
            } else {
                context.moveTo(x, yOf(point.elevation));
            }
        });
        context.strokeStyle = '#333';
        context.lineWidth = 1.2;
        context.stroke();

        // elevation labels
        context.font = '10px system-ui';
        context.textAlign = 'left';
        context.fillStyle = '#444';
        context.fillText(`${Math.round(model.max)} m`, 2, pad.top + 8);
        context.fillText(`${Math.round(model.min)} m`, 2, baseY);

        // strips: surface, then rough sections
        context.font = '8px system-ui';
        const surfaceY = height - 34;
        const roughY = height - 26;
        context.fillStyle = '#888';
        context.fillText('surface', 2, surfaceY + 6);
        context.fillText(model.roughLabel, 2, roughY + 6);
        for (const edge of track.edges) {
            context.fillStyle = COLORS[surfaceClass(edge.surface)];
            context.fillRect(xOf(edge.from), surfaceY, Math.max(1, xOf(edge.to) - xOf(edge.from)), 6);
        }
        context.fillStyle = '#e9e9ee';
        context.fillRect(pad.left, roughY, width - pad.left - pad.right, 6);
        for (const section of sections.filter((item) => item.group === 'surface')) {
            context.fillStyle = SECTION_HEX[section.kind];
            context.fillRect(xOf(section.fromM), roughY, Math.max(1.5, xOf(section.toM) - xOf(section.fromM)), 6);
        }

        // steep sections: grade label above the curve, longest first, skipping overlaps
        context.font = 'bold 10px system-ui';
        context.textAlign = 'center';
        const taken = [];
        for (const section of sections.filter((item) => item.group === 'grade').sort((first, second) => second.lengthM - first.lengthM)) {
            const middle = (section.fromM + section.toM) / 2;
            const x = xOf(middle);
            const half = context.measureText(section.label).width / 2 + 2;
            if (taken.some(([start, end]) => x + half > start && x - half < end)) {
                continue;
            }
            taken.push([x - half, x + half]);
            halo(section.label, x, Math.max(pad.top + 9, yOf(elevationAt(middle)) - 4), '#222');
        }

        // sharp turns: ticks on the top edge
        for (const meters of marks.sharp) {
            const x = xOf(meters);
            context.fillStyle = '#ffd60a';
            context.strokeStyle = '#222';
            context.lineWidth = 1;
            context.beginPath();
            context.moveTo(x - 3, pad.top - 2);
            context.lineTo(x + 3, pad.top - 2);
            context.lineTo(x, pad.top + 4);
            context.closePath();
            context.fill();
            context.stroke();
        }
        // U-turns on the curve
        for (const meters of marks.uturns) {
            context.beginPath();
            context.arc(xOf(meters), yOf(elevationAt(meters)), 4.5, 0, Math.PI * 2);
            context.fillStyle = '#d62828';
            context.fill();
            context.strokeStyle = '#fff';
            context.lineWidth = 1.5;
            context.stroke();
        }
        // waypoints
        context.font = 'bold 8px system-ui';
        marks.waypoints.forEach((meters, index) => {
            const x = xOf(meters);
            const y = yOf(elevationAt(meters));
            context.beginPath();
            context.arc(x, y, 6.5, 0, Math.PI * 2);
            context.fillStyle = '#1b1b1b';
            context.fill();
            context.strokeStyle = '#fff';
            context.lineWidth = 1.5;
            context.stroke();
            context.fillStyle = '#fff';
            context.textAlign = 'center';
            context.fillText(String(index + 1), x, y + 3);
        });

        // highlighted section, pinned position, hover position
        if (state.highlight) {
            const x0 = xOf(state.highlight.fromM);
            const x1 = xOf(state.highlight.toM);
            context.strokeStyle = '#00b8d4';
            context.lineWidth = 2;
            context.fillStyle = 'rgba(0, 229, 255, 0.18)';
            context.fillRect(x0, pad.top, x1 - x0, height - pad.top - 4);
            context.strokeRect(x0, pad.top, x1 - x0, height - pad.top - 4);
        }
        for (const [meters, color, line] of [[state.pinned, '#00b8d4', 2], [state.hover, '#222', 1]]) {
            if (meters === null) {
                continue;
            }
            const x = xOf(meters);
            context.strokeStyle = color;
            context.lineWidth = line;
            context.beginPath();
            context.moveTo(x, pad.top - 3);
            context.lineTo(x, height - 12);
            context.stroke();
            context.beginPath();
            context.arc(x, yOf(elevationAt(meters)), 4, 0, Math.PI * 2);
            context.fillStyle = color;
            context.fill();
            context.strokeStyle = '#fff';
            context.lineWidth = 1.5;
            context.stroke();
        }
    }

    function describe(meters) {
        const edge = edgeAt(model.track, meters);
        const section = sectionAt(meters);
        const lines = [`km ${(meters / 1000).toFixed(1)} · ${Math.round(elevationAt(meters))} m · ${signed(edge.grade)}${edge.grade > 0 && edge.maxUp > Math.abs(edge.grade) + 3 ? ` (up to ${edge.maxUp}%)` : ''}`, `${edge.surface.replace('_', ' ')}${edge.name ? ` · ${edge.name}` : ''}`];
        if (section) {
            lines.push(`${section.group === 'grade' ? 'steep section' : 'rough surface'}: ${section.label}, ${Math.round(section.lengthM)} m`);
        }
        return lines.join('\n');
    }

    function sectionAt(meters) {
        if (!model) {
            return null;
        }
        const inside = model.sections.filter((section) => meters >= section.fromM && meters <= section.toM);
        return inside.find((section) => section.group === 'grade') ?? inside[0] ?? null;
    }

    function showTip(meters, x) {
        if (meters === null || !model) {
            tip.hidden = true;
            return;
        }
        tip.textContent = describe(meters);
        tip.hidden = false;
        const parent = tip.parentElement.getBoundingClientRect();
        const box = canvas.getBoundingClientRect();
        const left = Math.min(Math.max(0, x + 12), box.width - tip.offsetWidth);
        tip.style.left = `${box.left - parent.left + left}px`;
        tip.style.top = `${box.top - parent.top + 2}px`;
    }

    canvas.addEventListener('mousemove', (event) => {
        if (!model) {
            return;
        }
        const x = event.clientX - canvas.getBoundingClientRect().left;
        state.hover = metersOf(x);
        showTip(state.hover, x);
        draw();
        onHover?.(state.hover);
    });
    canvas.addEventListener('mouseleave', () => {
        state.hover = null;
        showTip(null);
        draw();
        onHover?.(null);
    });
    canvas.addEventListener('click', (event) => {
        if (model) {
            onSelect?.(metersOf(event.clientX - canvas.getBoundingClientRect().left));
        }
    });
    new ResizeObserver(() => {
        layout();
        draw();
    }).observe(canvas);

    return {
        setRoute(candidate) {
            const track = buildTrack(candidate);
            const { stats } = candidate;
            const metersOfPoint = (point) => locate(track, point).meters;
            const boundaries = track.edges.map((edge, index) => ({ meters: edge.from, elevation: index ? (track.edges[index - 1].elevation + edge.elevation) / 2 : edge.elevation }));
            const last = track.edges[track.edges.length - 1];
            boundaries.push({ meters: last.to, elevation: last.elevation });
            const elevations = boundaries.map((point) => point.elevation);
            const min = Math.min(...elevations);
            const max = Math.max(...elevations);
            model = {
                track,
                bins: stats.gradeBins,
                roughLabel: stats.activity.roughLabel,
                boundaries,
                min,
                max,
                range: Math.max(1, max - min),
                sections: stats.sections.map((section) => ({ ...section, fromM: track.cumulative[section.from], toM: track.cumulative[section.to] })),
                marks: {
                    loops: stats.detours.map((detour) => {
                        const [from, to] = [metersOfPoint(detour.coordinates[0]), metersOfPoint(detour.coordinates[detour.coordinates.length - 1])].sort((first, second) => first - second);
                        return { from, to };
                    }),
                    uturns: stats.uturnPoints.map(metersOfPoint),
                    sharp: stats.sharpTurnPoints.map(metersOfPoint),
                    waypoints: candidate.waypoints.map(metersOfPoint)
                }
            };
            state.hover = state.pinned = state.highlight = null;
            layout();
            draw();
            return track;
        },
        sectionAt,
        setHover(meters) {
            state.hover = meters;
            showTip(meters, meters === null ? 0 : xOf(meters));
            draw();
        },
        setPinned(meters, section = null) {
            state.pinned = meters;
            state.highlight = section ? model.sections.find((item) => item.from === section.from && item.to === section.to && item.kind === section.kind) : null;
            draw();
        }
    };
}
