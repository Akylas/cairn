# Loop generator demo

Try cycling, running and hiking loops on cairn's own Valhalla, built from the fork in `valhalla/`
([massif-maps/valhalla](https://github.com/massif-maps/valhalla), branch `shared`: the `round_trip` action, `unpaved_preference` for bicycle and pedestrian, and
upstream 3.9.3 with `mjolnir.pedestrian_areas`). The page asks for loops of a given distance and gain, scores
them, draws them with their elevation profile and shows what is wrong with each.

## Run it

You need what the cairn pipeline builds, from a clone with `--recurse-submodules`:

```shell
npm install && npm run build:valhalla            # in cairn: valhalla_service and the tile tools from the fork
cairn valhalla-tiles --area $AREA                # tiles, with "pedestrian_areas": true (config/valhalla.json)
cairn valhalla-package --area $AREA              # valhalla_tiles.tar
cd demos/loop-demo && npm install && npm start   # http://localhost:5183
```

It reads, relative to the cairn folder: `valhalla/build/valhalla_service`, `valhalla_tiles.tar`, `valhalla_admin/`,
`alpimaps_mbtiles/rhone-alpes/rhone-alpes.pmtiles` (OpenMapTiles layers: forest, water, built-up land) and
`rhone-alpes_contours.pmtiles` / `rhone-alpes_terrain.pmtiles` for the map. Environment: `PORT`, `VALHALLA_PORT`,
`VALHALLA_TILES`, `VALHALLA_SERVICE`, `DATA_DIR`. After rebuilding the tiles, restart: the service keeps the tar open.

## What is in it

- **Profiles.** Road, Gravel and MTB route with `bicycle`, Run, Trail run and Hike with `pedestrian`. Every setting
  explains what it moves (the `?` next to it) and settings are saved in the browser. Rules adapt to the activity
  (`public/activity.js`): steep means 8% for a bike and 16% for a walker, sharp turns and bike infrastructure only
  count for a bike, U-turns and small loops are not faults on foot.
- **Server engine** (default): one `round_trip` request returns the loops, the page traces and scores them.
  The client engine composes loops from `/route` calls instead (`public/loop.js`), kept to compare.
- **Heading:** the loops go out in one direction (`round_trip.heading`).
- **Must-pass points** and **approach**: "+ Approach (where you start)" puts a blue **A** pin, you start there, walk to
  the red pin and the loop is made around it; the way there and back counts (`round_trip.approach`).
- **Out of town:** Trail run and Hike have "Start the loop out of town". When the start is in town (built-up land and
  buildings in the basemap vector tiles, `context.mjs`, `/api/trailhead`) the loop starts at the nearest paths and
  tracks outside it (the blue **T** pin), if the way there and back is at most 40% of the distance.
- **Warnings** from the server (403 to 407) are shown in the status line.

## Files

| | |
| :-- | :-- |
| `server.mjs` | starts `valhalla_service`, serves the page, proxies `/api/route`, `/api/trace`, `/api/round_trip` |
| `context.mjs` | what the basemap tiles say: forest and water shares, where the town ends |
| `public/loop.js` | the client generator, the analysis of a loop, the calls to the server |
| `public/activity.js` | what each rule means for a bike and for a walker |
| `public/settings.js` | profiles, defaults and the schema of the settings panel |
| `public/app.js`, `profile.js` | the page: map, panels, elevation profile |
| `docs/` | design notes and measurements of the action, notes for the RFC |

The server logs one line per `round_trip` request (start, via points, length, gain, what came back), which is the
quickest way to see what the page asked for.
