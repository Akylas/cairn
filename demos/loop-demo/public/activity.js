// What the rules of the analysis mean for each activity. A steep climb for a bike is not one for a walker, a
// sharp turn costs a bike speed and a walker nothing, a loose surface slows a bike and is what a trail is, and
// a cycle lane is not a sidewalk. Everything the generator measures and the panels show asks for it here.

const BICYCLE = {
    name: 'bicycle',
    // grade (%): where a climb starts to count as steep, when it stops, and where it is very steep
    grade: { enter: 8, stay: 6, very: 12, cuts: [-8, -3, 3, 6, 8, 12] },
    sharpTurns: true,
    // U-turns and small loops are faults of a loop: the server repairs them and the score counts them
    defects: true,
    // what protects from motor traffic, and what the panels call it
    sidewalk: false,
    infraLabel: 'bike infra',
    unpavedLabel: 'gravel',
    roughLabel: 'rough',
    // which surfaces are rough, and from which SAC trail grade a way is technical
    rough: { loose: true, bumpy: true, path: true, technical: 2 }
};

const PEDESTRIAN = {
    name: 'pedestrian',
    // a walker climbs twice what a cyclist does before it is steep
    grade: { enter: 16, stay: 12, very: 24, cuts: [-16, -6, 6, 12, 16, 24] },
    sharpTurns: false,
    // out and back along a trail, round a summit, hairpins: normal on foot
    defects: false,
    sidewalk: true,
    infraLabel: 'sidewalk',
    unpavedLabel: 'unpaved',
    roughLabel: 'technical',
    // a path or dirt is what a trail is made of: only demanding trails (SAC T3 and more) are rough
    rough: { loose: false, bumpy: false, path: false, technical: 3 }
};

export const ACTIVITIES = { bicycle: BICYCLE, pedestrian: PEDESTRIAN };

/** The activity of a profile config (the costing it routes with). */
export const activityOf = (config) => (config?.costing === 'pedestrian' ? PEDESTRIAN : BICYCLE);

/** Grade bins, upper bounds exclusive, with their labels. */
export function gradeBinsOf(activity) {
    const { cuts } = activity.grade;
    const signed = (value) => `${value < 0 ? '−' : ''}${Math.abs(value)}`;
    return [
        { label: `< ${signed(cuts[0])}%`, below: cuts[0] },
        ...cuts.slice(1).map((cut, index) => ({ label: `${signed(cuts[index])} to ${signed(cut)}%`, below: cut })),
        { label: `≥ ${signed(cuts[cuts.length - 1])}%`, below: Infinity }
    ];
}
