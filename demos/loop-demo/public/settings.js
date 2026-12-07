// Profile and global settings: schema (drives the settings panel), defaults, persistence.
// Profile keys are per profile (road / gravel / mtb); global keys are shared.
//
// Every setting explains itself: `what` (always shown), `raise` / `lower` (what moves in the computed
// routes), `affects` (the result columns it moves). Numbers quoted in the texts were measured on
// 12 loops of 50 km from Grenoble with this demo.

export const GROUPS = {
    foot: 'Walking and running',
    surface: 'Surface and gravel',
    roads: 'Roads and traffic',
    climbing: 'Climbing',
    smooth: 'Smoothness',
    tolerance: 'Tolerance on distance / gain',
    shape: 'Loop shape (generator)',
    weights: 'Quality score: what counts',
    detect: 'Quality score: defect detection',
    app: 'Performance and map'
};

export const SCHEMA = [
    // ------------------------------------------------------------- walking and running
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'walkingSpeed',
        label: 'Speed (km/h)',
        min: 3,
        max: 20,
        step: 0.5,
        what: 'Valhalla walking_speed on the flat. It sets the travel times and, through them, how the router trades a longer way against a steeper one.',
        raise: 'Runner pace: hills slow you less, so loops follow the shortest way more.',
        lower: 'Hiker pace: a detour around a climb pays off sooner.',
        affects: ['gain']
    },
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'maxHikingDifficulty',
        label: 'Trail difficulty ceiling (SAC)',
        min: 0,
        max: 6,
        step: 1,
        what: 'Hardest SAC scale trail the router may use: 0 = none rated, 1 = T1 hiking, 2 = T2 mountain hiking, 3 = T3 demanding, up to 6 = T6 difficult alpine. Ways without a rating are always allowed.',
        raise: 'Steeper, more exposed mountain trails become available: more ways to close a loop, and more climbing.',
        lower: 'Only easy paths, roads and tracks.',
        affects: ['gravel', 'gain']
    },
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'autoApproach',
        label: 'Start the loop out of town',
        type: 'bool',
        what: 'When the start is in town (built-up land or buildings on the basemap), the loop starts at the nearest paths and tracks outside it, and the way there and back counts in the distance and the gain. Needs the server engine. A pin set with "+ Approach" wins.',
        raise: 'On: the loops are made in the hills, not through the streets, as long as the way out is short enough (see the next setting).',
        lower: 'Off: the loop starts where the red pin is, even in town.',
        affects: ['distance', 'gain', 'exposed']
    },
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'approachShare',
        label: 'Longest way out of town',
        min: 0.1,
        max: 0.8,
        step: 0.05,
        format: 'percent',
        what: 'The way out of town and back may be this share of the distance asked for. When it is more, the loop starts where the red pin is.',
        raise: 'Starts further out of town: more of the distance is a walk to the loop.',
        lower: 'Only a short walk to the edge of town, otherwise the loop starts at the pin.',
        affects: ['distance']
    },
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'trailPreference',
        label: 'Trail preference',
        min: 0,
        max: 1,
        step: 0.05,
        what: 'Valhalla only ever makes trails dearer: a way with a SAC rating costs more and is slower than a pavement, and nothing says dirt is nicer than tarmac. This is a fork option (unpaved_preference): unpaved ways, rated ways, paths, tracks and steps lose their extra cost and get cheaper, and every other way (a town) gets dearer, up to four times the cost at 1.',
        raise: 'More paths and tracks, fewer pavements and roads. Around Grenoble (12 km loops from the centre, 500 m gain target, footway factor 1): 0 gives 12% of the loop on paths and tracks, 1 gives 44%. From a start in town with a must-pass point 5 km away in the hills, Trail run loops had 26% of their length on roads with the town at twice the cost, 12% at four times.',
        lower: 'The cheapest way wins, which is usually tarmac.',
        affects: ['gravel', 'exposed']
    },
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'walkwayFactor',
        label: 'Footway factor',
        min: 0.1,
        max: 2,
        step: 0.1,
        what: 'Cost factor of everything mapped as a footway or a sidewalk. That is the pavement of a city as much as a trail: below 1 the loops stay on city pavements (measured around Grenoble: 66% of a trail loop on footways at 0.5), so keep it at 1 for trails and use "Trail preference" for those.',
        raise: 'Prefers roads over footways.',
        lower: 'Sticks to footways, which in a town means pavements.',
        affects: ['gravel', 'exposed']
    },
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'sidewalkFactor',
        label: 'Sidewalk factor',
        min: 0.1,
        max: 5,
        step: 0.1,
        what: 'Cost factor of sidewalks next to roads. Above 1 avoids pavements along roads.',
        raise: 'Leaves the roadside for paths: quieter, but longer detours.',
        lower: 'Sidewalks are as good as any path.',
        affects: ['exposed']
    },
    {
        scope: 'profile',
        costing: 'pedestrian',
        group: 'foot',
        key: 'stepPenalty',
        label: 'Step penalty (s)',
        min: 0,
        max: 120,
        step: 5,
        what: 'Cost in seconds of every steps way. Around the Bastille the straight way up is a staircase and the way most people take is a longer track with a gentle grade: at 15 s the router takes the stairs (322 m of steps), from 30 s it takes the track (about 130 m of steps).',
        raise: 'Avoids stairs, which is kind to runners.',
        lower: 'Steps are free: shortcuts through towns.',
        affects: []
    },

    // ------------------------------------------------------------- surface
    {
        scope: 'profile',
        costing: 'bicycle',
        group: 'surface',
        key: 'bicycleType',
        label: 'Bicycle type',
        type: 'select',
        options: ['Road', 'Hybrid', 'Cross', 'Mountain'],
        what: 'Valhalla bike model: cruising speed, and how much each surface slows you down. Road: tarmac. Hybrid: easy tracks. Cross: gravel bike. Mountain: allows singletrack, barely slowed by dirt.',
        affects: ['gravel']
    },
    {
        scope: 'profile',
        costing: 'bicycle',
        group: 'surface',
        key: 'unpavedPreference',
        label: 'Unpaved preference',
        min: 0,
        max: 1,
        step: 0.05,
        what: 'Valhalla only ever slows you down on dirt, so it never picks a track over tarmac. This makes compacted / dirt / gravel / path ways as fast as paved ones and cheaper to ride (fork option).',
        raise: 'More gravel. Around Grenoble: 0 gives 21% unpaved, 1 gives 50%. In the Chartreuse: 51% to 80%. Also less road traffic.',
        lower: 'Tarmac first: dirt is used only when it saves a lot.',
        affects: ['gravel', 'exposed']
    },
    {
        scope: 'profile',
        costing: 'bicycle',
        group: 'surface',
        key: 'excludeUnpaved',
        label: 'Never ride unpaved ways',
        type: 'bool',
        what: 'Valhalla exclude_unpaved: a road bike does not take a track or a path, whatever the gain target says. Without it the penalty of "Avoid bad surfaces" can lose against a gain target that only the hills near town can satisfy (the Bastille tracks).',
        raise: 'On: tarmac only. Fewer ways to close a loop, so fewer candidates, and a gain target the roads cannot reach is missed rather than reached on a track.',
        lower: 'Off: unpaved ways are only slowed and scored down.',
        affects: ['gravel']
    },
    {
        scope: 'profile',
        costing: 'bicycle',
        group: 'surface',
        key: 'avoidBadSurfaces',
        label: 'Avoid bad surfaces',
        min: 0,
        max: 10,
        step: 0.25,
        what: 'Extra cost on surfaces rougher than the bike type is meant for (gravel and path for Cross, only path for Mountain). Exactly 1 forbids unpaved ways altogether.',
        raise: 'Rough bits are avoided harder. It fights the unpaved preference. Road, 216 loops each: 0.25 to 0.98 all give about 11% unpaved and 70 to 79% clean loops. Exactly 1.0 gives 2% unpaved but only 35% clean loops: the hard exclusion cuts the network and forces out-and-back routes.',
        lower: '0 = surface never costs extra. Keep it at 0 for gravel and MTB, about 0.5 for road (use 1 only if you accept lots of spurs).',
        affects: ['gravel']
    },
    {
        scope: 'profile',
        group: 'surface',
        key: 'targetUnpaved',
        label: 'Target gravel / dirt share',
        min: 0,
        max: 1,
        step: 0.05,
        format: 'percent',
        what: 'The gravel share you hope for. It only scores the candidates, it does not steer the routing.',
        raise: 'Candidates with more gravel rank higher.',
        lower: 'Candidates with less gravel rank higher. To actually get more gravel, raise "Unpaved preference".',
        affects: ['gravel']
    },

    // ------------------------------------------------------------- roads
    {
        scope: 'profile',
        costing: 'bicycle',
        group: 'roads',
        key: 'useRoads',
        label: 'Use roads',
        min: 0,
        max: 1,
        step: 0.05,
        what: '1 = roads are fine. 0 = prefer cycleways and tracks, avoid busy roads strongly. (The fork accepts negative values, but they make some cost factors negative and crashed the service.)',
        raise: 'More roads, more ways to close a loop, so fewer spurs and small loops, but more traffic. Gravel, 4 seeds x 72 loops: 0.1 gave 72% clean loops and 0.17 exposed, 0.5 gave 90% / 0.22, 0.8 gave 88% / 0.29.',
        lower: 'Quiet roads, tracks and paths, but the router has to detour to avoid roads; that is where small spurs and lasso loops appear.',
        affects: ['exposed', 'bike infra']
    },
    {
        scope: 'profile',
        group: 'roads',
        key: 'useLivingStreets',
        label: 'Use living streets',
        min: 0,
        max: 1,
        step: 0.05,
        what: 'Willingness to ride shared residential streets (walking-pace zones).',
        raise: 'Cuts through villages and housing estates.',
        lower: 'Goes around them.',
        affects: ['exposed']
    },
    {
        scope: 'global',
        costing: 'bicycle',
        group: 'roads',
        key: 'nonNetworkPenalty',
        label: 'Non-network penalty',
        min: 0,
        max: 5,
        step: 0.1,
        what: 'Fork option: adds cost to every road that is not part of a signed bicycle network or route, so routing prefers cycle routes and cycle infrastructure. Applies to all profiles.',
        raise: 'More bike-network share and less road exposure. Road loops: 0 gives 37% on bike infra, 3 gives 56% (exposure 0.34 to 0.25). But the network is sparse, so routes are forced into out-and-back spurs: gravel loops without defects fell from 83% at 0 to 79% at 1 and 67% at 2 (72 loops each).',
        lower: '0 = networks are ignored (default). Best for gravel and MTB, where the signed networks are mostly tarmac.',
        affects: ['bike infra', 'exposed']
    },

    // ------------------------------------------------------------- climbing
    {
        scope: 'profile',
        group: 'climbing',
        key: 'useHills',
        label: 'Use hills',
        min: 0,
        max: 1,
        step: 0.05,
        what: 'Willingness to climb. 0 = stay flat, 1 = hills do not matter. Ignored while "Hills from gain target" is on and you set a gain target.',
        raise: 'Steeper, hillier routes: more gain.',
        lower: 'Flatter routes with detours around climbs.',
        affects: ['gain']
    },
    {
        scope: 'profile',
        costing: 'bicycle',
        group: 'climbing',
        key: 'hillsCap',
        label: 'Most "Use hills" the gain target may set',
        min: 0.2,
        max: 1,
        step: 0.05,
        what: 'With "Hills from gain target" a big target pushes "Use hills" to 1, which removes every penalty on steep ways: the router then takes the steepest direct path up (a gravel loop near Grenoble had a 56% edge). This caps it, so steep ways keep costing more than a gentle track.',
        raise: 'Reaches the gain target more often, on steeper ways.',
        lower: 'Gentler tracks and roads, and a gain target that is missed more often.',
        affects: ['gain', 'gravel']
    },
    {
        scope: 'profile',
        group: 'climbing',
        key: 'hillsFromTarget',
        label: 'Hills from gain target',
        type: 'bool',
        what: 'Sets "Use hills" from your gain target: target gain per km divided by 30 (30 m/km counts as fully hilly).',
        raise: 'On: asking for more gain makes the router climb more.',
        lower: 'Off: the gain target only scores candidates, the routing uses "Use hills" as is.',
        affects: ['gain']
    },

    // ------------------------------------------------------------- smoothness
    {
        scope: 'profile',
        group: 'smooth',
        key: 'maneuverPenalty',
        label: 'Turn penalty (s)',
        min: 0,
        max: 120,
        step: 5,
        what: 'Cost in seconds of every turn.',
        raise: 'Straighter, simpler routes with fewer zigzags. Tested 5 to 120: little effect on spurs or U-turns, 20 to 60 were equally good. Above 100 loops land further from the target distance.',
        lower: 'Free to wind through side streets.',
        affects: ['sharp turns']
    },

    // ------------------------------------------------------------- tolerance
    {
        scope: 'profile',
        group: 'tolerance',
        key: 'distanceTolerance',
        label: 'Distance tolerance',
        min: 0.02,
        max: 0.3,
        step: 0.01,
        format: 'percent',
        what: 'A loop within this fraction of your target distance counts as on target: no penalty, and the generator stops adjusting it.',
        raise: 'The generator never bends a clean loop just to hit the number. More variety, less padding with spurs.',
        lower: 'Tighter distance, but more re-routing and a higher chance of small loops added to make up the kilometres.',
        affects: ['distance']
    },
    {
        scope: 'profile',
        group: 'tolerance',
        key: 'gainTolerance',
        label: 'Gain tolerance',
        min: 0.05,
        max: 1,
        step: 0.05,
        format: 'percent',
        what: 'A loop whose gain is within this fraction of your gain target counts as on target (only when a gain target is set).',
        raise: 'Any hilliness near the target is fine.',
        lower: 'Candidates far from your gain drop in the ranking.',
        affects: ['gain']
    },

    // ------------------------------------------------------------- shape
    {
        scope: 'profile',
        group: 'shape',
        key: 'waypointsMin',
        label: 'Waypoints min',
        min: 1,
        max: 8,
        step: 1,
        what: 'Intermediate points the generator places around the loop (random count between min and max per candidate).',
        raise: 'More control of the loop shape. Contrary to what you would expect, more waypoints gave fewer small loops: with the repair step, a bad waypoint is dropped and the rest still hold the shape. Gravel: 3 to 5 gave 38 to 44% clean loops, 5 to 7 gave 74%, 6 to 8 about the same.',
        lower: 'Fewer forced stops, but a single bad waypoint ruins the loop and cannot be dropped.',
        affects: ['small loops', 'u-turns']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'waypointsMax',
        label: 'Waypoints max',
        min: 1,
        max: 8,
        step: 1,
        what: 'See "Waypoints min".',
        raise: 'More waypoints; see Waypoints min.',
        lower: 'Fewer waypoints; see Waypoints min.',
        affects: ['small loops', 'u-turns']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'repairs',
        label: 'Repairs per candidate',
        min: 0,
        max: 6,
        step: 1,
        what: 'When a candidate has a spur, small loop or U-turn, the generator removes the waypoint responsible (or pulls it in when only two are left) and routes again, up to this many times.',
        raise: 'Cleaner candidates, a bit slower. Gravel, 72 loops each: 0 gave 7% loops without defect, 4 gave 44%, 8 gave 54% (about 1.4 more route calls per candidate).',
        lower: '0 = raw output, defects included.',
        affects: ['small loops', 'u-turns']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'repairPatience',
        label: 'Repair patience',
        min: 1,
        max: 8,
        step: 1,
        what: 'A candidate stops being repaired after this many repairs in a row that did not lower its defect count (never more than "Repairs per candidate"). Repairs are most of the route calls. Gravel, 36 loops: 8 gave 81% loops without defect for 7.1 route calls per loop, 3 gave 67% for 5.3, 2 gave 58% for 4.7, 1 gave 39% for 3.7.',
        raise: 'Cleaner loops, more route calls (slower, worse on a phone).',
        lower: 'Faster, more loops with a small loop or spur.',
        affects: ['small loops', 'u-turns']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'gainRetries',
        label: 'Gain retries',
        min: 0,
        max: 6,
        step: 1,
        what: 'When a candidate misses the gain target by more than the gain tolerance, the generator builds it again in another direction (and with use_hills 0 if it climbs too much), up to this many times, and keeps the closest. The direction decides most of the gain: from Grenoble, 40 km loops ranged 400 to 2100 m depending on the bearing alone, while use_hills moved them by only 10 to 20%.',
        raise: 'More candidates land on the target; slower (up to this many extra route calls each).',
        lower: '0 = take the first direction, whatever its gain.',
        affects: ['gain']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'through',
        label: '"through" waypoints',
        type: 'bool',
        what: 'Waypoints are Valhalla "through" points: the route must pass them but may not U-turn on them.',
        raise: 'On (recommended): 72 loops, 0.24 U-turns per loop became 0.63 with it off, and loops without defect fell from 44% to 15%.',
        lower: 'Off: each waypoint is a stop and the route happily goes in and straight back.',
        affects: ['u-turns']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'snapRadius',
        label: 'Waypoint snap radius (m)',
        min: 0,
        max: 1000,
        step: 25,
        what: 'Valhalla may use any road within this distance of a waypoint instead of the nearest one.',
        raise: 'Waypoints avoid dead-end spurs and odd snapping; the loop drifts further from the ideal shape. Tested 50, 150, 400 and 800 m: no measurable difference.',
        lower: 'Sticks to the exact point, even when it is the end of a dead-end track.',
        affects: ['u-turns', 'small loops']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'aspectMin',
        label: 'Ellipse aspect min',
        min: 0.3,
        max: 1,
        step: 0.05,
        what: 'Shape of the ellipse the waypoints sit on. 1 = round. Each candidate picks a random value between min and max.',
        raise: 'Rounder loops. Round loops fit the valleys better: gravel with 0.8 to 1.25 gave 68% clean loops, 0.6 to 1.5 gave 60%, 0.4 to 2 gave 47%.',
        lower: 'More elongated loops, which in a valley often become out-and-back spurs.',
        affects: ['distance']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'aspectMax',
        label: 'Ellipse aspect max',
        min: 1,
        max: 3,
        step: 0.05,
        what: 'See "Ellipse aspect min".',
        raise: 'More elongated loops.',
        lower: 'Rounder loops.',
        affects: ['distance']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'maxIterations',
        label: 'Max rescale iterations',
        min: 1,
        max: 8,
        step: 1,
        what: 'How many times a loop is scaled up or down to land inside the distance tolerance.',
        raise: 'Closer to the target distance, slower.',
        lower: 'Faster, less exact.',
        affects: ['distance']
    },
    {
        scope: 'profile',
        group: 'shape',
        key: 'detour',
        label: 'Road detour factor',
        min: 1,
        max: 2,
        step: 0.05,
        what: 'First guess only: roads are this much longer than the ideal ellipse. The rescaling corrects it afterwards.',
        raise: 'Starts with smaller ellipses.',
        lower: 'Starts with bigger ellipses.',
        affects: ['distance']
    },

    // ------------------------------------------------------------- weights
    { scope: 'profile', group: 'weights', key: 'wDistance', label: 'Distance fit', min: 0, max: 5, step: 0.5, what: 'How much being on the target distance counts in the quality score (0 = ignored).', raise: 'Candidates far from your distance sink.', lower: 'Distance matters less than the other terms.', affects: ['distance'] },
    { scope: 'profile', group: 'weights', key: 'wSurface', label: 'Surface fit', min: 0, max: 5, step: 0.5, what: 'How much matching the target gravel share counts.', raise: 'Candidates far from the target share sink.', lower: 'Surface is ignored in the ranking.', affects: ['gravel'] },
    { scope: 'profile', group: 'weights', key: 'wExposure', label: 'Road exposure', min: 0, max: 5, step: 0.5, what: 'Penalty for riding on motor roads outside cycle infrastructure (class-weighted: primary counts fully, residential a little).', raise: 'Candidates on busy roads sink.', lower: 'Traffic is tolerated in the ranking.', affects: ['exposed'] },
    { scope: 'profile', group: 'weights', key: 'wOverlap', label: 'No re-travelled road', min: 0, max: 5, step: 0.5, what: 'Penalty for riding the same ground twice (out and back along one road).', raise: 'Out-and-back candidates sink.', lower: 'Re-using a road is tolerated.', affects: ['overlap'] },
    { scope: 'profile', group: 'weights', key: 'wUturn', label: 'No U-turns', min: 0, max: 5, step: 0.5, what: 'Penalty for dead-end spurs where the route goes in and straight back (red dots). Not looked for on foot (Run, Trail run, Hike): this weight is 0.', raise: 'Candidates with U-turns sink.', lower: 'U-turns are tolerated.', affects: ['u-turns'] },
    { scope: 'profile', group: 'weights', key: 'wDetour', label: 'No small loops', min: 0, max: 5, step: 0.5, what: 'Penalty for small loops and detours: the route leaves a junction and comes back to it (orange dots and lines). The switchbacks of a mountain trail fold back on themselves and read as small loops, and out and back along a trail or round a summit is normal on foot: for Run, Trail run and Hike they are not looked for, in the analysis or by the server, and this weight is 0.', raise: 'Candidates with detours sink.', lower: 'Detours are tolerated.', affects: ['small loops'] },
    { scope: 'profile', group: 'weights', key: 'wSmooth', label: 'Few sharp turns', min: 0, max: 5, step: 0.5, what: 'Penalty for tight turns (over 100 degrees within 40 m) that are not U-turns. A bike loses speed in them: for Run, Trail run and Hike the turns are not looked for at all, this weight is 0.', raise: 'Zigzagging candidates sink.', lower: 'Sharp turns are tolerated.', affects: ['sharp turns'] },
    { scope: 'profile', group: 'weights', key: 'wGain', label: 'Elevation gain fit', min: 0, max: 5, step: 0.5, what: 'How much matching the gain target counts (needs a gain target).', raise: 'Candidates far from your gain sink.', lower: 'Gain matters less.', affects: ['gain'] },
    { scope: 'profile', group: 'weights', key: 'wForest', label: 'Forest', min: 0, max: 5, step: 0.5, what: 'Reward for riding through forest (share of the route inside woods). 0 = do not care.', raise: 'Wooded candidates rank higher.', lower: 'Forest is ignored.', affects: ['forest'] },
    { scope: 'profile', group: 'weights', key: 'wWater', label: 'Near water', min: 0, max: 5, step: 0.5, what: 'Reward for riding near rivers, streams and lakes. 0 = do not care.', raise: 'Candidates along water rank higher.', lower: 'Water is ignored.', affects: ['water'] },

    // ------------------------------------------------------------- detection
    { scope: 'global', group: 'detect', key: 'retraceTolerance', label: 'U-turn match distance (m)', min: 3, max: 40, step: 1, what: 'A point is a U-turn when the road 60 m and 100 m before it is the same road as 60 m and 100 m after, within this distance.', raise: 'Also catches out-and-back along dual carriageways; more false alarms.', lower: 'Only exact retracing counts.', affects: ['u-turns'] },
    { scope: 'global', group: 'detect', key: 'detourMinLength', label: 'Small loop min length (m)', min: 40, max: 1000, step: 20, what: 'Shortest excursion that counts as a small loop or spur.', raise: 'Ignores tiny spurs.', lower: 'Flags even a 50 m side trip.', affects: ['small loops'] },
    { scope: 'global', group: 'detect', key: 'detourMaxLength', label: 'Small loop max length (m)', min: 500, max: 10000, step: 100, what: 'Longest excursion that counts as a small loop. Anything longer is treated as a real part of the ride.', raise: 'Lollipops of several km count as defects too.', lower: 'Only short side trips are flagged.', affects: ['small loops'] },
    { scope: 'global', group: 'detect', key: 'detourCloseness', label: 'Small loop closing distance (m)', min: 6, max: 60, step: 2, what: 'The route is back where it left when it passes within this distance of an earlier point (same junction or road). Mountain hairpins fold back at 20-60 m, so keep it low.', raise: 'Circling a block or a parallel street counts as a loop; hairpin roads start to count too.', lower: 'Only loops that close on the same junction.', affects: ['small loops'] },
    { scope: 'global', group: 'detect', key: 'overlapGap', label: 'Re-travel gap (m)', min: 50, max: 1000, step: 25, what: 'Passing within about 30 m of ground covered at least this far back counts as re-travelled.', raise: 'Only long out-and-back stretches count.', lower: 'Short returns count too.', affects: ['overlap'] },
    { scope: 'global', group: 'detect', key: 'overlapLimit', label: 'Overlap that scores 0', min: 0.02, max: 0.6, step: 0.01, format: 'percent', what: 'Share of the route re-travelled that gives the worst score for this term.', raise: 'More overlap is tolerated.', lower: 'Strict.', affects: ['overlap'] },
    { scope: 'global', group: 'detect', key: 'sharpTurnsPerKm', label: 'Sharp turns/km that scores 0', min: 0.5, max: 10, step: 0.5, what: 'Sharp turns per km that give the worst score for "Few sharp turns".', raise: 'More tolerated.', lower: 'Strict.', affects: ['sharp turns'] },
    { scope: 'global', group: 'detect', key: 'exposureLimit', label: 'Exposure that scores 0', min: 0.02, max: 0.5, step: 0.01, format: 'percent', what: 'Share of the route (class-weighted) on exposed roads that gives the worst score for road exposure. Around cities most loops exceed 15%.', raise: 'More traffic tolerated.', lower: 'Strict.', affects: ['exposed'] },
    { scope: 'global', costing: 'bicycle', group: 'detect', key: 'infraDiscount', label: 'Exposure kept on bike infra', min: 0, max: 1, step: 0.05, what: 'A road in a bicycle network or with a cycle lane counts only this fraction as exposed (0 = harmless, 1 = same as no infrastructure).', raise: 'Cycle lanes protect less.', lower: 'Cycle lanes and networks protect fully.', affects: ['exposed'] },
    { scope: 'global', group: 'detect', key: 'forestTarget', label: 'Forest share that scores 100', min: 0.1, max: 1, step: 0.05, format: 'percent', what: 'Forest share at which the forest term is satisfied.', raise: 'Needs more forest for a full score.', lower: 'Satisfied sooner.', affects: ['forest'] },
    { scope: 'global', group: 'detect', key: 'waterTarget', label: 'Near-water share that scores 100', min: 0.05, max: 1, step: 0.05, format: 'percent', what: 'Near-water share at which the water term is satisfied.', raise: 'Needs more water for a full score.', lower: 'Satisfied sooner.', affects: ['water'] },
    { scope: 'global', group: 'detect', key: 'waterDistance', label: 'Near water = within (m)', min: 20, max: 500, step: 10, what: 'How close to a river, stream or lake counts as near water.', raise: 'More of the route counts.', lower: 'Only the banks count.', affects: ['water'] },

    // ------------------------------------------------------------- app
    { scope: 'global', group: 'app', key: 'concurrency', label: 'Parallel requests', min: 1, max: 8, step: 1, what: 'Routing requests in flight at once.', raise: 'Faster generation until the 4 service threads are busy.', lower: 'Gentler.', affects: [] },
    { scope: 'global', group: 'app', key: 'basemap', label: 'Base map', type: 'select', options: ['liberty', 'osm'], what: 'OpenFreeMap liberty (vector) or the OSM raster tiles.', affects: [] },
    { scope: 'global', group: 'app', key: 'serverEngine', label: 'Generate on the server (round_trip)', type: 'bool', what: 'Ask the Valhalla server to build the loops with its round_trip action instead of composing them from /route calls here. One request instead of about 70, no repair loop; the loops cannot retrace themselves.', raise: 'On: one call, loops come back already without overlap.', lower: 'Off: the client-side generator, all the settings of the profile apply.', affects: ['speed'] },
    { scope: 'global', group: 'app', key: 'hillshade', label: 'Hillshade (local terrain)', type: 'bool', what: 'Relief shading from cairn terrain tiles.', affects: [] },
    { scope: 'global', group: 'app', key: 'contours', label: 'Contours (local, 10 m)', type: 'bool', what: 'Contour lines from cairn contour tiles.', affects: [] }
];

const GENERATOR = {
    detour: 1.5,
    distanceTolerance: 0.1,
    gainTolerance: 0.3,
    maxIterations: 5,
    waypointsMin: 5,
    waypointsMax: 7,
    aspectMin: 0.8,
    aspectMax: 1.25,
    through: true,
    snapRadius: 150,
    repairs: 8,
    gainRetries: 3,
    repairPatience: 8
};

const WEIGHTS = { wDistance: 3, wSurface: 2, wExposure: 3, wOverlap: 3, wUturn: 4, wDetour: 4, wSmooth: 1, wGain: 2, wForest: 0, wWater: 0 };

export const PROFILE_DEFAULTS = {
    road: {
        label: 'Road',
        costing: 'bicycle',
        bicycleType: 'Road',
        useRoads: 0.5,
        avoidBadSurfaces: 0.5,
        excludeUnpaved: true,
        useHills: 0.3,
        hillsFromTarget: true,
        hillsCap: 0.5,
        useLivingStreets: 0.6,
        maneuverPenalty: 60,
        unpavedPreference: 0,
        ...GENERATOR,
        targetUnpaved: 0,
        ...WEIGHTS,
        wSurface: 1
    },
    gravel: {
        label: 'Gravel',
        costing: 'bicycle',
        bicycleType: 'Cross',
        useRoads: 0.5,
        avoidBadSurfaces: 0,
        useHills: 0.4,
        hillsFromTarget: true,
        hillsCap: 0.6,
        useLivingStreets: 0.5,
        maneuverPenalty: 60,
        unpavedPreference: 0.8,
        ...GENERATOR,
        targetUnpaved: 0.6,
        ...WEIGHTS,
        wSurface: 3
    },
    mtb: {
        label: 'MTB',
        costing: 'bicycle',
        bicycleType: 'Mountain',
        useRoads: 0.5,
        avoidBadSurfaces: 0,
        useHills: 0.6,
        hillsFromTarget: true,
        hillsCap: 0.8,
        useLivingStreets: 0.3,
        maneuverPenalty: 60,
        unpavedPreference: 0.8,
        ...GENERATOR,
        targetUnpaved: 0.85,
        ...WEIGHTS,
        wSurface: 3,
        wExposure: 2
    },
    run: {
        label: 'Run',
        costing: 'pedestrian',
        walkingSpeed: 10,
        maxHikingDifficulty: 1,
        walkwayFactor: 1,
        sidewalkFactor: 1,
        trailPreference: 0.2,
        stepPenalty: 60,
        useHills: 0.4,
        hillsFromTarget: true,
        useLivingStreets: 0.4,
        maneuverPenalty: 20,
        ...GENERATOR,
        targetUnpaved: 0.3,
        ...WEIGHTS,
        wSurface: 1,
        wDetour: 0,
        wUturn: 0,
        wSmooth: 0,
        autoApproach: false,
        approachShare: 0.4
    },
    trail: {
        label: 'Trail run',
        costing: 'pedestrian',
        walkingSpeed: 7,
        maxHikingDifficulty: 2,
        walkwayFactor: 1,
        sidewalkFactor: 2,
        trailPreference: 0.9,
        stepPenalty: 45,
        useHills: 0.7,
        hillsFromTarget: true,
        useLivingStreets: 0.2,
        maneuverPenalty: 20,
        ...GENERATOR,
        targetUnpaved: 0.8,
        ...WEIGHTS,
        wSurface: 3,
        wDetour: 0,
        wUturn: 0,
        wSmooth: 0,
        autoApproach: true,
        approachShare: 0.4
    },
    hike: {
        label: 'Hike',
        costing: 'pedestrian',
        walkingSpeed: 4.5,
        maxHikingDifficulty: 3,
        walkwayFactor: 1,
        sidewalkFactor: 2,
        trailPreference: 1,
        stepPenalty: 30,
        useHills: 0.6,
        hillsFromTarget: true,
        useLivingStreets: 0.2,
        maneuverPenalty: 20,
        ...GENERATOR,
        targetUnpaved: 0.7,
        ...WEIGHTS,
        wSurface: 2,
        wDetour: 0,
        wUturn: 0,
        wSmooth: 0,
        autoApproach: true,
        approachShare: 0.4
    }
};

/** Loops this long make sense for the profile: the slider range of the distance. */
export const distanceRange = (costing) => (costing === 'pedestrian' ? { min: 3, max: 42, step: 1 } : { min: 10, max: 120, step: 5 });

export const GLOBAL_DEFAULTS = {
    nonNetworkPenalty: 0,
    infraDiscount: 0.3,
    exposureLimit: 0.15,
    overlapGap: 250,
    overlapLimit: 0.25,
    retraceTolerance: 12,
    detourMinLength: 100,
    detourMaxLength: 2500,
    detourCloseness: 12,
    sharpTurnsPerKm: 3,
    forestTarget: 0.5,
    waterTarget: 0.3,
    waterDistance: 120,
    concurrency: 3,
    basemap: 'liberty',
    serverEngine: true,
    hillshade: true,
    contours: true
};

export const TRIP_DEFAULTS = { distance: 50, gain: 600, count: 9, seed: 1, heading: null };

const STORAGE_KEY = 'loopdemo.settings.v4';
// 2 to 7: the Run, Trail run and Hike defaults changed after people had saved them: the saved copy of those
// profiles is dropped once, so the new defaults are what loads
const SETTINGS_VERSION = 8;

const clone = (value) => JSON.parse(JSON.stringify(value));

export function loadSettings() {
    let stored = {};
    try {
        stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    } catch {
        // corrupt storage: start from the defaults
    }
    const profiles = {};
    const outdated = (stored.version ?? 1) < SETTINGS_VERSION;
    for (const [name, defaults] of Object.entries(PROFILE_DEFAULTS)) {
        const saved = outdated && defaults.costing === 'pedestrian' ? undefined : stored.profiles?.[name];
        profiles[name] = { ...defaults, ...saved };
    }
    return {
        active: profiles[stored.active] ? stored.active : 'gravel',
        profiles,
        global: { ...GLOBAL_DEFAULTS, ...stored.global },
        trip: { ...TRIP_DEFAULTS, ...stored.trip }
    };
}

export function saveSettings(settings) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, version: SETTINGS_VERSION }));
}

export function resetProfile(settings, name) {
    settings.profiles[name] = clone(PROFILE_DEFAULTS[name]);
}

export function resetAll() {
    localStorage.removeItem(STORAGE_KEY);
    return loadSettings();
}

/** The flat config the generator reads: global keys + the active profile. */
export const configFor = (settings) => ({ ...settings.global, ...settings.profiles[settings.active] });
