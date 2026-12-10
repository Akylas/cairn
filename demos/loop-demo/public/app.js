import { GRADE_BINS, byRank, findApproach, generateLoops, generateServerLoops, haversine, makeApi, rerouteCandidate, resample } from './loop.js';
import { activityOf, gradeBinsOf } from './activity.js';
import { COLORS, GRADE_COLORS, SECTION_HEX, createProfile, gradeBin, locate, pointAt, surfaceClass } from './profile.js';
import { GROUPS, PROFILE_DEFAULTS, SCHEMA, configFor, distanceRange, loadSettings, resetAll, resetProfile, saveSettings } from './settings.js';

const api = makeApi();
const $ = (id) => document.getElementById(id);

let settings = loadSettings();
const persist = () => saveSettings(settings);

const SURFACE_COLORS = { paved_smooth: '#2b6cb0', paved: '#4f8fcf', paved_rough: '#8aa0b8', compacted: '#e8b04a', gravel: '#e07b00', dirt: '#a0522d', path: '#7b2cbf', impassable: '#000' };
const SECTION_COLORS = ['match', ['get', 'kind'], ...Object.entries(SECTION_HEX).flat(), '#888'];
const overlays = { grade: true, rough: true, colorBy: 'surface', ...JSON.parse(localStorage.getItem('loopdemo.overlays') ?? '{}') };
const TERM_LABELS = { distance: 'Distance', surface: 'Surface', exposure: 'Road exposure', overlap: 'No re-travel', uturn: 'No U-turns', detour: 'No small loops', smooth: 'Few sharp turns', gain: 'Elevation gain', forest: 'Forest', water: 'Near water' };
const schemaByKey = Object.fromEntries(SCHEMA.map((item) => [item.key, item]));

// ---------------------------------------------------------------- map

const protocol = new pmtiles.Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);
const dataUrl = (name) => `pmtiles://${location.origin}/data/${name}`;

async function buildStyle(basemap) {
    let style;
    let before;
    if (basemap === 'osm') {
        style = {
            version: 8,
            sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' } },
            layers: [{ id: 'osm', type: 'raster', source: 'osm' }]
        };
    } else {
        style = await (await fetch('https://tiles.openfreemap.org/styles/liberty')).json();
        before = 'waterway_tunnel';
    }
    style.sources.terrain = { type: 'raster-dem', url: dataUrl('rhone-alpes_terrain.pmtiles'), encoding: 'terrarium', tileSize: 512 };
    style.sources.contours = { type: 'vector', url: dataUrl('rhone-alpes_contours.pmtiles') };
    const font = ['Noto Sans Regular'];
    const layers = [
        { id: 'hillshade', type: 'hillshade', source: 'terrain', layout: { visibility: settings.global.hillshade ? 'visible' : 'none' }, paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#4a4032', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#8a7d66' } },
        { id: 'contour-minor', type: 'line', source: 'contours', 'source-layer': 'contour', minzoom: 12.5, filter: ['<', ['get', 'div'], 100], layout: { visibility: settings.global.contours ? 'visible' : 'none' }, paint: { 'line-color': '#a0825a', 'line-width': 0.5, 'line-opacity': 0.45 } },
        { id: 'contour-index', type: 'line', source: 'contours', 'source-layer': 'contour', minzoom: 11, filter: ['>=', ['get', 'div'], 100], layout: { visibility: settings.global.contours ? 'visible' : 'none' }, paint: { 'line-color': '#8a6a3f', 'line-width': 1, 'line-opacity': 0.7 } },
        {
            id: 'contour-label',
            type: 'symbol',
            source: 'contours',
            'source-layer': 'contour',
            minzoom: 13,
            filter: ['>=', ['get', 'div'], 100],
            layout: { visibility: settings.global.contours ? 'visible' : 'none', 'symbol-placement': 'line', 'text-field': ['to-string', ['get', 'ele']], 'text-font': font, 'text-size': 10 },
            paint: { 'text-color': '#6b4f2a', 'text-halo-color': 'rgba(255,255,255,0.8)', 'text-halo-width': 1.2 }
        }
    ];
    const index = before ? style.layers.findIndex((layer) => layer.id === before) : -1;
    if (index >= 0) {
        style.layers.splice(index, 0, ...layers);
    } else {
        style.layers.push(...layers);
    }
    return style;
}

const map = new maplibregl.Map({ container: 'map', center: [5.7245, 45.1885], zoom: 10, style: { version: 8, sources: {}, layers: [] } });
map.addControl(new maplibregl.NavigationControl(), 'top-right');
// shift+click adds a waypoint: shift+drag box zoom would swallow it and zoom in
map.boxZoom.disable();
window.__map = map;
window.__mapErrors = [];
map.on('error', (event) => window.__mapErrors.push(event.error?.message ?? String(event)));

const marker = new maplibregl.Marker({ draggable: true, color: '#d62828' }).setLngLat([5.7245, 45.1885]).addTo(map);
map.on('click', (event) => {
    // shift+click: edits the selected loop, or sets a must-pass point when there is none
    const mode = addMode ?? (event.originalEvent.shiftKey ? (selected && track ? 'waypoint' : 'via') : null);
    if (mode === 'via') {
        addViaPoint([event.lngLat.lng, event.lngLat.lat]);
        return;
    }
    if (mode === 'approach') {
        setApproach([event.lngLat.lng, event.lngLat.lat]);
        setAddMode(null);
        return;
    }
    if (mode === 'waypoint') {
        if (selected && track) {
            addWaypoint([event.lngLat.lng, event.lngLat.lat]);
        } else {
            $('status').textContent = 'select a loop first';
        }
        return;
    }
    if (selected && map.getLayer('selected-hit') && map.queryRenderedFeatures(event.point, { layers: ['selected-hit'] }).length) {
        pinAt(locate(track, [event.lngLat.lng, event.lngLat.lat]).meters);
        return;
    }
    marker.setLngLat(event.lngLat);
});
map.on('mousemove', 'selected-hit', (event) => {
    map.getCanvas().style.cursor = addMode ? 'crosshair' : 'pointer';
    hoverMeters = track ? locate(track, [event.lngLat.lng, event.lngLat.lat]).meters : null;
    profile.setHover(hoverMeters);
    updateMapCursor();
});
map.on('mouseleave', 'selected-hit', () => {
    map.getCanvas().style.cursor = addMode ? 'crosshair' : '';
    hoverMeters = null;
    profile.setHover(null);
    updateMapCursor();
});

const empty = { type: 'FeatureCollection', features: [] };

function addOverlays() {
    if (map.getSource('others')) {
        return;
    }
    for (const name of ['others', 'detours', 'selected', 'issues', 'sections', 'focus', 'cursor']) {
        map.addSource(name, { type: 'geojson', data: empty });
    }
    map.addLayer({ id: 'others', type: 'line', source: 'others', paint: { 'line-color': '#555', 'line-width': 3, 'line-opacity': 0.45 } });
    map.addLayer({ id: 'detours', type: 'line', source: 'detours', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#e91e8c', 'line-width': 13, 'line-opacity': 0.5 } });
    map.addLayer({ id: 'sections-grade', type: 'line', source: 'sections', filter: ['==', ['get', 'group'], 'grade'], layout: { 'line-cap': 'round' }, paint: { 'line-color': SECTION_COLORS, 'line-width': 17, 'line-opacity': 0.55 } });
    map.addLayer({ id: 'sections-surface', type: 'line', source: 'sections', filter: ['==', ['get', 'group'], 'surface'], layout: { 'line-cap': 'round' }, paint: { 'line-color': SECTION_COLORS, 'line-width': 11, 'line-opacity': 0.6 } });
    map.addLayer({ id: 'selected-casing', type: 'line', source: 'selected', paint: { 'line-color': '#fff', 'line-width': 8 } });
    map.addLayer({ id: 'selected', type: 'line', source: 'selected', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 5 } });
    map.addLayer({ id: 'issues', type: 'circle', source: 'issues', paint: { 'circle-radius': 6, 'circle-color': ['get', 'color'], 'circle-stroke-color': ['get', 'stroke'], 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'selected-hit', type: 'line', source: 'selected', paint: { 'line-color': '#000', 'line-width': 20, 'line-opacity': 0 } });
    map.addLayer({ id: 'focus', type: 'line', source: 'focus', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#00e5ff', 'line-width': 10, 'line-opacity': 0.8 } });
    map.addLayer({ id: 'cursor', type: 'circle', source: 'cursor', paint: { 'circle-radius': 7, 'circle-color': '#00e5ff', 'circle-stroke-color': '#222', 'circle-stroke-width': 2 } });
    map.addLayer({
        id: 'sections-label',
        type: 'symbol',
        source: 'sections',
        filter: ['all', ['==', ['get', 'group'], 'grade'], ['>=', ['get', 'lengthM'], 150]],
        layout: { 'symbol-placement': 'line-center', 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-allow-overlap': true },
        paint: { 'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 2 }
    });
    applyOverlayState();
    drawCandidates();
}

function applyOverlayState() {
    for (const [layers, visible] of [[['sections-grade', 'sections-label'], overlays.grade], [['sections-surface'], overlays.rough]]) {
        for (const layer of layers) {
            if (map.getLayer(layer)) {
                map.setLayoutProperty(layer, 'visibility', visible ? 'visible' : 'none');
            }
        }
    }
    $('mapLegend').dataset.mode = overlays.colorBy;
    localStorage.setItem('loopdemo.overlays', JSON.stringify(overlays));
}

async function applyBasemap() {
    const style = await buildStyle(settings.global.basemap);
    map.once('style.load', addOverlays);
    // diff:false so style.load always fires: a diffed setStyle never does, and the routes would not be added
    map.setStyle(style, { diff: false });
}

function applyOverlayVisibility() {
    for (const [layers, visible] of [[['hillshade'], settings.global.hillshade], [['contour-minor', 'contour-index', 'contour-label'], settings.global.contours]]) {
        for (const layer of layers) {
            if (map.getLayer(layer)) {
                map.setLayoutProperty(layer, 'visibility', visible ? 'visible' : 'none');
            }
        }
    }
}

// ---------------------------------------------------------------- profiles and settings

function renderProfiles() {
    $('profiles').replaceChildren(
        ...Object.entries(settings.profiles).map(([name, profile]) => {
            const button = document.createElement('button');
            button.textContent = profile.label;
            button.className = name === settings.active ? 'on' : '';
            button.onclick = () => {
                settings.active = name;
                persist();
                renderProfiles();
                renderSettings();
                renderTrip();
            };
            return button;
        })
    );
}

const formatValue = (item, value) => (item.format === 'percent' ? `${Math.round(value * 100)}%` : String(value));

function renderSetting(item, holder, set) {
    const row = document.createElement('div');
    row.className = 'setting';
    row.dataset.key = item.key;
    const head = document.createElement('div');
    head.className = 'head';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = item.label;
    head.append(name);
    if (item.scope === 'global') {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'all profiles';
        head.append(tag);
    }
    const output = document.createElement('output');
    head.append(output);
    const info = document.createElement('button');
    info.className = 'info';
    info.textContent = '?';
    info.title = 'what happens when I raise or lower it';
    head.append(info);
    row.append(head);

    if (item.type === 'bool') {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = holder[item.key];
        output.textContent = input.checked ? 'on' : 'off';
        input.onchange = () => {
            output.textContent = input.checked ? 'on' : 'off';
            set(input.checked);
        };
        row.append(input);
    } else if (item.type === 'select') {
        const select = document.createElement('select');
        for (const option of item.options) {
            select.append(new Option(option, option, false, option === holder[item.key]));
        }
        output.textContent = holder[item.key];
        select.onchange = () => {
            output.textContent = select.value;
            set(select.value);
        };
        row.append(select);
    } else {
        output.textContent = formatValue(item, holder[item.key]);
        const input = document.createElement('input');
        input.type = 'range';
        input.min = item.min;
        input.max = item.max;
        input.step = item.step;
        input.value = holder[item.key];
        input.oninput = () => {
            output.textContent = formatValue(item, Number(input.value));
            set(Number(input.value));
        };
        row.append(input);
    }

    const what = document.createElement('div');
    what.className = 'what';
    what.textContent = item.what;
    row.append(what);

    const explain = document.createElement('div');
    explain.className = 'explain';
    explain.hidden = true;
    for (const [arrow, text] of [['raise', item.raise], ['lower', item.lower]]) {
        if (text) {
            const line = document.createElement('div');
            line.innerHTML = `<b>${arrow === 'raise' ? '↑ raise' : '↓ lower'}</b> `;
            line.append(text);
            explain.append(line);
        }
    }
    if (item.affects?.length) {
        const watch = document.createElement('div');
        watch.className = 'watch';
        watch.textContent = `watch in the results: ${item.affects.join(', ')}`;
        explain.append(watch);
    }
    row.append(explain);
    info.onclick = () => {
        explain.hidden = !explain.hidden;
    };
    return row;
}

function renderSettings() {
    const profile = settings.profiles[settings.active];
    const sections = Object.entries(GROUPS).map(([group, title]) => {
        const details = document.createElement('details');
        details.dataset.group = group;
        const summary = document.createElement('summary');
        summary.textContent = title;
        const body = document.createElement('div');
        for (const item of SCHEMA.filter((candidate) => candidate.group === group && (!candidate.costing || candidate.costing === profile.costing))) {
            const holder = item.scope === 'global' ? settings.global : profile;
            body.append(
                renderSetting(item, holder, (value) => {
                    holder[item.key] = value;
                    persist();
                    if (item.key === 'basemap') {
                        applyBasemap();
                    } else if (item.key === 'hillshade' || item.key === 'contours') {
                        applyOverlayVisibility();
                    }
                })
            );
        }
        details.append(summary, body);
        return body.children.length ? details : null;
    });
    // the groups a profile has no setting in are left out, the first two that are left are open
    const shown = sections.filter(Boolean);
    shown.forEach((details, position) => {
        details.open = position < 2;
    });
    $('settingsProfile').textContent = profile.label;
    $('settings').replaceChildren(...shown);
}

/** Open the settings tab on one setting and flash it. */
function focusSetting(key) {
    showTab('settings');
    const row = $('settings').querySelector(`.setting[data-key="${key}"]`);
    if (!row) {
        return;
    }
    row.closest('details').open = true;
    row.querySelector('.explain').hidden = false;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 2500);
}

$('resetProfile').onclick = () => {
    resetProfile(settings, settings.active);
    persist();
    renderSettings();
};
$('resetAll').onclick = () => {
    settings = resetAll();
    renderProfiles();
    renderSettings();
    renderTrip();
    applyBasemap();
};
$('copySettings').onclick = async () => {
    await navigator.clipboard.writeText(JSON.stringify({ profile: settings.active, ...configFor(settings) }, null, 2));
    $('copySettings').textContent = 'Copied';
    setTimeout(() => ($('copySettings').textContent = 'Copy JSON'), 1500);
};
$('applyGenerate').onclick = () => {
    showTab('generate');
    generate();
};

function showTab(name) {
    $('generateTab').hidden = name !== 'generate';
    $('settingsTab').hidden = name !== 'settings';
    $('tabGenerate').className = name === 'generate' ? 'on' : '';
    $('tabSettings').className = name === 'settings' ? 'on' : '';
}
$('tabGenerate').onclick = () => showTab('generate');
$('tabSettings').onclick = () => showTab('settings');

// ---------------------------------------------------------------- trip controls

const sliders = {
    distance: () => `${$('distance').value} km`,
    gain: () => ($('gain').value === '0' ? 'any' : `${$('gain').value} m`)
};

// the legend says what the rules mean for the activity of the profile: grades, rough surface, sharp turns
function renderLegend() {
    const activity = activityOf(configFor(settings));
    const bins = gradeBinsOf(activity);
    const names = ['Steep descent', 'Descent', 'Flat', 'Gentle climb', 'Climb', 'Steep climb', 'Very steep climb'];
    $('legendGrade').replaceChildren(
        ...bins.map((bin, index) => {
            const row = document.createElement('div');
            row.className = 'mode-grade';
            const swatch = document.createElement('i');
            swatch.className = 'line';
            swatch.style.background = GRADE_COLORS[index];
            row.append(swatch, `${names[index]} (${bin.label})`);
            return row;
        })
    );
    const { enter, very, cuts } = activity.grade;
    $('haloClimb').lastChild.textContent = `Steep climb, ${enter}% and more, with its average grade`;
    $('haloVery').lastChild.textContent = `Very steep climb, ${very}% and more`;
    $('haloDescent').lastChild.textContent = `Steep descent, below −${Math.abs(cuts[0])}%`;
    $('haloRough').lastChild.textContent = activity.sharpTurns ? 'Very rough: path or technical trail' : `Technical trail (SAC T${activity.rough.technical} and more)`;
    $('haloLoose').hidden = !activity.rough.loose;
    $('haloBumpy').hidden = !activity.rough.bumpy;
    $('markerSharp').hidden = !activity.sharpTurns;
    $('markerUturn').hidden = $('markerLoop').hidden = $('lineLoop').hidden = !activity.defects;
    $('panelUturn').lastChild.textContent = activity.defects ? 'U-turn and waypoint on the curve' : 'Waypoint on the curve';
    $('panelBand').hidden = !activity.defects;
    $('roughToggleText').textContent = activity.sharpTurns ? 'Rough surface sections' : 'Technical trail sections';
    $('panelStrip').lastChild.textContent = activity.sharpTurns ? 'Strips under it: surface (blue, orange, purple), then rough sections' : 'Strips under it: surface (blue, orange, purple), then technical trail';
    $('panelBand').lastChild.textContent = activity.sharpTurns ? 'Pink band: small loop; yellow tick on top: sharp turn' : 'Pink band: small loop';
}

function renderTrip() {
    renderLegend();
    // a run and a bike ride are not the same length
    const { min, max, step } = distanceRange(settings.profiles[settings.active].costing);
    Object.assign($('distance'), { min, max, step });
    settings.trip.distance = Math.min(max, Math.max(min, settings.trip.distance));
    $('heading').value = settings.trip.heading ?? '';
    for (const key of ['distance', 'gain', 'count', 'seed']) {
        $(key).value = settings.trip[key];
    }
    for (const [name, format] of Object.entries(sliders)) {
        $(`${name}Out`).textContent = format();
    }
}
$('heading').oninput = () => {
    settings.trip.heading = $('heading').value === '' ? null : Number($('heading').value);
    persist();
};
for (const key of ['distance', 'gain', 'count', 'seed']) {
    $(key).oninput = () => {
        settings.trip[key] = Number($(key).value);
        persist();
        if (sliders[key]) {
            $(`${key}Out`).textContent = sliders[key]();
        }
    };
}

// ---------------------------------------------------------------- results

let candidates = [];
let selected = null;
let abort = null;
// request and config the candidates were generated with: edits re-route with the same ones
let current = null;
let waypointMarkers = [];

const scoreColor = (total) => `hsl(${Math.round((Math.max(0, total) / 100) * 120)} 55% 42%)`;
const percent = (value) => (value === null ? '–' : `${Math.round(value * 100)}%`);

function drawCandidates() {
    map.getSource('others')?.setData({
        type: 'FeatureCollection',
        features: candidates.filter((candidate) => candidate !== selected).map((candidate) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: candidate.shape } }))
    });
    if (selected) {
        const point = (coordinates, color, stroke = '#fff') => ({ type: 'Feature', properties: { color, stroke }, geometry: { type: 'Point', coordinates } });
        map.getSource('selected')?.setData({ type: 'FeatureCollection', features: routeSegments(selected, overlays.colorBy) });
        map.getSource('sections')?.setData({
            type: 'FeatureCollection',
            features: selected.stats.sections.map((section) => ({
                type: 'Feature',
                properties: { group: section.group, kind: section.kind, label: section.label, lengthM: section.lengthM },
                geometry: { type: 'LineString', coordinates: section.coordinates }
            }))
        });
        map.getSource('detours')?.setData({
            type: 'FeatureCollection',
            features: selected.stats.detours.map((detour) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: detour.coordinates } }))
        });
        map.getSource('issues')?.setData({
            type: 'FeatureCollection',
            features: [
                ...selected.stats.uturnPoints.map((coordinates) => point(coordinates, '#d62828')),
                ...selected.stats.detours.map((detour) => point(detour.apex, '#e91e8c')),
                ...selected.stats.sharpTurnPoints.map((coordinates) => point(coordinates, '#ffd60a', '#222'))
            ]
        });
    }
}

function renderResults() {
    const sorted = [...candidates].sort(byRank);
    $('results').replaceChildren(
        ...sorted.map((candidate, rank) => {
            const { stats } = candidate;
            const card = document.createElement('div');
            card.className = `card${candidate === selected ? ' selected' : ''}`;
            card.innerHTML = `
                <header><span>#${rank + 1} · ${stats.distanceKm.toFixed(1)} km${candidate.edited ? ' <em>edited</em>' : ''}</span><span class="score" style="background:${scoreColor(candidate.score.total)}">${candidate.score.total}</span></header>
                <dl>
                    <div><dt>gain</dt><dd${candidate.score.gainOk ? '' : ' style="color:#d62828;font-weight:700" title="outside the gain tolerance"'}>${stats.gain} m</dd></div>
                    <div><dt>${stats.activity.unpavedLabel}</dt><dd>${percent(stats.unpavedShare)}</dd></div>
                    <div><dt>exposed</dt><dd>${percent(stats.exposure)}</dd></div>
                    <div><dt>overlap</dt><dd>${percent(stats.overlap)}</dd></div>
                    <div><dt>${stats.activity.infraLabel}</dt><dd>${percent(stats.infraShare)}</dd></div>
                    ${stats.activity.defects ? `<div class="${stats.uturns ? 'bad' : ''}"><dt>u-turns</dt><dd>${stats.uturns}</dd></div>
                    <div class="${stats.detours.length ? 'bad' : ''}"><dt>loops</dt><dd>${stats.detours.length}</dd></div>` : ''}
                    ${stats.activity.sharpTurns ? `<div><dt>sharp</dt><dd>${stats.sharpTurns}</dd></div>` : ''}
                    <div><dt>steep</dt><dd>${stats.steepKm.toFixed(1)} km</dd></div>
                    <div><dt>${stats.activity.roughLabel}</dt><dd>${stats.veryRoughKm.toFixed(1)} km</dd></div>
                    <div><dt>forest</dt><dd>${percent(stats.forestShare)}</dd></div>
                    <div><dt>water</dt><dd>${percent(stats.waterShare)}</dd></div>
                </dl>`;
            card.onclick = () => {
                autoSelected = false;
                select(candidate);
            };
            return card;
        })
    );
    drawCandidates();
}

// consecutive edges of one class (surface or grade bin) become one line, so the map stays light
function routeSegments(candidate, mode) {
    const classOf = (edge) => (mode === 'grade' ? gradeBin(edge.weighted_grade ?? 0, candidate.stats.gradeBins) : surfaceClass(edge.surface));
    const colorOf = (kind) => (mode === 'grade' ? GRADE_COLORS[kind] : COLORS[kind]);
    const features = [];
    let currentSegment = null;
    for (const edge of candidate.edges) {
        const kind = classOf(edge);
        const points = candidate.shape.slice(edge.begin_shape_index, edge.end_shape_index + 1);
        if (currentSegment && currentSegment.kind === kind) {
            currentSegment.coordinates.push(...points.slice(1));
        } else {
            currentSegment = { kind, coordinates: [...points] };
            features.push(currentSegment);
        }
    }
    return features.map(({ kind, coordinates }) => ({ type: 'Feature', properties: { color: colorOf(kind) }, geometry: { type: 'LineString', coordinates } }));
}

function renderBreakdown(candidate) {
    const rows = Object.entries(candidate.score.terms)
        .filter(([, term]) => term.weight > 0)
        .map(([name, term]) => {
            const satisfaction = Math.round((1 - term.penalty) * 100);
            return `<div class="term" title="weight ${term.weight}"><span>${TERM_LABELS[name]}</span><div class="bar"><i style="width:${satisfaction}%;background:${scoreColor(satisfaction)}"></i></div><span>${satisfaction}</span></div>`;
        });
    $('breakdown').innerHTML = `<b>Quality ${candidate.score.total}</b>${rows.join('')}`;
}

// ---------------------------------------------------------------- diagnosis: what is wrong, which setting to change

function diagnose(candidate) {
    const { stats } = candidate;
    const config = current?.config ?? configFor(settings);
    const request = current?.request ?? { distanceKm: settings.trip.distance, gainTarget: settings.trip.gain };
    const issues = [];
    // the settings of the other costing are not on the panel of this profile
    const available = (fix) => !fix.key || !schemaByKey[fix.key]?.costing || schemaByKey[fix.key].costing === config.costing;
    const add = (level, text, fixes) => issues.push({ level, text, fixes: fixes?.filter(available) });

    if (stats.uturns) {
        add('bad', `${stats.uturns} U-turn${stats.uturns > 1 ? 's' : ''} (red dots): the route goes into a dead end and straight back.`, [
            { text: 'click the numbered waypoint nearest to the dot to remove it' },
            { key: 'repairs', dir: 'raise', text: 'the generator removes the offending waypoint itself' },
            { key: 'through', dir: 'on', text: 'no U-turns on waypoints' },
            { key: 'snapRadius', dir: 'raise', text: 'waypoints stop snapping onto dead ends' },
            { key: 'wUturn', dir: 'raise', text: 'push such candidates down the ranking' }
        ]);
    }
    if (stats.detours.length) {
        add('bad', `${stats.detours.length} small loop${stats.detours.length > 1 ? 's' : ''}, ${Math.round(stats.detourLengthM)} m in total (pink): the route leaves a junction and comes back to it.`, [
            { text: 'click the numbered waypoint nearest to the pink part to remove it' },
            { key: 'repairs', dir: 'raise', text: 'the generator drops the waypoint that causes it' },
            { key: 'waypointsMax', dir: 'lower', text: 'fewer waypoints, fewer forced stops' },
            { key: 'distanceTolerance', dir: 'raise', text: 'no need to pad the distance' },
            { key: 'wDetour', dir: 'raise', text: 'push such candidates down the ranking' },
            { key: 'useRoads', dir: 'raise', text: 'avoiding every road can force a detour' }
        ]);
    }
    if (stats.overlap > config.overlapLimit * 0.4) {
        add('warn', `${Math.round(stats.overlap * 100)}% of the route rides the same road twice.`, [
            { key: 'wOverlap', dir: 'raise', text: 'push out-and-back candidates down' },
            { key: 'waypointsMin', dir: 'raise', text: 'more waypoints spread the loop out' },
            { key: 'aspectMin', dir: 'raise', text: 'rounder loops come back on a different road' }
        ]);
    }
    if (stats.exposure > config.exposureLimit * 0.7) {
        add('warn', `Road exposure ${Math.round(stats.exposure * 100)}%: much of the route is on motor roads ${stats.activity.sidewalk ? 'without a sidewalk' : 'outside bike infrastructure'}.`, [
            { key: 'nonNetworkPenalty', dir: 'raise', text: 'prefer bicycle networks' },
            { key: 'useRoads', dir: 'lower', text: 'prefer tracks and cycleways' },
            { key: 'unpavedPreference', dir: 'raise', text: 'tracks become attractive' },
            { key: 'sidewalkFactor', dir: 'raise', text: 'leave the roadside for paths' },
            { key: 'trailPreference', dir: 'raise', text: 'trails become cheaper, town dearer' },
            { key: 'wExposure', dir: 'raise', text: 'push busy candidates down' }
        ]);
    }
    const unpavedGap = stats.unpavedShare - config.targetUnpaved;
    if (unpavedGap < -0.15) {
        add('warn', `Only ${Math.round(stats.unpavedShare * 100)}% gravel / dirt, target ${Math.round(config.targetUnpaved * 100)}%.`, [
            { key: 'unpavedPreference', dir: 'raise', text: 'the main lever for more gravel' },
            { key: 'avoidBadSurfaces', dir: 'lower', text: 'stop penalising rough surfaces' },
            { key: 'bicycleType', dir: 'Mountain', text: 'barely slowed by dirt' }
        ]);
    } else if (unpavedGap > 0.15) {
        add('info', `${Math.round(stats.unpavedShare * 100)}% gravel / dirt, above the ${Math.round(config.targetUnpaved * 100)}% target.`, [{ key: 'unpavedPreference', dir: 'lower', text: 'less dirt' }]);
    }
    const distanceError = stats.distanceKm / request.distanceKm - 1;
    if (Math.abs(distanceError) > config.distanceTolerance) {
        add('info', `Distance is ${distanceError > 0 ? '+' : ''}${(distanceError * 100).toFixed(0)}% off the target, outside the ±${Math.round(config.distanceTolerance * 100)}% tolerance.`, [
            { key: 'maxIterations', dir: 'raise', text: 'more rescaling attempts' },
            { key: 'distanceTolerance', dir: 'raise', text: 'accept a wider band' }
        ]);
    }
    if (request.gainTarget) {
        const gainError = (stats.gain - request.gainTarget) / Math.max(request.gainTarget, 200);
        if (Math.abs(gainError) > config.gainTolerance) {
            add('info', `Gain ${stats.gain} m, ${gainError > 0 ? 'above' : 'below'} the ${request.gainTarget} m target (±${Math.round(config.gainTolerance * 100)}%).`, [
                { key: 'useHills', dir: gainError > 0 ? 'lower' : 'raise', text: gainError > 0 ? 'flatter routes' : 'hillier routes' },
                { key: 'gainTolerance', dir: 'raise', text: 'accept a wider band' }
            ]);
        }
    }
    if (stats.sharpTurnsPerKm > config.sharpTurnsPerKm * 0.6) {
        add('info', `${stats.sharpTurns} sharp turns (yellow dots).`, [{ key: 'maneuverPenalty', dir: 'raise', text: 'straighter routes' }]);
    }
    return issues;
}

function renderIssues(candidate) {
    const issues = diagnose(candidate);
    const holder = $('issues');
    holder.replaceChildren();
    if (!issues.length) {
        holder.innerHTML = '<div class="issue ok">No defect found on this candidate.</div>';
        return;
    }
    for (const issue of issues) {
        const block = document.createElement('div');
        block.className = `issue ${issue.level}`;
        const title = document.createElement('div');
        title.textContent = issue.text;
        block.append(title);
        const list = document.createElement('ul');
        for (const fix of issue.fixes) {
            const entry = document.createElement('li');
            if (fix.key) {
                const link = document.createElement('a');
                link.textContent = `${schemaByKey[fix.key].label} ${fix.dir === 'raise' ? '↑' : fix.dir === 'lower' ? '↓' : `→ ${fix.dir}`}`;
                link.onclick = () => focusSetting(fix.key);
                entry.append(link, ` ${fix.text}`);
            } else {
                entry.textContent = fix.text;
            }
            list.append(entry);
        }
        block.append(list);
        holder.append(block);
    }
}

// ---------------------------------------------------------------- waypoints: remove / move

function clearWaypointMarkers() {
    for (const waypointMarker of waypointMarkers) {
        waypointMarker.remove();
    }
    waypointMarkers = [];
}

function showWaypoints(candidate) {
    clearWaypointMarkers();
    const points = resample(candidate.shape, 20);
    candidate.waypoints.forEach((waypoint, index) => {
        // shown where the route actually passes the waypoint
        let nearest = points[0];
        let nearestDistance = Infinity;
        for (const point of points) {
            const distance = (point[0] - waypoint[0]) ** 2 + ((point[1] - waypoint[1]) * 1.4) ** 2;
            if (distance < nearestDistance) {
                nearestDistance = distance;
                nearest = point;
            }
        }
        const element = document.createElement('div');
        element.className = 'wp';
        element.textContent = String(index + 1);
        element.title = 'click: remove this waypoint · drag: move it';
        let dragged = false;
        const waypointMarker = new maplibregl.Marker({ element, draggable: true }).setLngLat(nearest).addTo(map);
        waypointMarker.on('dragstart', () => (dragged = true));
        waypointMarker.on('dragend', () => {
            const { lng, lat } = waypointMarker.getLngLat();
            editWaypoints(candidate.waypoints.map((existing, position) => (position === index ? [lng, lat] : existing)));
        });
        element.addEventListener('click', (event) => {
            event.stopPropagation();
            if (!dragged) {
                editWaypoints(candidate.waypoints.filter((_, position) => position !== index));
            }
            dragged = false;
        });
        waypointMarkers.push(waypointMarker);
    });
}

// null | 'waypoint' (edit the selected loop) | 'via' (must-pass point for the next Generate) | 'approach' (where the loop starts)
let addMode = null;

function setAddMode(mode) {
    addMode = mode;
    $('addWaypoint').classList.toggle('active', mode === 'waypoint');
    $('addWaypoint').textContent = mode === 'waypoint' ? 'Click the map… (Esc)' : '+ Waypoint';
    $('addVia').classList.toggle('active', mode === 'via');
    $('addVia').textContent = mode === 'via' ? 'Click the map… (Esc)' : '+ Must-pass point';
    $('addApproach').classList.toggle('active', mode === 'approach');
    $('addApproach').textContent = mode === 'approach' ? 'Click the map… (Esc)' : '+ Approach (where you start)';
    map.getCanvas().style.cursor = mode ? 'crosshair' : '';
}

$('addWaypoint').onclick = () => setAddMode(addMode === 'waypoint' ? null : 'waypoint');
$('addVia').onclick = () => setAddMode(addMode === 'via' ? null : 'via');
$('addApproach').onclick = () => setAddMode(addMode === 'approach' ? null : 'approach');

// ---------------------------------------------------------------- must-pass points (before generating)

let viaPoints = [];
let viaMarkers = [];

function showViaPoints() {
    for (const viaMarker of viaMarkers) {
        viaMarker.remove();
    }
    viaMarkers = viaPoints.map((point, index) => {
        const element = document.createElement('div');
        element.className = 'wp via';
        element.textContent = String(index + 1);
        element.title = 'must-pass point: click to remove, drag to move';
        let dragged = false;
        const viaMarker = new maplibregl.Marker({ element, draggable: true }).setLngLat(point).addTo(map);
        viaMarker.on('dragstart', () => (dragged = true));
        viaMarker.on('dragend', () => {
            const { lng, lat } = viaMarker.getLngLat();
            viaPoints[index] = [lng, lat];
        });
        element.addEventListener('click', (event) => {
            event.stopPropagation();
            if (!dragged) {
                viaPoints.splice(index, 1);
                showViaPoints();
            }
            dragged = false;
        });
        return viaMarker;
    });
    $('clearVia').hidden = !viaPoints.length;
    $('viaHint').textContent = viaPoints.length ? `${viaPoints.length} must-pass point${viaPoints.length > 1 ? 's' : ''}: every loop goes through ${viaPoints.length > 1 ? 'them' : 'it'}. Click Generate to apply.` : '';
}

let trailheadMarker = null;

// where you start when the loop is around the red pin: the way to the pin and back counts in the loop
let approachPoint = null;
let approachMarker = null;

function setApproach(point) {
    approachPoint = point;
    approachMarker?.remove();
    approachMarker = null;
    if (point) {
        const element = document.createElement('div');
        element.className = 'wp via approach';
        element.textContent = 'A';
        element.title = 'where you start (approach): click to remove, drag to move';
        let dragged = false;
        approachMarker = new maplibregl.Marker({ element, draggable: true }).setLngLat(point).addTo(map);
        approachMarker.on('dragstart', () => (dragged = true));
        approachMarker.on('dragend', () => {
            const { lng, lat } = approachMarker.getLngLat();
            approachPoint = [lng, lat];
        });
        element.addEventListener('click', (event) => {
            event.stopPropagation();
            if (!dragged) {
                setApproach(null);
            }
            dragged = false;
        });
    }
    $('clearApproach').hidden = !point;
    $('addApproach').hidden = false;
}
$('clearApproach').onclick = () => setApproach(null);

function addViaPoint(point) {
    viaPoints.push(point);
    showViaPoints();
}

$('clearVia').onclick = () => {
    viaPoints = [];
    showViaPoints();
};

// inserted in loop order: before the first waypoint that the route reaches after the new point
function addWaypoint(point) {
    const { meters } = locate(track, point);
    const waypoints = selected.waypoints;
    const next = waypoints.findIndex((waypoint) => locate(track, waypoint).meters > meters);
    const index = next === -1 ? waypoints.length : next;
    editWaypoints([...waypoints.slice(0, index), point, ...waypoints.slice(index)]);
}

async function editWaypoints(waypoints, restore = false) {
    if (!selected || !current) {
        return;
    }
    if (!waypoints.length) {
        $('status').textContent = 'a loop needs at least one waypoint';
        showWaypoints(selected);
        return;
    }
    $('status').textContent = 'rerouting…';
    try {
        const updated = await rerouteCandidate(selected, waypoints, current.request, current.config, api);
        if (restore) {
            updated.edited = false;
            updated.originalWaypoints = undefined;
        }
        candidates = candidates.map((candidate) => (candidate === selected ? updated : candidate));
        $('status').textContent = `rerouted through ${waypoints.length} waypoint${waypoints.length > 1 ? 's' : ''}`;
        select(updated, false);
    } catch (error) {
        $('status').textContent = `reroute failed: ${error.message}`;
        showWaypoints(selected);
    }
}

$('detailToggle').onclick = () => {
    const collapsed = $('detail').classList.toggle('collapsed');
    $('detailToggle').textContent = collapsed ? 'Details ▴' : 'Details ▾';
};

const legendClosed = localStorage.getItem('loopdemo.legend') === 'closed';
$('mapLegend').classList.toggle('closed', legendClosed);
$('legendToggle').textContent = legendClosed ? 'Legend ▸' : 'Legend ▾';
$('legendToggle').onclick = () => {
    const closed = $('mapLegend').classList.toggle('closed');
    $('legendToggle').textContent = closed ? 'Legend ▸' : 'Legend ▾';
    localStorage.setItem('loopdemo.legend', closed ? 'closed' : 'open');
};

$('restoreWaypoints').onclick = () => {
    if (selected?.originalWaypoints) {
        editWaypoints(selected.originalWaypoints, true);
    }
};

const km = (value) => `${value.toFixed(1)} km`;

function stack(items) {
    const shown = items.filter((item) => item.value > 0.005);
    const total = shown.reduce((sum, item) => sum + item.value, 0) || 1;
    return `<div class="stack">${shown.map((item) => `<i style="width:${(item.value / total) * 100}%;background:${item.color}" title="${item.label}"></i>`).join('')}</div>
        <div class="stackkey">${shown.map((item) => `<span><i style="background:${item.color}"></i>${item.label}</span><span>${km(item.value)} · ${Math.round((item.value / total) * 100)}%</span>`).join('')}</div>`;
}

// Valhalla `use` + road class folded into what a rider cares about
function roadTypes(stats) {
    const groups = { cycleway: ['Cycleway', '#2e8b57'], track: ['Track', '#a0522d'], trail: ['Path / trail', '#7b2cbf'], quiet: ['Quiet road', '#7aa6c2'], tertiary: ['Tertiary road', '#e0a030'], busy: ['Busy road', '#d62828'], other: ['Other', '#999'] };
    const totals = {};
    const add = (key, length) => (totals[key] = (totals[key] ?? 0) + length);
    for (const [use, length] of Object.entries(stats.uses)) {
        if (use === 'cycleway' || use === 'mountain_bike') add('cycleway', length);
        else if (use === 'track') add('track', length);
        else if (['path', 'footway', 'pedestrian', 'bridleway', 'steps'].includes(use)) add('trail', length);
        else if (use !== 'road') add(['service_road', 'driveway', 'living_street', 'alley'].includes(use) ? 'quiet' : 'other', length);
    }
    for (const [roadClass, length] of Object.entries(stats.roadClasses)) {
        add(['motorway', 'trunk', 'primary', 'secondary'].includes(roadClass) ? 'busy' : roadClass === 'tertiary' ? 'tertiary' : 'quiet', length);
    }
    return Object.entries(groups).map(([key, [label, color]]) => ({ label, color, value: totals[key] ?? 0 }));
}

function sectionRow(section, index) {
    const grade = section.group === 'grade';
    const detail = grade ? `max ${Math.abs(section.maxGrade)}%` : '';
    const color = SECTION_HEX[section.kind];
    const name = section.names.length ? ` · ${section.names[0]}` : '';
    return `<button class="section" style="border-left-color:${color}" data-index="${index}" title="Show on the map"><b>${section.label}</b> ${section.lengthM >= 1000 ? km(section.lengthM / 1000) : `${Math.round(section.lengthM)} m`} <small>at km ${section.startKm.toFixed(1)} ${detail}${name}</small></button>`;
}

function renderStats(candidate) {
    const { stats } = candidate;
    const hours = candidate.timeSeconds / 3600;
    const time = `${Math.floor(hours)} h ${String(Math.round((hours % 1) * 60)).padStart(2, '0')}`;
    const steep = stats.sections.filter((section) => section.group === 'grade' && section.kind !== 'descent').sort((first, second) => second.lengthM * second.avgGrade - first.lengthM * first.avgGrade);
    const descents = stats.sections.filter((section) => section.kind === 'descent').sort((first, second) => second.lengthM - first.lengthM);
    const rough = stats.sections.filter((section) => section.kind === 'veryRough').sort((first, second) => second.lengthM - first.lengthM);
    const key = (label, value) => `<div><span>${label}</span><b>${value}</b></div>`;
    $('stats').innerHTML = `
        <h5>Route</h5>
        <div class="keynums">
            ${key('distance', km(stats.distanceKm))}
            ${key('time', candidate.timeSeconds ? time : '–')}
            ${key('avg speed', candidate.timeSeconds ? `${(stats.distanceKm / hours).toFixed(1)} km/h` : '–')}
            ${key('gain', `${stats.gain} m`)}
            ${key('loss', `${stats.loss} m`)}
            ${key('m / km', Math.round(stats.gain / stats.distanceKm))}
            ${key('lowest', stats.minElevation === null ? '–' : `${Math.round(stats.minElevation)} m`)}
            ${key('highest', stats.maxElevation === null ? '–' : `${Math.round(stats.maxElevation)} m`)}
            ${key('max slope', `+${stats.maxUp}% / ${stats.maxDown}%`)}
            ${key('steep climbs', km(stats.steepKm))}
            ${key(stats.activity.sharpTurns ? 'very rough' : 'technical trail', km(stats.veryRoughKm))}
            ${key(stats.activity.infraLabel, percent(stats.infraShare))}
        </div>
        <h5>Surface</h5>
        ${stack(Object.entries(stats.surfaces).map(([surface, value]) => ({ label: surface.replace('_', ' '), color: SURFACE_COLORS[surface] ?? '#999', value })).sort((first, second) => second.value - first.value))}
        <h5>Grade</h5>
        ${stack(stats.gradeBins.map((bin, index) => ({ label: bin.label, color: GRADE_COLORS[index], value: stats.gradeKm[index] })))}
        <h5>Road type</h5>
        ${stack(roadTypes(stats))}
        <h5>Steepest climbs (${steep.length})</h5>
        ${steep.slice(0, 5).map((section) => sectionRow(section, stats.sections.indexOf(section))).join('') || '<small>none</small>'}
        <h5>Steep descents (${descents.length})</h5>
        ${descents.slice(0, 3).map((section) => sectionRow(section, stats.sections.indexOf(section))).join('') || '<small>none</small>'}
        <h5>Very rough surface (${rough.length})</h5>
        ${rough.slice(0, 5).map((section) => sectionRow(section, stats.sections.indexOf(section))).join('') || '<small>none</small>'}`;
    $('stats').querySelectorAll('.section').forEach((button) => {
        button.onclick = () => focusSection(stats.sections[Number(button.dataset.index)]);
    });
}

// ---------------------------------------------------------------- map <-> profile link

const profile = createProfile({
    canvas: $('profile'),
    tip: $('profileTip'),
    onHover: (meters) => {
        hoverMeters = meters;
        updateMapCursor();
    },
    onSelect: (meters) => pinAt(meters, { center: true })
});
let track = null;
let hoverMeters = null;
let pinnedMeters = null;

function updateMapCursor() {
    const meters = hoverMeters ?? pinnedMeters;
    map.getSource('cursor')?.setData(meters === null || !track ? empty : { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: pointAt(track, meters) } });
}

function clearPin() {
    pinnedMeters = null;
    profile.setPinned(null);
    map.getSource('focus')?.setData(empty);
    updateMapCursor();
}

/** Pin a position (and the section it is in) on both the map and the profile. */
function pinAt(meters, { center = false, section = profile.sectionAt(meters), fit = false } = {}) {
    pinnedMeters = meters;
    profile.setPinned(meters, section);
    map.getSource('focus')?.setData(section ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: section.coordinates } } : empty);
    updateMapCursor();
    if (fit && section) {
        const box = section.coordinates.reduce((bounds, point) => bounds.extend(point), new maplibregl.LngLatBounds(section.coordinates[0], section.coordinates[0]));
        map.fitBounds(box, { padding: { top: 80, left: 80, right: 80, bottom: $('detail').classList.contains('collapsed') ? 120 : 320 }, maxZoom: 16, duration: 600 });
    } else if (center && !map.getBounds().contains(pointAt(track, meters))) {
        map.easeTo({ center: pointAt(track, meters), duration: 400 });
    }
}

function focusSection(section) {
    pinAt((track.cumulative[section.from] + track.cumulative[section.to]) / 2, { section, fit: true });
}

addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        setAddMode(null);
        clearPin();
    }
});

for (const [name, other] of [['tabQuality', 'tabStats'], ['tabStats', 'tabQuality']]) {
    $(name).onclick = () => {
        $(name).classList.add('on');
        $(other).classList.remove('on');
        $('breakdown').hidden = name !== 'tabQuality';
        $('stats').hidden = name !== 'tabStats';
    };
}

$('showGrade').checked = overlays.grade;
$('showRough').checked = overlays.rough;
$('colorBy').value = overlays.colorBy;
$('showGrade').onchange = () => {
    overlays.grade = $('showGrade').checked;
    applyOverlayState();
};
$('showRough').onchange = () => {
    overlays.rough = $('showRough').checked;
    applyOverlayState();
};
$('colorBy').onchange = () => {
    overlays.colorBy = $('colorBy').value;
    applyOverlayState();
    drawCandidates();
};

function select(candidate, fit = true) {
    selected = candidate;
    $('detail').hidden = false;
    track = profile.setRoute(candidate);
    hoverMeters = null;
    clearPin();
    renderBreakdown(candidate);
    renderStats(candidate);
    renderIssues(candidate);
    $('restoreWaypoints').hidden = !candidate.edited;
    $('addWaypoint').hidden = false;
    $('request').textContent =
        `costing_options ${JSON.stringify(candidate.options)}\n` +
        `${candidate.waypoints.length} waypoints · ${candidate.attempts} route calls · ${candidate.repairs} repairs · length error ${(candidate.lengthError * 100).toFixed(1)}%`;
    renderResults();
    showWaypoints(candidate);
    if (fit) {
        const bounds = candidate.shape.reduce((box, point) => box.extend(point), new maplibregl.LngLatBounds(candidate.shape[0], candidate.shape[0]));
        map.fitBounds(bounds, { padding: { top: 40, left: 40, right: 40, bottom: $('detail').classList.contains('collapsed') ? 90 : 290 }, duration: 600 });
    }
}

let autoSelected = true;

function selectBest() {
    const best = [...candidates].sort(byRank)[0];
    if (best) {
        autoSelected = true;
        select(best);
    }
}

// the server builds loops in batches: a few come back fast and the best ones are the cleanest
const SERVER_BATCH = 4;
// the most loops the server gives in one request (service_limits.round_trip.max_candidates)
const SERVER_MAX = 10;
let serverBatches = 0;

function sameLoop(first, second) {
    const step = Math.max(1, Math.floor(first.shape.length / 40));
    let near = 0;
    let sampled = 0;
    for (let index = 0; index < first.shape.length; index += step) {
        sampled++;
        near += second.shape.some((point) => haversine(first.shape[index], point) < 30) ? 1 : 0;
    }
    return near / sampled > 0.9;
}

async function moreLoops() {
    if (!current || !abort) {
        return;
    }
    $('moreLoops').disabled = true;
    serverBatches++;
    const request = { ...current.request, count: SERVER_BATCH, seed: current.request.seed + serverBatches * 1000 };
    const before = candidates.length;
    try {
        await generateServerLoops(request, current.config, api, {
            signal: abort.signal,
            onCandidate: (candidate) => {
                if (!candidates.some((existing) => sameLoop(candidate, existing))) {
                    candidates.push(candidate);
                    renderResults();
                }
            }
        });
        $('status').textContent = `${candidates.length - before} more loops`;
    } catch (error) {
        $('status').textContent = `more loops failed: ${error.message}`;
    }
    $('moreLoops').disabled = false;
}

$('moreLoops').onclick = moreLoops;

async function generate() {
    abort?.abort();
    abort = new AbortController();
    candidates = [];
    selected = null;
    clearWaypointMarkers();
    $('detail').hidden = true;
    for (const name of ['selected', 'issues', 'detours']) {
        map.getSource(name)?.setData(empty);
    }
    renderResults();
    $('generate').disabled = true;
    const { lng, lat } = marker.getLngLat();
    const started = performance.now();
    const request = {
        start: [lng, lat],
        distanceKm: settings.trip.distance,
        gainTarget: settings.trip.gain,
        count: settings.trip.count,
        seed: settings.trip.seed,
        heading: settings.trip.heading,
        approach: approachPoint ? [...approachPoint] : null,
        via: viaPoints.map((point) => [...point])
    };
    const config = { ...configFor(settings) };
    if (request.approach && !config.serverEngine) {
        request.approach = null;
        $('status').textContent = 'the approach needs the server engine: ignored';
    }
    // in town, the loop starts at the edge of it and the way there and back counts
    trailheadMarker?.remove();
    trailheadMarker = null;
    let approachNote = '';
    if (config.serverEngine && config.autoApproach && !request.approach) {
        $('status').textContent = 'looking for the edge of town…';
        try {
            const found = await findApproach(request, config, api);
            if (found) {
                request.approach = request.start;
                request.start = found.point;
                approachNote = ` · ${found.km.toFixed(1)} km to the edge of town, there and back included`;
                const element = document.createElement('div');
                element.className = 'wp via approach';
                element.textContent = 'T';
                element.title = 'the loop starts here: the nearest paths outside the town';
                trailheadMarker = new maplibregl.Marker({ element }).setLngLat(found.point).addTo(map);
            }
        } catch (error) {
            console.warn(`edge of town: ${error.message}`);
        }
    }
    serverBatches = 0;
    $('moreLoops').hidden = !config.serverEngine;
    if (config.serverEngine) {
        request.count = Math.min(request.count, SERVER_MAX);
    }
    current = { request, config };
    autoSelected = true;
    $('status').textContent = 'generating…';
    let lastError = '';
    let serverWarnings = [];
    await (config.serverEngine ? generateServerLoops : generateLoops)(request, config, api, {
        signal: abort.signal,
        onWarnings: (warnings) => {
            serverWarnings = warnings;
        },
        onCandidate: (candidate, replaced) => {
            if (replaced) {
                candidates = candidates.map((existing) => (existing === replaced ? candidate : existing));
                if (selected === replaced && autoSelected) {
                    select(candidate, false);
                }
            } else {
                candidates.push(candidate);
            }
            renderResults();
        },
        onFirstPass: () => {
            if (request.gainTarget && config.gainRetries) {
                $('status').textContent = 'looking for better gain…';
            }
            if (autoSelected) {
                selectBest();
            }
        },
        onProgress: ({ done, total, error }) => {
            lastError = error ?? lastError;
            $('status').textContent = `${done}/${total} candidates${lastError ? ` · last error: ${lastError}` : ''}`;
        }
    });
    $('generate').disabled = false;
    $('status').textContent = `${candidates.length} loops in ${((performance.now() - started) / 1000).toFixed(1)} s · ${PROFILE_DEFAULTS[settings.active].label} profile${approachNote}${lastError ? ` · last error: ${lastError}` : ''}`;
    const best = [...candidates].sort(byRank)[0];
    if (best) {
        // the server says it for itself, in the same measure as the loops it returned
        const gainMissed = config.serverEngine ? serverWarnings.some(({ code }) => code === 406) : !best.score.gainOk;
        for (const { code, text } of serverWarnings) {
            if (code !== 406) {
                $('status').textContent += ` · ${text}`;
            }
        }
        if (gainMissed) {
            const tolerance = Math.round(config.gainTolerance * 100);
            const closest = candidates.reduce((nearest, candidate) => (Math.abs(candidate.stats.gain - request.gainTarget) < Math.abs(nearest.stats.gain - request.gainTarget) ? candidate : nearest));
            $('status').textContent += ` · none within the gain target: closest has ${closest.stats.gain} m, wanted ${request.gainTarget} m ±${tolerance}%${request.via.length && !config.serverEngine ? ' (the must-pass points may force the climb)' : ''}`;
        }
        if (autoSelected && best !== selected) {
            select(best, false);
        }
    }
}

$('generate').onclick = generate;
$('reroll').onclick = () => {
    settings.trip.seed += 1;
    persist();
    renderTrip();
    generate();
};

renderProfiles();
renderSettings();
renderTrip();
applyBasemap();
