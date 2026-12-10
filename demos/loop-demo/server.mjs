// Loop-generator demo server: runs cairn's own valhalla_service (the fork with the round_trip action)
// on the tiles it built, and serves the page. /api/route, /api/trace and /api/round_trip reach
// Valhalla; /api/context and /api/trailhead read the basemap vector tiles.
//
//   node demos/loop-demo/server.mjs
//   PORT=5183 VALHALLA_TILES=/path/to/tiles.tar node demos/loop-demo/server.mjs

import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from './context.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cairn = join(here, '..', '..');
const port = Number(process.env.PORT ?? 5183);
const valhallaPort = Number(process.env.VALHALLA_PORT ?? 8002);
const tilesExtract = process.env.VALHALLA_TILES ?? join(cairn, 'valhalla_tiles.tar');
const binary = process.env.VALHALLA_SERVICE ?? join(cairn, 'valhalla', 'build', 'valhalla_service');
const publicDir = join(here, 'public');
const maplibreDist = join(cairn, 'node_modules', 'maplibre-gl', 'dist');
const dataDir = process.env.DATA_DIR ?? join(cairn, 'alpimaps_mbtiles', 'rhone-alpes');
const pmtilesDist = join(here, 'node_modules', 'pmtiles', 'dist');
// served to the browser with range requests (pmtiles://): local contours and terrain
const dataFiles = new Set(['rhone-alpes_contours.pmtiles', 'rhone-alpes_terrain.pmtiles']);

for (const [label, path] of [['valhalla_service', binary], ['tiles', tilesExtract], ['maplibre-gl', maplibreDist], ['pmtiles (npm i)', pmtilesDist], ['basemap', join(dataDir, 'rhone-alpes.pmtiles')]]) {
    if (!existsSync(path)) {
        console.error(`missing ${label}: ${path}`);
        process.exit(1);
    }
}

const config = JSON.parse(readFileSync(join(cairn, 'config', 'valhalla.json'), 'utf8'));
config.mjolnir.tile_dir = join(cairn, 'valhalla_tiles');
config.mjolnir.tile_extract = tilesExtract;
delete config.mjolnir.traffic_extract;
config.mjolnir.admin = join(cairn, 'valhalla_admin', 'admins.sqlite');
config.mjolnir.timezone = join(cairn, 'valhalla_admin', 'timezones.sqlite');
config.httpd.service.listen = `tcp://127.0.0.1:${valhallaPort}`;
config.httpd.service.loopback = `ipc://${tmpdir()}/loopdemo_loopback`;
config.httpd.service.interrupt = `ipc://${tmpdir()}/loopdemo_interrupt`;
config.service_limits.bicycle.max_distance = 500000;
// out-and-back prototype excludes every edge of the outbound path
config.service_limits.max_exclude_locations = 5000;
const configPath = join(tmpdir(), 'loopdemo_valhalla.json');
writeFileSync(configPath, JSON.stringify(config, null, 1));

const valhalla = spawn(binary, [configPath, '4'], { stdio: ['ignore', 'inherit', 'inherit'] });
valhalla.on('exit', (code) => {
    console.error(`valhalla_service exited (${code})`);
    process.exit(1);
});
for (const signal of ['SIGINT', 'SIGTERM', 'exit']) {
    process.on(signal, () => {
        valhalla.kill();
        if (signal !== 'exit') {
            process.exit(0);
        }
    });
}

const context = createContext(join(dataDir, 'rhone-alpes.pmtiles'));

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json' };
const proxies = { '/api/route': 'route', '/api/trace': 'trace_attributes', '/api/round_trip': 'round_trip' };

/** One line per round_trip call (and per failed call) so a surprising result can be traced back to its request. */
function logProxied(pathname, body, status, answer) {
    try {
        if (pathname === '/api/round_trip') {
            const asked = JSON.parse(body);
            const [start, ...via] = asked.locations;
            const { length, candidates, seed, elevation_gain: gain } = asked.round_trip;
            const json = JSON.parse(answer);
            const trips = json.trip ? [json.trip, ...(json.alternates ?? []).map((alternate) => alternate.trip)] : [];
            const found = trips.map((trip) => `${trip.summary.length.toFixed(1)}km/${Math.round(trip.round_trip?.elevation_gain ?? 0)}m`).join(' ');
            console.log(`round_trip ${status} start=${start.lat.toFixed(5)},${start.lon.toFixed(5)} via=${via.length ? via.map((point) => `${point.lat.toFixed(5)},${point.lon.toFixed(5)}`).join(';') : 0} length=${length} gain=${gain?.target ?? '-'}±${gain?.tolerance ?? '-'} candidates=${candidates} seed=${seed} -> ${trips.length} loops: ${found}${json.error ? ` error=${json.error}` : ''}`);
        } else if (status >= 400) {
            const asked = JSON.parse(body);
            console.log(`${pathname} ${status} ${asked.shape_match ?? ''} ${answer.toString().slice(0, 200)}`);
        }
    } catch (error) {
        console.log(`${pathname} ${status} (not logged: ${error.message})`);
    }
}

function serveRange(request, response, path) {
    const { size } = statSync(path);
    const match = /bytes=(\d*)-(\d*)/.exec(request.headers.range ?? '');
    if (!match) {
        response.writeHead(200, { 'content-length': size, 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' });
        createReadStream(path).pipe(response);
        return;
    }
    const start = match[1] ? Number(match[1]) : size - Number(match[2]);
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    response.writeHead(206, { 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' });
    createReadStream(path, { start, end }).pipe(response);
}

function serveFile(response, root, relative) {
    const path = normalize(join(root, relative));
    if (!path.startsWith(root) || !existsSync(path)) {
        response.writeHead(404).end('not found');
        return;
    }
    response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
    response.end(readFileSync(path));
}

createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost');
    if (request.method === 'POST' && proxies[pathname]) {
        const chunks = [];
        for await (const chunk of request) {
            chunks.push(chunk);
        }
        try {
            const body = Buffer.concat(chunks);
            const upstream = await fetch(`http://127.0.0.1:${valhallaPort}/${proxies[pathname]}`, { method: 'POST', body });
            const answer = Buffer.from(await upstream.arrayBuffer());
            logProxied(pathname, body, upstream.status, answer);
            response.writeHead(upstream.status, { 'content-type': 'application/json' });
            response.end(answer);
        } catch (error) {
            response.writeHead(502, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: `valhalla unreachable: ${error.message}` }));
        }
        return;
    }
    if (request.method === 'GET' && pathname === '/api/trailhead') {
        const lat = Number(searchParams.get('lat'));
        const lon = Number(searchParams.get('lon'));
        const radius = Number(searchParams.get('radius') ?? 4000);
        try {
            const found = await context.trailheads(lon, lat, { radius });
            console.log(`trailhead start=${lat.toFixed(5)},${lon.toFixed(5)} town=${found.town} candidates=${found.candidates.map((candidate) => `${candidate.lat.toFixed(5)},${candidate.lon.toFixed(5)}(${candidate.crowMeters}m)`).join(' ')}`);
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(found));
        } catch (error) {
            response.writeHead(500, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: error.message }));
        }
        return;
    }
    if (request.method === 'POST' && pathname === '/api/context') {
        const chunks = [];
        for await (const chunk of request) {
            chunks.push(chunk);
        }
        try {
            const { shape, waterDistance } = JSON.parse(Buffer.concat(chunks).toString());
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(await context.analyze(shape, { waterDistance })));
        } catch (error) {
            response.writeHead(500, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: error.message }));
        }
        return;
    }
    if (pathname.startsWith('/data/') && dataFiles.has(pathname.slice(6))) {
        return serveRange(request, response, join(dataDir, pathname.slice(6)));
    }
    if (pathname === '/vendor/pmtiles.js') {
        return serveFile(response, pmtilesDist, 'pmtiles.js');
    }
    if (pathname === '/vendor/maplibre-gl.js') {
        return serveFile(response, maplibreDist, 'maplibre-gl.js');
    }
    if (pathname === '/vendor/maplibre-gl.css') {
        return serveFile(response, maplibreDist, 'maplibre-gl.css');
    }
    serveFile(response, publicDir, pathname === '/' ? 'index.html' : pathname);
}).listen(port, () => console.log(`loop demo on http://localhost:${port}`));
