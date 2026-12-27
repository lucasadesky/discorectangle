// Numbers you can tweak while the game runs. Saving this file applies the new
// values in place: the world is not rebuilt and nothing is lost.
const defaults = {
  speed: { crusher: 7, hauler: 12, wrecker: 5 } as Record<string, number>,
  turn: 1.9,            // radians per second
  sprint: 1.5,          // Shift multiplier
  reach: 9,             // how far the crusher jaw reaches from the machine centre, metres
  crushInterval: 0.34,  // seconds between bites
  floorHp: 3,           // (unused since buildings became structures; kept for old references)
  bikeSpeed: 22, bikeBurst: 1.3, bikeLaunch: 2.5, bikeGravity: 22, bikeMaxLift: 12,   // dirt bike: top speed, Shift multiplier, how sharply the ground must fall away to take off (m/s), gravity in the air
  planeSpeed: 36, planeStall: 13, planeClimb: 11, planeTurn: 1.15, planeCeiling: 140,   // plane: top speed and lift-off speed (m/s), climb rate, turn rate, highest it goes
  carryMax: 8,          // salvage loads the hauler holds
  pickupRadius: 3.6,
  pickupInterval: 0.12, // seconds between loads scooped
  healSeconds: 22,      // time for a cleared lot to turn green
  slopeDrag: 1.6,       // top speed lost per unit of uphill grade (a 10% climb costs 16%)
  slopeMinSpeed: 0.35,  // machines never crawl slower than this share of top speed on a climb
  deepWater: 0.6,       // metres of water a machine has to wade through
  wadeSpeed: 0.35,      // share of top speed left when wading (same as the terrain machines)
  camDist: 17,
  camHeight: 8,

  // ---- crusher jaw
  aimSpeed: 6,          // metres per second the boom rises or drops (C / X)
  biteRadius: 1.5,      // pieces within this distance of the jaw get bitten
  bitePieces: 3,        // at most this many pieces are damaged per bite
  columnHp: 2,          // bites to cut a column
  slabHp: 2,            // bites to break a floor slab cell
  // ---- structure
  supportThreshold: 0.55, // a floor fails when its standing columns and walls drop below this share (columns count double)
  slabLoad: 2.5,        // a slab cell breaks when debris weighing this many times its own mass lands on it
  topple: 0.3,          // sideways speed per metre of height when a block loses support
  // ---- falling bodies
  gravity: 22,
  breakSpeed: 10,       // impact speed above which a piece shatters into chunks
  breakChunks: 3,       // most chunks one piece breaks into
  maxBodies: 520,       // awake bodies; pieces beyond this crumble straight to salvage
  maxChunks: 140,       // pooled chunk instances per salvage kind
  settleDelay: 2.5,     // seconds resting debris lies before it settles into salvage
  pileBulk: 1.5,        // how much a heap swells compared with solid volume
  pileMax: 3.2,         // tallest heap, metres
  collapseClear: 2.6,   // extra metres machines are pushed back from a collapsing building
  pushSpeed: 10,
  shakeMax: 0.85,
  // ---- wrecking ball
  cableMin: 3, cableMax: 12, // cable length range, metres (the jib tip is about 13 m up)
  cableSpeed: 3,        // metres per second the cable pays out or winds in (X / C)
  ballRadius: 0.9,
  ballMass: 1,          // scales damage and camera shake
  ballDamage: 0.3,      // piece hit points removed per m/s of impact speed
  ballMinSpeed: 3.5,    // slower than this the ball does no damage
  ballSplash: 0.5,      // the blow also reaches this far beyond the ball's surface
  ballPieces: 10,       // most pieces one blow can damage
  ballFling: 0.7,       // share of the ball's velocity given to pieces it knocks out
  ballLoss: 0.04,       // share of its speed the ball loses per piece damaged
  ballBounce: 0.25,     // rebound off structure that survives the blow
  ballWindTime: 0.7,    // seconds of holding Space for a full draw
  ballDrawAngle: 0.9,   // radians the ball is hauled back at full draw
  ballKick: 12,         // forward speed added on release at full draw, m/s
  ballDamping: 0.12,    // air drag on the swing, per second
  ballClear: 3,         // metres the ball keeps from the crane's centre
  ballMaxSpeed: 26,
  // ---- salvage (kinds in order: concrete, steel, glass, timber)
  salvagePerFloor: 2,   // salvage loads one floor yields
  salvageMix: [         // share of each kind, by frame type: timber (1-3 floors), concrete (4-5), steel (6+)
    [0.30, 0.10, 0.15, 0.45],
    [0.50, 0.20, 0.22, 0.08],
    [0.28, 0.40, 0.30, 0.02],
  ],
  salvageValue: [4, 8, 6, 5],
  bayBonus: 1.5,        // multiplier for tipping in the matching bay
  mixedRate: 0.6,       // multiplier for tipping anywhere else in the yard
  dumpInterval: 0.22,
};
export type Tuning = typeof defaults;
const g = globalThis as any;
export const T: Tuning = (g.__secondSpringTuning ??= {});
Object.assign(T, defaults);
if (import.meta.hot) import.meta.hot.accept();
