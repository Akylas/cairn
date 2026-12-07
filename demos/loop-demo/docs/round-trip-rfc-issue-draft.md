Tryin' to shortcut, arrr ye?

**Title:** RFC: `round_trip` action (loops of a given length from a location)

Valhalla has no way to ask for a loop that starts and ends at a point. Clients fake it by routing through waypoints placed on a circle, measuring the result, dropping the waypoint that caused a spur, and routing again. That is a handful of `/route` calls per loop and hundreds for a few candidates, and the spurs, U-turns and the elevation gain are only known once the route is built.

I have a working `round_trip` action and would like to know if you'd take it, and what you'd change before I turn it into PRs.

**Request.** One location, a `costing`, and `round_trip: {length, length_tolerance, candidates, seed, max_overlap, elevation_gain: {target, tolerance}, heading, approach, avoid_defects}`. More locations are places the loop has to pass through. The answer is the `/route` answer: the best loop is `trip`, the others `alternates`, each with a `round_trip` object (`length_error`, `overlap`, `elevation_gain`, `elevation_loss`, `crossings`, `turnaround`). `directions_type` defaults to `none`. When no loop is good enough, `warnings` says what is missed (length, overlap, gain, and for the gain whether the places to pass force a climb).

**How it works.** One `Dijkstras` expansion from the start up to about half the length records distance, cost and elevation per edge. Places to turn around at are picked per bearing sector and scored on distance, cost per meter and the gain target. The way back is routed with bidirectional A* with the edges of the way out excluded through `DynamicCost::AddUserAvoidEdges`, except near the start; if there is no route, more is shared. The length is corrected from the same expansion. A loop with a U-turn or a small loop is routed again without the road it is on (`avoid_defects: false` leaves them, for a walker). Loops are ranked so that the ones missing the length come after all others, then the overlap and the gain. With places to pass, the loop goes through them in the order around them and a turnaround is added when it is too short; when it is long enough the other loops are the same one with part of the way left out. `approach` makes the first location where you start and the second where the loop is: the way there and back counts in the length and the gain. No tile format change and no change to any costing; `Dijkstras` is untouched.

**Numbers** (Rhone-Alpes extract, `bicycle`, 3 starts x 2 seeds x 6 candidates, 40 km, gain target 600 m, one machine, the demo's analysis of each loop included): 36 loops took 3.3 s with 6 requests, against 15.4 s and 1 213 `/route` and `/trace_attributes` requests for composing them client side. Within 30% of the gain target: 72% of the loops in both. Mean overlap 0.022 against 0.117. Loops without a U-turn or small loop by the demo's detector: 42% against 50% (the client optimizes that detector directly, the server uses its own, which is looser). So the gain is speed and overlap, not the share of clean loops.

**Questions**

- Is `round_trip` the right name (GraphHopper and ORS use it), or something else?
- Is reusing the route response, with `alternates` for the other loops, fine, or do you want a separate serializer?
- Failed searches with the way out excluded make bidirectional A* log "Forward search exhausted" at ERROR. Is it ok to lower that, or should the action avoid the failing search some other way?
- One PR or several? I would split: (1) one location, length, candidates, seed, overlap, warnings; (2) places to pass; (3) the elevation target; (4) heading, approach, `avoid_defects`.
- The elevation gain of a loop is the sum of the changes of `mean_elevation` from edge to edge, with changes under 5 m taken for noise and impossible ones (more than 35% between edge middles plus 6 m) left out. Is that an acceptable definition to document, or is there a measure Valhalla already prefers?

Code is on a branch of my fork with gurka tests (32), a docs page and a CHANGELOG line, on top of upstream master (abbd278e7); it builds and the round_trip, route, pbf api, actor and loki service tests pass there. Python and Node bindings are not done.
