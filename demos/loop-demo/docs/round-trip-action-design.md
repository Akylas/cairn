# Valhalla `round_trip` action: design draft

Status: implemented in the shared Valhalla fork, [massif-maps/valhalla](https://github.com/massif-maps/valhalla) branch `shared`, see section 10 for
what changed against this draft and for the measured results. Written to be turned into an upstream issue (RFC). The upstream issue and PR text must be rewritten by a human
(see Valhalla `CONTRIBUTING.md`, "Generative AI usage").

## 1. Problem

Given a start, a target length and a costing, return a few good loops (start = end) that do not retrace
themselves. Typical use: cycling, running, hiking, motorcycle rides.

Valhalla has no such action. Clients compose it from `/route` calls: place waypoints on an ellipse around the
start, route through them, measure the result, repair, rescale, repeat. The loop-demo in this repo does that
and measures what it costs:

| Measurement (40 km, 9 candidates, bicycle) | Value |
|---|---|
| `/route` calls per candidate | 7.1 on average, up to 13 |
| Share of calls spent on repairs (drop a waypoint, route again) | most of them |
| Loops with no spur or small loop, 8 repairs allowed | 81% |
| Loops with no spur or small loop, 0 repairs | 7% |
| Wall time, 3 parallel requests, local server | 1.4 s (40 km), 2.4 s (100 km) |
| Extra cost of steering gain (retry other directions) | about 3x the route calls |

Client composition cannot go below this: every attempt is a full route, a polyline round trip and a JSON
decode, and defects are only visible after the fact by comparing geometry. On a phone with an on-device engine
each call is more expensive and the number of calls grows with loop length.

The engine can do much better because it sees the graph:

- one forward expansion from the start already contains every candidate turnaround point, with its distance,
  cost and elevation change;
- overlap and self-crossing are exact (edge ids and node ids), not geometric guesses;
- the return leg can exclude the outbound edges with `AddUserAvoidEdges`, so a lasso or retrace cannot happen
  by construction.

## 2. Naming

`round_trip`, as in GraphHopper (`algorithm=round_trip`) and openrouteservice (`options.round_trip`), so users
find it. Alternative: `loop`. To be settled in the RFC issue.

## 3. API

`POST /round_trip` (also `valhalla_service config.json round_trip '<json>'`, `actor_t::round_trip`, and the
Python and Node bindings).

### Request

```json
{
  "locations": [{ "lat": 45.1885, "lon": 5.7245 }],
  "costing": "bicycle",
  "costing_options": { "bicycle": { "use_hills": 0.3, "use_roads": 0.4 } },
  "round_trip": {
    "length": 40,
    "length_tolerance": 0.1,
    "candidates": 6,
    "seed": 1,
    "elevation_gain": { "target": 600, "tolerance": 0.3 },
    "max_overlap": 0.05
  },
  "units": "kilometers",
  "directions_type": "none",
  "id": "grenoble-40"
}
```

Rules, following the existing actions:

- `locations`: exactly one. Correlated by Loki like any location (`radius`, `street_side_*` honoured).
- `costing` and `costing_options`: any costing that supports a backward-compatible expansion (everything that
  `/isochrone` accepts, so not multimodal or transit). All existing options apply (`exclude_*`, `avoid_polygons`,
  `exclude_locations`, bicycle `use_*`, ...). Nothing new in costing.
- `round_trip.length`: required, in `units`. Capped by `service_limits.round_trip.max_length`.
- `round_trip.length_tolerance`: fraction, default 0.1. Candidates outside it are dropped, not repaired.
- `round_trip.candidates`: how many loops to return at most, default 3, capped by
  `service_limits.round_trip.max_candidates`. Fewer may come back; never an invalid loop.
- `round_trip.seed`: makes the choice deterministic. Same request and same tiles give the same answer.
- `round_trip.elevation_gain`: optional. Needs tiles built with elevation; without it the field is ignored and a
  warning is added to `warnings` (same mechanism as other ignored options).
- `round_trip.max_overlap`: fraction of the length that may be travelled twice. Default 0.05. The shared access
  stretch at the start is the usual reason it is not 0.
- Not in the first version: time-dependent options (`date_time`), several locations (must-pass points),
  multimodal costing. They are rejected with a clear error, not ignored.

### Response

The response of `/route`: the best loop is `trip`, the others are `alternates`, so existing decoders (shape,
legs, summary) work unchanged. Every loop has an extra `round_trip` object next to `summary`:

```json
{
  "trip": {
    "locations": [...],
    "legs": [{ "shape": "...", "summary": {...} }, { "shape": "...", "summary": {...} }],
    "summary": {...},
    "round_trip": {
      "length_error": 0.018,
      "overlap": 0.011,
      "elevation_gain": 612,
      "elevation_loss": 588,
      "crossings": 1,
      "turnaround": { "lat": 45.21, "lon": 5.91 }
    },
    "warnings": []
  },
  "alternates": [{ "trip": {...} }],
  "id": "grenoble-40"
}
```

There is one leg per stretch of the loop (start to turnaround, turnaround to start; with places to pass, one per
place). `directions_type` works as for `/route` and defaults to `none` for this action. Per-edge attributes are
not returned; a client that wants them calls `/trace_attributes` on the shape. `json` and `pbf` output only.

### Errors

116 missing `round_trip.length`, 145 `date_time` not supported, 166 length over the limit, 169 too many
candidates, 140 unsupported costing, 447 no round trip found (isolated start). Warnings 403 (length outside the
tolerance), 404 (no elevation data), 405 (overlap above the maximum).

### Limits (`valhalla_build_config`)

```
service_limits.round_trip.max_length        = 150      # km
service_limits.round_trip.max_candidates    = 10
thor.round_trip.*  (none for now)
```

## 4. Algorithm

Built from pieces Valhalla already has: `thor::Dijkstras`, `TripLegBuilder`, `DynamicCost::AddUserAvoidEdges`,
bidirectional A*. No tile change, no change to any costing, no change to `Dijkstras` itself.

```
1. Loki: correlate the start, check limits.

2. Forward expansion  (new class thor::RoundTrip : public thor::Dijkstras, like thor::Centroid)
   Expand forward from the start with the request costing.
   Stop (ExpansionRecommendation) when a label's path distance exceeds reach_max.
   For every settled edge label keep, in vectors indexed by label id:
     - cumulative elevation gain and loss  (DirectedEdge::weighted_grade() * length, signed)
     - cumulative cost per metre            (costing quality: how much the profile likes this road)
   reach_max = 0.5 * length * (1 + tolerance)

3. Pick turnaround points
   Take labels whose path distance is in [reach_min, reach_max], reach_min = 0.5 * length * (1 - tolerance)
   (leaving room for the return leg being longer than the outbound).
   Bucket them by bearing from the start into S sectors (S = 4 * candidates).
   In each sector keep the label that minimises
        w_cost * cost_per_metre + w_gain * |2 * gain_so_far - elevation_gain.target| / target
   (the gain term only when a target is set). Order sectors by that value, take them greedily with a minimum
   angular separation so candidates differ. `seed` rotates the sector grid.

4. Return leg for each turnaround
   Recover the outbound edge path from the labels (RecoverShortcut not needed: Dijkstras skips shortcuts).
   Route turnaround -> start with BidirectionalAStar and AddUserAvoidEdges(outbound edges, minus the first and
   last `trim` metres). trim goes 300 m, 700 m, 1.5 km, then 0 if no route is found, because the start or the
   turnaround may sit at the end of a single road. Both directions of every excluded edge are avoided.

5. Length control, no new expansion
   total = outbound + return. If outside tolerance, choose another label in the same expansion whose distance
   is scaled by length / total, and route the return again (at most 2 times). This replaces the client-side
   rescale loop, which is the cheap part of today's cost; the expensive part (repairs) disappears because
   step 4 cannot retrace.

6. Exact defect check on the edge ids / node ids of the loop
   overlap     = length of edges used in both directions or twice / total          (must be <= max_overlap)
   crossings   = nodes visited twice other than start and end                       (figure-eight; allowed, counted)
   reject candidates over max_overlap or outside length tolerance.

7. Build the trip with TripLegBuilder (as route_action.cc does), fill the round_trip stats, optionally call Odin.
```

Why the return leg is not simply the reverse tree: with a symmetric costing the shortest path back is the
outbound path reversed, which is exactly the lasso we want to avoid. Excluding the outbound edges is the
smallest change that forbids it.

Cost model. One forward expansion bounded at half the loop length (an isochrone-sized search) plus one A* per
candidate, instead of about seven full routes per candidate. The expected work is measured, not assumed: see
"Evaluation".

Later improvements, deliberately out of the first PR:

- Must-pass points: legs start -> p1 -> ... -> pk -> start, each leg excluding the earlier ones; a turnaround is
  only needed when the length is not reached.
- A single reverse expansion with the union of outbound paths penalised instead of one A* per candidate.
- Time-dependent costing.

## 5. Where the code goes (follows `centroid`, the closest precedent)

| Area | Change |
|---|---|
| `proto/descriptors/options.proto` | `Options::round_trip = 14` in `Action`; `RoundTrip` message (length, tolerance, candidates, seed, elevation gain, max overlap) as a field of `Options` |
| `proto/descriptors/api.proto` + new `round_trip.proto` | result message: repeated `{ Trip trip; Directions directions; stats }`; `Api.round_trips` |
| `src/proto_conversions.cc` | action name <-> enum maps |
| `src/worker.cc` | parse the `round_trip` JSON object, validate; add the action to the per-format supported-actions table (json and pbf only) around line 70 |
| `src/loki/worker.cc`, new `src/loki/round_trip_action.cc` | one location, limits, `service_limits` parsing, available actions list for `/status` |
| `valhalla/thor/round_trip.h`, `src/thor/round_trip.cc`, `src/thor/CMakeLists.txt` | the generator (`Dijkstras` subclass) |
| `src/thor/worker.cc`, `valhalla/thor/worker.h`, new `src/thor/round_trip_action.cc` | `thor_worker_t::round_trip`, dispatch, `Clear()` of the generator state |
| `src/odin` | none; `Odin` already narrates a `TripLeg` |
| `src/tyr/actor.cc`, `valhalla/tyr/actor.h`, `src/tyr/serializers.cc`, new `src/tyr/round_trip_serializer.cc` | `actor_t::round_trip`, JSON and pbf serializer reusing the route trip serializer |
| `src/bindings/python`, `src/bindings/nodejs` | `round_trip` method and typings, as for `centroid` |
| `scripts/valhalla_build_config`, `test/win/valhalla.json`, `test/bindings/valhalla.json` | `service_limits.round_trip` |
| `docs/docs/api/round_trip/api-reference.md`, `mkdocs.yml` nav | API reference |
| `CHANGELOG.md` | entry under the unreleased section |

Interrupt support (`interrupt` callback), `Clear()` between requests and the worker-per-thread model follow what
`centroid` and `isochrone` do.

Constraints from the upstream `CLAUDE.md` that this design respects: no change to the tile format; no change to
`EdgeCost`, `TransitionCost`, `Allowed` or any other hot path; a new action only, so no behaviour change for
existing requests.

## 6. Tests

Gurka (`test/gurka/test_round_trip.cc`), ASCII maps, assertions on edge sequences:

| Test | What it proves |
|---|---|
| ring road | a loop is returned, closed, no edge twice, length within tolerance |
| lollipop (one access road to a ring) | shared access stretch is allowed, overlap equals twice that stretch, `max_overlap` raised/lowered flips the result |
| dead end spur next to the ring | the spur is never part of the loop |
| two parallel roads out | outbound and return use different roads |
| start on a single road to a grid | `trim` fallback finds a route |
| length scaling | same map, two lengths, loops differ and both fit tolerance |
| no loop possible (tree, one island) | error code, no crash |
| seed | same seed same loop; different seed may differ |
| unsupported: `date_time`, 2 locations, multimodal | rejected with the right error |
| costing options honoured | `exclude_*` and `avoid_polygons` change the loop |
| elevation target | needs elevation in the gurka tiles; if the framework cannot supply it, covered by the unit test below |

Unit tests (`test/round_trip.cc`) for the pieces that do not need a graph: sector bucketing, turnaround
scoring with and without gain target, overlap and crossing computation on a synthetic edge list.

Others: `test/actor.cc` (the actor table), `test/loki_service.cc` (available actions in `/status`), Python and
Node binding tests, format with `./scripts/format.sh` (clang-format 11), ASan run per `CONTRIBUTING.md`.

Red to green: each gurka test is written first against an empty action and watched failing on its assertion.

## 7. Evaluation (before opening the RFC)

Prototype in this repo's Valhalla fork, then run the existing harness against both implementations on the same
tiles and starts (3 start points x 2 seeds x 6 candidates, 40 and 100 km, bicycle gravel and road profiles):

| Metric | Client composition today | Target for the action |
|---|---|---|
| Wall time for 6 candidates | 1.4 s / 2.4 s | at least 5x lower |
| Calls from the client | about 70 route + trace calls | 1, plus 1 trace if attributes are wanted |
| Loops with no spur or small loop | 81% | at least equal |
| Mean overlap | 0.086 | at most 0.02 |
| Mean length error | 6.1% | at most 5% |
| Gain within tolerance of the target (600 m, no must-pass points) | 5 of 9 loops, after retries | at least equal, without retries |
| Peak memory of the expansion for 100 km | not measured | stay inside the existing isochrone envelope |

The out-and-back prototype already built in the demo (`generateOutBack`, exclusion through `exclude_locations`)
gave 4.7 calls per loop, overlap 0.017 and 36 to 58% clean loops without any repair, so the exclusion idea works
for overlap but needs the engine's exact defect check and turnaround choice to reach the clean-loop rate. That
gap is what step 3 and step 6 are for.

## 8. Risks and open questions

- Where small loops come from. In the prototype they are 130 to 390 m small loops near the start or the
  turnaround, not retraces. Exact node-revisit detection (step 6) rejects them; whether enough candidates
  survive must be measured.
- Quality objective. "Cost per metre" is a proxy for how much the profile likes a road. It is cheap and uses the
  costing as is; a richer score (surface share, bike infrastructure) would need per-edge data the labels do not
  carry. Keep it out of the first version.
- Elevation. `weighted_grade` is quantised and capped (about -10% to +15%); gain estimates are good for ranking
  directions, not for exact numbers. The final gain in the response comes from the built trip, not the estimate.
- Expansion size at 100+ km on local roads. Needs the benchmark above and a sensible `max_length` default.
- Shortcuts. `Dijkstras` skips shortcut edges, so a long loop expands over level 2 only. Fine for cycling and
  walking; to check for motorcycle or auto with long lengths.
- Maintainers' appetite. Open an RFC issue first (`CONTRIBUTING.md`: larger features need feedback before
  implementation) with sections 1, 3 and 7. Name, response shape and "no must-pass points in v1" are the
  questions to ask.

## 9. Plan

1. Review this draft; settle name, request, response, v1 scope.
2. Prototype in the cairn fork: action plumbing, generator, gurka tests (red first).
3. Benchmark with the demo harness, fill section 7.
4. RFC issue upstream with the numbers.
5. PRs: (a) plumbing + generator + gurka and unit tests + docs, (b) bindings, (c) must-pass points.
6. massif SDK: expose the action (the SDK only issues `calculateRoute` / `matchRoute` today), then switch the demo
   and the app to one call.

## 10. Implementation status and results

Code: `valhalla/thor/round_trip.h`, `src/thor/round_trip.cc` (the expansion), `src/thor/round_trip_action.cc`
(planning, routing, ranking), plus the plumbing listed in section 5. Tests: `test/gurka/test_round_trip.cc` (14),
the pbf, actor and loki service tests extended for the new action. Docs: `docs/docs/api/round_trip.md`. Python and
Node bindings are not done (separate PR).

Differences against the draft above:

- Must-pass points are in the first version, not a follow-up. Places are visited in the order around them, both
  ways round; when the loop is too short a turnaround is added on the way home.
- The way back avoids the way out except near the start: an edge is shareable if its middle is within 300 m of
  the start end of its stretch (nothing at the turnaround, which is picked at a junction when there is one),
  capped at 20% of the stretch so short stretches still exclude their edges. If there is no route: 1.5 km at the
  start and 300 m at the turnaround, then 1.5 km at both, then everything. Avoided edges are added with `DynamicCost::AddUserAvoidEdges`, shortcuts included.
- `overlap` counts every use of a road used more than once, so an out-and-back is 1 and a shared 300 m stem of a
  1.8 km loop is 1/3. It is measured on the part of each edge actually travelled, because a stop can be mid-edge.
- Ranking: loops that miss the length, the overlap or the gain, or that have a crossing within 2.5 km of a
  junction they left, come after all that do not.
- The expansion goes 15% beyond half the length, and the planner stops as soon as it has enough good loops.
- Bidirectional A* logs "Forward search exhausted" at ERROR for every failed attempt with the way out excluded.
  That is noise for this action; upstream would want it quieter or the attempt cheaper.

Measured on the Rhone-Alpes tiles (3 start points x 2 seeds x 6 candidates, bicycle, this machine, loop
requests through the demo server, each loop also traced and analysed by the client, which is the same for both):

| 40 km | Client composition (3 gain retries) | `round_trip` |
|---|---|---|
| gain target 600 m: loops inside +-30% | 17% | 75% |
| gain target 600 m: wall time | 7.9 s | 1.7 s |
| requests to Valhalla for 36 loops (excluding the trace calls both do) | 590 `/route` | 6 `/round_trip` |
| loops without a spur or small loop | 81% | 75% |
| mean overlap | 0.074 | 0.018 |
| loops within the length tolerance | 94% | 94% |

After checking the shape of every loop in the engine with the same detector as the client (U-turns, small loops of
100 to 2500 m) and routing a loop with a defect again without the road it is on, the rates are the client's:

| Rhone-Alpes, 3 starts x 2 seeds x 6 | Client | `round_trip` |
|---|---|---|
| 40 km, clean loops | 78% | 72% |
| 100 km, clean loops | 86% | 92% |
| 40 km, gain target 600 m, clean loops | 81% | 78% |
| 40 km, gain target 600 m, loops inside +-30% | 17% | 78% |
| 40 km: wall time | 3.6 s | 3.5 s |
| 100 km: wall time | 6.2 s | 6.9 s |
| 40 km, gain target 600 m: wall time | 7.9 s | 2.9 s |
| mean overlap | 0.05 to 0.07 | 0.01 to 0.02 |

Repair only when there are fewer clean loops than asked for ("lazy"), and repairing once instead of twice, both
tried: lazy with 2 repairs gives 67% / 92% / 78% clean in 3.3 s / 6.8 s / 3.2 s, lazy with 1 repair 67% / 81% / 78%
in 3.3 s / 6.3 s / 2.9 s, the same as repairing every defective loop at once (72% / 92% / 78%, 3.5 / 6.9 / 2.9 s).
The repairs are not where the time goes: a request is about 20 to 27 bidirectional A* routes of about 16 ms each
plus 56 to 119 ms for the expansion (failed searches take under 1 ms), and 6 requests for 36 loops are 2.7 s at 40 km
and 5.5 s at 100 km on the server alone. The code keeps the lazy repair with 2 repairs. Two more changes, to cut routes: the places are picked again once
there is a first loop, with the length of the way out that gives the length wanted (the way back is longer by about
the same factor everywhere around a start), and defective loops are repaired fewest defects first. Result: 64% /
86% / 92% clean, 92% / 100% / 97% within the length tolerance (it was 78 to 89%), and the same time (server alone
2.8 s / 6.0 s / 2.6 s for 36 loops at 40 km / 100 km / 40 km with a gain target). The time is the number of routes:
about 14 first loops plus the repairs, and a repair costs as much as a new loop and is about as likely to be clean.

So the engine has no speed advantage without a gain target once it checks and repairs its loops (the first version
was 2x faster and 15 to 30 points less clean); it keeps the gain targeting, the single request and the zero overlap.
Most of the defects were one place on the shortest path out of Grenoble (a 40 m hairpin on a ramp) that every loop
in that direction shared; the client's different waypoints avoid it by luck, the engine avoids it by routing without it.

With must-pass points (40 km): every loop passes them. One point: 1.3 s against 2.2 s, overlap 0.011 against
0.076, 50% clean loops against 25% for the client. The first version had 0% because the way on from a stop in
the middle of a road could go straight back along it (a 120 m U-turn at every point); a stop is now left the way
the loop arrived at it. Two points give 1 loop per request (both orders of visiting them are the same loop),
three points (about 70 km for a 40 km request) give 5, with detours that come from the roads in between. With 3
places or fewer every order of visiting them is tried.

I looked at where the client's detours of 100 to 300 m are: most are within 1.5 km of the turnaround, not on the
shared start. Preferring junctions as turnarounds and sharing nothing at the turnaround did not change the rate
(58% / 47% / 69% clean at 40 km / 100 km / 40 km with a 600 m target), so they are probably short ways round a
block that the costing needs (one-ways, restrictions) and that the client's detector flags; the client's own
loops have them too.

What is left before an upstream issue: speed without a gain target (the repair routes cost about as much as the
client's repairs), a gurka test for the detector and the repair for the way a stop is left (I only checked it on the real tiles), the ERROR logging of failed searches, a cap on the cost of a
failing search with the way out excluded, and the bindings.

Batch size (40 km, 3 starts x 2 seeds, server and client analysis together): 2 loops per request 0.27 s and 75%
clean, 3 loops 0.3 s and 89%, 4 loops 0.37 s and 75%, 6 loops 0.6 s and 64%. The demo asks for 4 and has a "More
loops" button that asks for another 4 with another seed and drops the loops that are already shown.

## 11. Changes since this draft (2026-12-07)

The sections above describe the first prototype. What was added or changed on the way:

- **Request**: `heading` (degrees; the far point is within 45 degrees of it), `approach` (location 0 is where the person
  starts, location 1 where the loop is; the way there and back counts in length and gain), `avoid_defects` (default true;
  false leaves U-turns and small loops alone, for a walker).
- **Warnings**: 403 length, 404 no elevation data, 405 overlap, 406 no loop within the gain tolerance, 407 the places to
  pass need at least N m of climb (the least climb of a loop that only goes through them).
- **Elevation gain**: sum of the change of `mean_elevation` from one edge to the next, changes under 5 m taken for noise
  (a rise or fall counts once it reaches 5 m, then all of it from the peak or valley), changes no road is steep enough for
  (35% between edge middles plus 6 m) left out. The same measure drives the expansion and the final loops.
- **Places to pass**: when the loop through them is long enough there is nothing to add, so other loops are made by routing
  it again with 15 to 35% of its length left out (never the first and last 500 m of a stretch). A search that already
  found a stretch is not repeated: loops that share a stop ask for the same stretch again and again (cache per request).
- **Start**: loki asks for reachability both ways at the first location of a round trip, so a start next to a dead end stub
  or a tiny island is not snapped onto it (without it `No round trip could be found` for a start in the Bauges).
- **Tests**: 34 gurka tests on the fork (32 on the upstream branch, two test fork-only options), among them the climb measure, repair, approach, heading, every costing and pedestrian trails.
  Not covered: the 406 and 407 warnings and the full action with elevation (gurka has no elevation data).
- **Measured (bicycle, 40 km, gain 600 m, 3 starts x 2 seeds x 6 candidates)**: server 36 loops in 3.3 s and 6 requests,
  client 15.4 s and 1 213 requests; within the gain tolerance 72% / 72%; overlap 0.022 / 0.117; without a U-turn or small
  loop by the demo's detector 42% / 50%.

Fork-only, not part of the proposal: `unpaved_preference` for bicycle and pedestrian costing and `non_network_penalty`
(options 200 and 201 of the costing options), kept in the cairn fork only.

## 12. Before posting the RFC

- [ ] Rewrite `round-trip-rfc-issue-draft.md` in your own words (the project wants human-written text; the draft is marked).
- [ ] Post the RFC as an issue and wait for an answer before opening PRs.
- [x] Branch `round-trip-upstream` (worktree `/Volumes/dev/massif/valhalla-upstream`, one commit on upstream master abbd278e7)
      is the action only, without the fork-only costing options: built, 32 round_trip tests plus route, pbf api, actor
      and loki service pass. Not pushed yet.
- [ ] clang-format 11 is not available here: the new files were formatted with clang-format 23, CI may want changes.
- [ ] Python and Node bindings: a separate PR.
- [ ] `thor_worker_t::round_trip` is one long function made of lambdas: expect a request to split it.
- [ ] 406 and 407 are only checked by hand on real tiles.
