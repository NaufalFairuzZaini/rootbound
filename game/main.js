// Rootbound — a voxel sandbox on one floating island.
//
// Everything here is plain ES module JavaScript over the vendored three.js build:
// a deterministic 64 x 64 island (fixed seed 1337), instanced block rendering,
// first-person movement with voxel collision, a day/night growing cycle, seeds
// that become trees and blooms, and a blight that creeps in from the coast at night.

const T = window.THREE;

if (!T) {
  throw new Error('Rootbound could not start: three.js did not load.');
}

// ---------------------------------------------------------------- constants

const SEED = 1337;
const GRID = 64;
const HALF = GRID / 2;
const REACH = 6.5;
const MOVE_SPEED = 5.6;
const JUMP_SPEED = 8.4;
const GRAVITY = 26;
const PLAYER_RADIUS = 0.3;
const PLAYER_HEIGHT = 1.8;
const EYE_HEIGHT = 1.62;
const SPAWN_PITCH = -0.26;
const SPAWN_YAW = Math.PI / 4;
const SPAWN_X = 8.5;
const SPAWN_Z = 8.5;
const LOSS_Y = -28;

const HEART_GOAL = 12;
const BLOOM_GOAL = 5;
const BLIGHT_CLEAR_GOAL = 20;
const HEART_BLIGHT_RADIUS = 2;
const STARTING_SEEDS = 6;
const SEEDS_PER_DAWN = 2;

// A full cycle is 72 seconds: bright day, short dusk, dangerous night, dawn.
const DAY_LENGTH = 40;
const DUSK_LENGTH = 7;
const NIGHT_LENGTH = 18;
const DAWN_LENGTH = 7;
const CYCLE_LENGTH = DAY_LENGTH + DUSK_LENGTH + NIGHT_LENGTH + DAWN_LENGTH;
const NIGHT_START = DAY_LENGTH + DUSK_LENGTH;
const NIGHT_END = NIGHT_START + NIGHT_LENGTH;

// Growth is measured in seconds of daylight, so it pauses every night.
const STAGE_NAMES = ['Seed', 'Sprout', 'Sapling', 'Tree', 'Bloom'];
const STAGE_TIMES = [0, 5, 14, 29, 46];

const BLIGHT_PULSE = 1.6;
const BLIGHT_FRONT_RATE = 0.26;
const BLIGHT_FRONT_MAX = 36;

// ---------------------------------------------------------------- randomness

/** Small, fast, deterministic PRNG. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hash a lattice point to [0, 1). */
function hash2(ix, iz, salt) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(SEED + salt, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1). */
function noise2(x, z, salt) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, salt);
  const b = hash2(ix + 1, iz, salt);
  const c = hash2(ix, iz + 1, salt);
  const d = hash2(ix + 1, iz + 1, salt);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** A few octaves of value noise, in [0, 1). */
function fbm(x, z, salt) {
  let sum = 0;
  let amplitude = 0.55;
  let frequency = 1;
  let total = 0;
  for (let i = 0; i < 4; i++) {
    sum += noise2(x * frequency, z * frequency, salt + i * 17) * amplitude;
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return sum / total;
}

// ---------------------------------------------------------------- textures

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function blockTexture(base, seed, options = {}) {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rng = mulberry32(seed);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let color = base;
      if (options.grassSide && y < 5) {
        color = options.top ?? base;
      }
      let factor = 0.86 + rng() * 0.24;
      if (rng() < (options.speckChance ?? 0.05)) factor *= 0.68;
      if (options.glint && rng() < 0.06) factor = 1.22;
      if (options.grassSide && y === 4) factor *= 0.72;
      ctx.fillStyle = `rgb(${clampByte(color[0] * factor)},${clampByte(color[1] * factor)},${clampByte(color[2] * factor)})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  const texture = new T.CanvasTexture(canvas);
  texture.magFilter = T.NearestFilter;
  texture.minFilter = T.NearestFilter;
  texture.wrapS = T.RepeatWrapping;
  texture.wrapT = T.RepeatWrapping;
  texture.colorSpace = T.SRGBColorSpace;
  return texture;
}

/** Bloom blocks read as glowing gold-and-pink petals, not green leaves. */
function bloomTexture() {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rng = mulberry32(281);
  const petals = [
    [238, 170, 84],
    [244, 132, 128],
    [250, 204, 118],
    [226, 110, 158],
    [250, 232, 170],
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const petal = petals[Math.floor(rng() * petals.length)];
      const factor = 0.9 + rng() * 0.2;
      ctx.fillStyle = `rgb(${clampByte(petal[0] * factor)},${clampByte(petal[1] * factor)},${clampByte(petal[2] * factor)})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  const texture = new T.CanvasTexture(canvas);
  texture.magFilter = T.NearestFilter;
  texture.minFilter = T.NearestFilter;
  texture.wrapS = T.RepeatWrapping;
  texture.wrapT = T.RepeatWrapping;
  texture.colorSpace = T.SRGBColorSpace;
  return texture;
}

/** Blight blocks carry bright magenta veins so they never read as flat patches. */
function blightTexture() {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rng = mulberry32(291);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const vein = (x + Math.round(Math.sin(y * 0.8) * 2) + (y % 7 === 0 ? 2 : 0)) % 6 === 0;
      const base = vein ? [150, 62, 172] : rng() < 0.16 ? [37, 18, 48] : [58, 28, 72];
      const factor = vein ? 1 : 0.82 + rng() * 0.3;
      ctx.fillStyle = `rgb(${clampByte(base[0] * factor)},${clampByte(base[1] * factor)},${clampByte(base[2] * factor)})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  const texture = new T.CanvasTexture(canvas);
  texture.magFilter = T.NearestFilter;
  texture.minFilter = T.NearestFilter;
  texture.wrapS = T.RepeatWrapping;
  texture.wrapT = T.RepeatWrapping;
  texture.colorSpace = T.SRGBColorSpace;
  return texture;
}

const texGrassTop = blockTexture([92, 154, 79], 21, { glint: true, speckChance: 0.08 });
const texGrassSide = blockTexture([120, 82, 50], 22, { grassSide: true, top: [92, 154, 79], speckChance: 0.07 });
const texDirt = blockTexture([124, 85, 52], 23, { speckChance: 0.09 });
const texStone = blockTexture([112, 118, 122], 24, { speckChance: 0.12 });
const texWood = blockTexture([101, 70, 43], 25, { speckChance: 0.16 });
const texLeaf = blockTexture([59, 119, 62], 26, { glint: true, speckChance: 0.14 });
const texSeed = blockTexture([65, 132, 107], 27, { glint: true, speckChance: 0.08 });
const texBloom = bloomTexture();
const texBlight = blightTexture();

function lambert(map, extra = {}) {
  return new T.MeshLambertMaterial({ map, ...extra });
}

const grassMaterials = [
  lambert(texGrassSide),
  lambert(texGrassSide),
  lambert(texGrassTop),
  lambert(texDirt),
  lambert(texGrassSide),
  lambert(texGrassSide),
];

// Exactly eight block kinds live in the world. Only the first four are in the
// build hotbar; seeds are planted with E, and the rest are grown or blighted.
const BLOCKS = [
  { id: 'grass', name: 'Grass', swatch: '#6a9a58', materials: grassMaterials },
  { id: 'dirt', name: 'Dirt', swatch: '#7c5534', materials: lambert(texDirt) },
  { id: 'stone', name: 'Stone', swatch: '#70767a', materials: lambert(texStone) },
  { id: 'wood', name: 'Wood', swatch: '#7a5534', materials: lambert(texWood) },
  { id: 'leaf', name: 'Leaf', swatch: '#3f8345', materials: lambert(texLeaf) },
  { id: 'seed', name: 'Seed', swatch: '#4d9c7e', materials: lambert(texSeed, { emissive: new T.Color(0x081b12) }) },
  { id: 'bloom', name: 'Bloom', swatch: '#f0a06a', materials: lambert(texBloom, { emissive: new T.Color(0x7a3a12) }) },
  { id: 'blight', name: 'Blight', swatch: '#7a3d95', materials: lambert(texBlight, { emissive: new T.Color(0x3c0b52) }) },
];

const blockById = new Map(BLOCKS.map((block) => [block.id, block]));
const HOTBAR_BLOCKS = BLOCKS;
const NATURAL_BLOCKS = new Set(['grass', 'dirt', 'stone']);
const START_INVENTORY = { grass: 48, dirt: 64, stone: 64, wood: 48, leaf: 32, bloom: 24 };
const inventory = { ...START_INVENTORY };
let selectedIndex = 0;

// Landmarks are regenerated with the island so the decor meshes can follow.
const landmarks = { house: null, garden: null, pond: null, lanterns: [], blightRim: [] };

// ---------------------------------------------------------------- world

const world = new Map();
const blightCells = new Set();
let islandColumns = [];
let plants = new Map();

const heart = {
  base: null,
  seedKey: '',
  height: 0,
  complete: false,
  blocks: [],
  protected: new Set(),
};

function cellKey(x, y, z) {
  return `${x},${y},${z}`;
}

function parseKey(key) {
  const [x, y, z] = key.split(',').map(Number);
  return { x, y, z };
}

/** Height/underside/coast of the island at a column, or null past the coastline. */
function islandColumn(x, z) {
  const cx = x + 0.5;
  const cz = z + 0.5;
  const radius = Math.hypot(cx, cz);
  const angle = Math.atan2(cz, cx);
  const wobble = fbm(Math.cos(angle) * 2.3 + 18, Math.sin(angle) * 2.3 + 18, 7);
  const edge = 29.8 + wobble * 4.2;
  if (radius > edge) return null;

  const inland = 1 - Math.min(1, radius / edge);
  const hills = fbm(x * 0.075, z * 0.075, 1) * 3.8 + fbm(x * 0.17, z * 0.17, 2) * 1.2;
  const top = Math.round(7 + hills + inland * 2.4);
  const depth = Math.round(3 + inland * inland * 12 + (fbm(x * 0.09, z * 0.09, 3) - 0.5) * 3);
  return { top, depth, edge, radius };
}

function topSolidY(x, z) {
  for (let y = 34; y >= -20; y--) {
    if (world.has(cellKey(x, y, z))) return y;
  }
  return null;
}

function maxTopInRect(x0, x1, z0, z1) {
  let top = -20;
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const y = topSolidY(x, z);
      if (y !== null && y > top) top = y;
    }
  }
  return top;
}

/** Level a footprint to one block layer without leaving cliffs floating. */
function flattenRect(x0, x1, z0, z1, baseY, floorType) {
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const top = topSolidY(x, z);
      if (top === null) continue;
      for (let y = top + 1; y <= baseY; y++) world.set(cellKey(x, y, z), 'stone');
      for (let y = baseY + 1; y <= top; y++) world.delete(cellKey(x, y, z));
      if (floorType) world.set(cellKey(x, baseY, z), floorType);
    }
  }
}

/** A flush path: converts the existing surface rather than adding a step. */
function stampPath(ax, az, bx, bz) {
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) * 5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    for (const [ox, oz] of [[0, 0], [1, 0]]) {
      const x = Math.round(ax + (bx - ax) * t) + ox;
      const z = Math.round(az + (bz - az) * t) + oz;
      if (x === 0 && z === 0) continue;
      const y = topSolidY(x, z);
      if (y === null) continue;
      const type = world.get(cellKey(x, y, z));
      if (!NATURAL_BLOCKS.has(type)) continue;
      world.set(cellKey(x, y, z), i % 4 === 0 ? 'stone' : 'dirt');
    }
  }
}

function buildHouse() {
  const x0 = -8;
  const x1 = -4;
  const z0 = 4;
  const z1 = 7;
  const baseY = maxTopInRect(x0, x1, z0, z1);
  const doorZ = z0 + 1;
  flattenRect(x0, x1, z0, z1, baseY, 'wood');

  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const onEdge = x === x0 || x === x1 || z === z0 || z === z1;
      if (!onEdge) continue;
      const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
      for (let dy = 1; dy <= 3; dy++) {
        const y = baseY + dy;
        if (x === x1 && z === doorZ && dy <= 2) continue;
        if (dy === 2 && z === z0 && x === x0 + 2) {
          // South window: a real opening with a warm bloom glowing just inside.
          world.set(cellKey(x, y, z + 1), 'bloom');
          continue;
        }
        let type = corner ? 'stone' : 'wood';
        if (dy === 2 && x === x1 && (z === doorZ - 1 || z === doorZ + 1)) type = 'bloom';
        world.set(cellKey(x, y, z), type);
      }
    }
  }

  // Pitched, stepped stone roof with deep eaves.
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (let z = z0; z <= z1; z++) {
      world.set(cellKey(x, baseY + 4, z), 'stone');
    }
  }
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) world.set(cellKey(x, baseY + 5, z), 'stone');
  }
  for (let x = x0 + 1; x <= x1 - 1; x++) {
    for (let z = z0; z <= z1; z++) world.set(cellKey(x, baseY + 6, z), 'stone');
  }

  // Stone chimney on the west gable, rising past the roof line.
  for (let y = baseY; y <= baseY + 6; y++) world.set(cellKey(x0 - 1, y, z0), 'stone');

  // Threshold stone so the door reads as an entrance from the path.
  world.set(cellKey(x1 + 1, baseY, doorZ), 'stone');
  landmarks.house = { x0, x1, z0, z1, baseY, door: { x: x1, z: doorZ } };
  stampPath(x1 + 1, doorZ, -1, 0);
}

function buildCottage() {
  const x0 = 4;
  const x1 = 7;
  const z0 = 4;
  const z1 = 7;
  const baseY = maxTopInRect(x0, x1, z0, z1);
  const doorZ = z0 + 1;
  flattenRect(x0, x1, z0, z1, baseY, 'wood');

  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const onEdge = x === x0 || x === x1 || z === z0 || z === z1;
      if (!onEdge) continue;
      const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
      for (let dy = 1; dy <= 3; dy++) {
        const y = baseY + dy;
        if (x === x1 && z === doorZ && dy <= 2) continue;
        if (dy === 2 && z === z0 && x === x0 + 2) {
          world.set(cellKey(x, y, z + 1), 'bloom');
          continue;
        }
        let type = corner ? 'stone' : 'wood';
        if (dy === 2 && x === x1 && (z === doorZ - 1 || z === doorZ + 1)) type = 'bloom';
        world.set(cellKey(x, y, z), type);
      }
    }
  }

  // Gambrel roof (cottage style)
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (let z = z0; z <= z1; z++) {
      world.set(cellKey(x, baseY + 4, z), 'stone');
    }
  }
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) world.set(cellKey(x, baseY + 5, z), 'stone');
  }
  for (let x = x0 + 1; x <= x1 - 1; x++) {
    for (let z = z0; z <= z1; z++) world.set(cellKey(x, baseY + 6, z), 'stone');
  }

  // Small chimney
  for (let y = baseY; y <= baseY + 4; y++) world.set(cellKey(x0 - 1, y, z0), 'stone');

  // Threshold stone
  world.set(cellKey(x1 + 1, baseY, doorZ), 'stone');
  landmarks.cottage = { x0, x1, z0, z1, baseY, door: { x: x1, z: doorZ } };
  stampPath(x1 + 1, doorZ, -1, 0);
}

function buildWorkshop() {
  const x0 = -12;
  const x1 = -8;
  const z0 = -10;
  const z1 = -7;
  const baseY = maxTopInRect(x0, x1, z0, z1);
  const doorZ = z0 + 1;
  flattenRect(x0, x1, z0, z1, baseY, 'wood');

  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const onEdge = x === x0 || x === x1 || z === z0 || z === z1;
      if (!onEdge) continue;
      const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
      for (let dy = 1; dy <= 3; dy++) {
        const y = baseY + dy;
        if (x === x0 && z === doorZ && dy <= 2) continue;
        if (dy === 2 && z === z1 && x === x1 - 2) {
          world.set(cellKey(x, y, z - 1), 'bloom');
          continue;
        }
        let type = corner ? 'stone' : 'wood';
        if (dy === 2 && x === x1 && (z === doorZ - 1 || z === doorZ + 1)) type = 'bloom';
        world.set(cellKey(x, y, z), type);
      }
    }
  }

  // Lean-to roof (workshop style)
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (let z = z0; z <= z1; z++) {
      world.set(cellKey(x, baseY + 3, z), 'stone');
    }
  }
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) world.set(cellKey(x, baseY + 4, z), 'stone');
  }

  // Large overhead door
  world.set(cellKey(x0 - 1, baseY, doorZ), 'stone');
  landmarks.workshop = { x0, x1, z0, z1, baseY, door: { x: x0, z: doorZ } };
  stampPath(x0 - 1, doorZ, 1, 0);
}

function buildGarden() {
  const x0 = -12;
  const x1 = -6;
  const z0 = -3;
  const z1 = 3;
  const baseY = maxTopInRect(x0, x1, z0, z1);
  flattenRect(x0, x1, z0, z1, baseY, 'dirt');

  // The well is a stone ring with a dark water surface inside.
  const well = { x0: -9, x1: -7, z0: 0, z1: 2 };
  for (let x = well.x0; x <= well.x1; x++) {
    for (let z = well.z0; z <= well.z1; z++) {
      if (x === well.x0 || x === well.x1 || z === well.z0 || z === well.z1) {
        world.set(cellKey(x, baseY + 1, z), 'stone');
      }
    }
  }

  const flowers = [[-11, -2], [-11, 2], [-10, 0]];
  for (const [x, z] of flowers) world.set(cellKey(x, baseY + 1, z), 'bloom');

  const sprouts = [[-10, -2], [-7, -2]];
  for (const [x, z] of sprouts) {
    world.set(cellKey(x, baseY + 1, z), 'wood');
    world.set(cellKey(x, baseY + 2, z), 'leaf');
  }

  landmarks.garden = { x0, x1, z0, z1, baseY, well, gate: { x: -9, z: z1 } };
}

function buildPond() {
  const x0 = -17;
  const x1 = -13;
  const z0 = -8;
  const z1 = -4;
  const top = maxTopInRect(x0, x1, z0, z1);
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const y = topSolidY(x, z);
      if (y === null) continue;
      world.delete(cellKey(x, y, z));
      const rim = x === x0 || x === x1 || z === z0 || z === z1;
      if (rim) world.set(cellKey(x, y, z), 'stone');
    }
  }
  landmarks.pond = { x0, x1, z0, z1, waterY: top + 0.14 };
}

function buildStaticTree(x, z, trunkHeight, bloomChance) {
  const top = topSolidY(x, z);
  if (top === null) return;
  const base = top + 1;
  for (let dy = 0; dy < trunkHeight; dy++) world.set(cellKey(x, base + dy, z), 'wood');

  const crown = base + trunkHeight - 1;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      const distance = Math.abs(dx) + Math.abs(dz);
      if (distance > 2) continue;
      if (dx === 0 && dz === 0) continue;
      for (let dy = 0; dy <= 1; dy++) {
        if (distance === 2 && dy === 1) continue;
        const bloom = hash2(x + dx * 5, z + dz * 5 + dy, 303) < bloomChance;
        world.set(cellKey(x + dx, crown + dy, z + dz), bloom ? 'bloom' : 'leaf');
      }
    }
  }
  world.set(cellKey(x, crown + 2, z), 'leaf');
  world.set(cellKey(x + 1, crown + 2, z), 'leaf');
  world.set(cellKey(x - 1, crown + 2, z), 'leaf');
  world.set(cellKey(x, crown + 2, z + 1), 'leaf');
  world.set(cellKey(x, crown + 2, z - 1), 'leaf');
}

function buildRock(x, z, salt) {
  const top = topSolidY(x, z);
  if (top === null) return;
  const size = 2 + Math.floor(hash2(x, z, salt) * 3);
  for (let i = 0; i < size; i++) {
    const ox = Math.round((hash2(x + i, z, salt + 1) - 0.5) * 3);
    const oz = Math.round((hash2(x, z + i, salt + 2) - 0.5) * 3);
    const y = topSolidY(x + ox, z + oz);
    if (y === null) continue;
    world.set(cellKey(x + ox, y + 1, z + oz), 'stone');
  }
}

function buildGateTowers() {
  // Gate tower 1: left of spawn
  const x0 = -3;
  const x1 = -1;
  const z0 = -3;
  const z1 = -1;
  const baseY = maxTopInRect(x0, x1, z0, z1);
  flattenRect(x0, x1, z0, z1, baseY, 'stone');

  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const onEdge = x === x0 || x === x1 || z === z0 || z === z1;
      if (!onEdge) continue;
      for (let dy = 1; dy <= 4; dy++) {
        const y = baseY + dy;
        world.set(cellKey(x, y, z), 'stone');
      }
    }
  }
  // Tower top with grass
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (let z = z0 - 1; z <= z1 + 1; z++) {
      world.set(cellKey(x, baseY + 5, z), 'grass');
    }
  }
  // Gate arch opening through the tower
  world.delete(cellKey(-2, baseY + 2, -1));
  world.delete(cellKey(-1, baseY + 2, -1));

  // Gate tower 2: right of spawn
  const x0r = 26;
  const x1r = 28;
  const z0r = -3;
  const z1r = -1;
  const baseYr = maxTopInRect(x0r, x1r, z0r, z1r);
  flattenRect(x0r, x1r, z0r, z1r, baseYr, 'stone');

  for (let x = x0r; x <= x1r; x++) {
    for (let z = z0r; z <= z1r; z++) {
      const onEdge = x === x0r || x === x1r || z === z0r || z === z1r;
      if (!onEdge) continue;
      for (let dy = 1; dy <= 4; dy++) {
        const y = baseYr + dy;
        world.set(cellKey(x, y, z), 'stone');
      }
    }
  }
  // Tower top 2 with grass
  for (let x = x0r - 1; x <= x1r + 1; x++) {
    for (let z = z0r - 1; z <= z1r + 1; z++) {
      world.set(cellKey(x, baseYr + 5, z), 'grass');
    }
  }
  // Gate arch opening through tower 2
  world.delete(cellKey(27, baseYr + 2, -1));
  world.delete(cellKey(28, baseYr + 2, -1));
}

function buildBeaconTower() {
  // A distant stone beacon on the far side of the island, crowned with a blue beam.
  const candidates = [[20, 19], [18, -18], [-19, 18], [21, 0], [0, 21], [-20, -10]];
  let spot = null;
  for (const [x, z] of candidates) {
    const y = topSolidY(x, z);
    if (y !== null) {
      spot = { x, z, y };
      break;
    }
  }
  if (!spot) return;

  const baseY = maxTopInRect(spot.x, spot.x + 1, spot.z, spot.z + 1);
  flattenRect(spot.x, spot.x + 1, spot.z, spot.z + 1, baseY, 'stone');

  // Square stone shaft with a wider cap.
  for (let dy = 1; dy <= 10; dy++) {
    for (let x = spot.x; x <= spot.x + 1; x++) {
      for (let z = spot.z; z <= spot.z + 1; z++) {
        if (dy <= 9 && x !== spot.x && x !== spot.x + 1) continue;
        world.set(cellKey(x, baseY + dy, z), 'stone');
      }
    }
  }
  for (let x = spot.x - 1; x <= spot.x + 2; x++) {
    for (let z = spot.z - 1; z <= spot.z + 2; z++) {
      world.set(cellKey(x, baseY + 11, z), 'stone');
    }
  }
  // A blue-lit crown block where the beam springs from.
  world.set(cellKey(spot.x, baseY + 12, spot.z), 'bloom');
  world.set(cellKey(spot.x + 1, baseY + 12, spot.z + 1), 'bloom');

  landmarks.beacon = { x: spot.x, z: spot.z, y: baseY };
}

function buildBeaconBeam() {
  const beacon = landmarks.beacon;
  if (!beacon) return;

  // Glowing blue beam rising from the crown.
  const beamMat = new T.MeshBasicMaterial({
    color: 0x5fc8ff,
    transparent: true,
    opacity: 0.42,
    blending: T.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const beam = new T.Mesh(new T.BoxGeometry(0.9, 24, 0.9), beamMat);
  beam.position.set(beacon.x + 1, beacon.y + 22, beacon.z + 1);
  decorGroup.add(beam);

  const glow = new T.PointLight(0x5fc8ff, 1.8, 26, 2);
  glow.position.set(beacon.x + 1, beacon.y + 15, beacon.z + 1);
  decorGroup.add(glow);
}

function decorateIsland() {
  landmarks.house = null;
  landmarks.cottage = null;
  landmarks.workshop = null;
  landmarks.beacon = null;
  landmarks.garden = null;
  landmarks.pond = null;
  landmarks.lanterns = [];
  landmarks.blightRim = [];

  buildHouse();
  buildCottage();
  buildWorkshop();
  buildGarden();
  buildPond();
  buildBeaconTower();

  for (const [x, z] of [[-1, 7], [12, 2], [-12, 10], [4, 12], [-5, -5], [10, -4]]) buildRock(x, z, 61);
  for (const [x, z] of [[2, 3], [2, 8], [7, 5], [-11, 5], [5, -2], [-2, -3]]) {
    const y = topSolidY(x, z);
    if (y !== null && !world.has(cellKey(x, y + 1, z))) world.set(cellKey(x, y + 1, z), 'bloom');
  }

  // Dense flower meadows near spawn (purple/yellow/white)
  const meadowPositions = [[-3, -3], [-3, 0], [-3, 3], [0, -3], [0, 3], [3, -3], [3, 0], [3, 3]];
  for (const [x, z] of meadowPositions) {
    const y = topSolidY(x, z);
    if (y !== null) {
      world.set(cellKey(x, y + 1, z), 'bloom');
      world.set(cellKey(x, y + 2, z), 'bloom');
    }
  }

  buildStaticTree(-12, 6, 5, 0.22);
  buildStaticTree(-3, -11, 5, 0.75);
  buildStaticTree(6, -10, 4, 0.62);
  buildGateTowers();

  // Lantern post halfway along the path, one cell off the walking line.
  const lx = -3;
  const lz = 2;
  const ly = topSolidY(lx, lz);
  if (ly !== null) {
    world.set(cellKey(lx, ly + 1, lz), 'wood');
    world.set(cellKey(lx, ly + 2, lz), 'wood');
    world.set(cellKey(lx, ly + 3, lz), 'bloom');
    landmarks.lanterns.push({ x: lx + 0.5, y: ly + 3.5, z: lz + 0.5 });
  }

  // A sparse, ancient blight clinging to the rim; it frames the island at dusk.
  let rim = 0;
  for (const column of islandColumns) {
    if (rim >= 120) break;
    if (column.radius < 23 || column.radius > 29.2) continue;
    if (hash2(column.x, column.z, 707) < 0.86) continue;
    const y = topSolidY(column.x, column.z);
    if (y === null) continue;
    const type = world.get(cellKey(column.x, y, column.z));
    if (!NATURAL_BLOCKS.has(type)) continue;
    world.set(cellKey(column.x, y, column.z), 'blight');
    blightCells.add(cellKey(column.x, y, column.z));
    landmarks.blightRim.push({ x: column.x, y, z: column.z });
    rim++;
  }
}

function generateIsland() {
  world.clear();
  blightCells.clear();
  plants.clear();
  islandColumns = [];

  for (let x = -HALF; x < HALF; x++) {
    for (let z = -HALF; z < HALF; z++) {
      const column = islandColumn(x, z);
      if (!column) continue;
      islandColumns.push({ x, z, top: column.top, edge: column.edge, radius: column.radius });
      const bottom = Math.max(-20, column.top - 3 - column.depth);
      for (let y = bottom; y <= column.top; y++) {
        const type = y === column.top ? 'grass' : y >= column.top - 2 ? 'dirt' : 'stone';
        world.set(cellKey(x, y, z), type);
      }
    }
  }

  const center = islandColumn(0, 0) ?? { top: 8 };
  heart.base = { x: 0, y: center.top + 1, z: 0 };
  heart.seedKey = cellKey(heart.base.x, heart.base.y, heart.base.z);
  heart.height = 0;
  heart.complete = false;
  heart.blocks = [];
  heart.protected = new Set([heart.seedKey]);
  world.set(heart.seedKey, 'seed');
  decorateIsland();
}

function spawnPoint() {
  const column = islandColumn(SPAWN_X - 0.5, SPAWN_Z - 0.5) ?? { top: 8 };
  return new T.Vector3(SPAWN_X, column.top + 1.02, SPAWN_Z);
}

// ---------------------------------------------------------------- scene

const canvas = document.querySelector('#world');
const renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = T.SRGBColorSpace;
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new T.Scene();
scene.fog = new T.Fog(0x7b6159, 48, 165);

const camera = new T.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.05, 600);
camera.rotation.order = 'YXZ';
scene.add(camera);

const skyMaterial = new T.ShaderMaterial({
  side: T.BackSide,
  depthWrite: false,
  uniforms: {
    zenith: { value: new T.Color(0x2c6d9c) },
    horizon: { value: new T.Color(0xe9c7a2) },
  },
  vertexShader: 'varying vec3 vPos; void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader:
    'uniform vec3 zenith; uniform vec3 horizon; varying vec3 vPos;' +
    'void main() { float h = normalize(vPos).y; float t = pow(clamp(h * 0.9 + 0.28, 0.0, 1.0), 0.62); gl_FragColor = vec4(mix(horizon, zenith, t), 1.0); }',
});

const sky = new T.Mesh(new T.SphereGeometry(420, 32, 20), skyMaterial);
sky.frustumCulled = false;
sky.renderOrder = -2;
scene.add(sky);

let starMaterial;
function makeStars() {
  const rng = mulberry32(99);
  const positions = [];
  for (let i = 0; i < 700; i++) {
    const theta = rng() * Math.PI * 2;
    const phi = Math.acos(0.08 + rng() * 0.92);
    const radius = 320 + rng() * 60;
    positions.push(
      Math.cos(theta) * Math.sin(phi) * radius,
      Math.cos(phi) * radius,
      Math.sin(theta) * Math.sin(phi) * radius,
    );
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  starMaterial = new T.PointsMaterial({
    color: 0xdfe9ff,
    size: 1.5,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
    fog: false,
  });
  const points = new T.Points(geometry, starMaterial);
  points.renderOrder = -1;
  scene.add(points);
}
makeStars();

let moonMaterial;
function makeMoon() {
  const canvasEl = document.createElement('canvas');
  canvasEl.width = canvasEl.height = 128;
  const ctx = canvasEl.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 18, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(255, 238, 205, 1)');
  gradient.addColorStop(0.5, 'rgba(244, 219, 178, 0.92)');
  gradient.addColorStop(0.62, 'rgba(228, 186, 140, 0.3)');
  gradient.addColorStop(1, 'rgba(228, 186, 140, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new T.CanvasTexture(canvasEl);
  texture.colorSpace = T.SRGBColorSpace;
  moonMaterial = new T.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, fog: false });
  const sprite = new T.Sprite(moonMaterial);
  sprite.position.set(-140, 105, -290);
  sprite.scale.set(52, 52, 1);
  scene.add(sprite);
}
makeMoon();

const hemiLight = new T.HemisphereLight(0xa8c6e8, 0x403326, 0.85);
scene.add(hemiLight);

const sun = new T.DirectionalLight(0xffd9a6, 1.35);
sun.position.set(42, 68, 24);
scene.add(sun);

const fill = new T.DirectionalLight(0x6687b8, 0.35);
fill.position.set(-36, 20, -44);
scene.add(fill);

const heartGlow = new T.PointLight(0xffc95e, 2.8, 28, 2);
scene.add(heartGlow);

// ---------------------------------------------------------------- block meshes

const blockGeometry = new T.BoxGeometry(1, 1, 1);
const blockMeshes = new Map();
const transform = new T.Matrix4();

function rebuildType(type) {
  const old = blockMeshes.get(type);
  if (old) {
    scene.remove(old.mesh);
    old.mesh.dispose();
    blockMeshes.delete(type);
  }

  const cells = [];
  for (const [key, value] of world) {
    if (value === type) cells.push(parseKey(key));
  }
  if (cells.length === 0) return;

  const mesh = new T.InstancedMesh(blockGeometry, blockById.get(type).materials, cells.length);
  mesh.userData.type = type;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    transform.makeTranslation(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5);
    mesh.setMatrixAt(i, transform);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  scene.add(mesh);
  blockMeshes.set(type, { mesh, cells });
}

function rebuildAllTypes() {
  for (const block of BLOCKS) rebuildType(block.id);
}

function activeMeshes() {
  const meshes = [];
  for (const entry of blockMeshes.values()) {
    if (entry.mesh.count > 0) meshes.push(entry.mesh);
  }
  return meshes;
}

// NPC villagers
const villagerNames = ['Mira', 'Bram', 'Sari'];
const villagerColors = [0xff0000, 0x00ff00, 0x00aaff];
const villagers = [];
const nameTagEls = [];

const villagerSkinMat = new T.MeshLambertMaterial({ color: 0xd8a877 });

for (let i = 0; i < 3; i++) {
  const villager = new T.Group();
  const tunicMat = new T.MeshLambertMaterial({ color: villagerColors[i] });
  const body = new T.Mesh(new T.BoxGeometry(0.56, 0.7, 0.32), tunicMat);
  body.position.y = 1.0;
  const head = new T.Mesh(new T.BoxGeometry(0.44, 0.44, 0.44), villagerSkinMat);
  head.position.y = 1.62;
  const legL = new T.Mesh(new T.BoxGeometry(0.2, 0.64, 0.24), new T.MeshLambertMaterial({ color: 0x39466b }));
  legL.position.set(-0.14, 0.32, 0);
  const legR = legL.clone();
  legR.position.x = 0.14;
  villager.add(body, head, legL, legR);

  const basePositions = [[0, 8], [2, 12], [10, 10]];
  villager.userData.name = villagerNames[i];
  villager.userData.baseX = basePositions[i][0];
  villager.userData.baseZ = basePositions[i][1];
  villager.position.set(villager.userData.baseX, 0, villager.userData.baseZ);
  scene.add(villager);
  villagers.push(villager);

  // Name tag HTML element
  const nameTag = document.createElement('div');
  nameTag.className = 'name-tag';
  nameTag.textContent = villagerNames[i];
  nameTag.style.position = 'absolute';
  nameTag.style.pointerEvents = 'none';
  nameTag.style.userSelect = 'none';
  nameTag.style.display = 'none';
  document.body.appendChild(nameTag);
  nameTagEls.push(nameTag);
}

// Update villager positions and name tags each frame
function updateVillagers(dt) {
  if (!started || lost || won) {
    for (const tag of nameTagEls) tag.style.display = 'none';
    return;
  }

  for (let i = 0; i < villagers.length; i++) {
    const villager = villagers[i];
    const tag = nameTagEls[i];

    // Simple wander toward a random nearby target, then pick a new one.
    if (villager.userData.targetX === undefined) {
      villager.userData.targetX = villager.userData.baseX + (Math.random() - 0.5) * 11;
      villager.userData.targetZ = villager.userData.baseZ + (Math.random() - 0.5) * 11;
    }

    const dx = villager.userData.targetX - villager.position.x;
    const dz = villager.userData.targetZ - villager.position.z;
    if (Math.hypot(dx, dz) < 0.4) {
      villager.userData.targetX = villager.userData.baseX + (Math.random() - 0.5) * 11;
      villager.userData.targetZ = villager.userData.baseZ + (Math.random() - 0.5) * 11;
    } else {
      villager.position.x += dx * Math.min(1, dt * 0.9);
      villager.position.z += dz * Math.min(1, dt * 0.9);
    }

    // Keep the villager standing on the island surface.
    const groundY = topSolidY(Math.floor(villager.position.x), Math.floor(villager.position.z));
    if (groundY !== null) villager.position.y = groundY + 1;

    // Update name tag position using camera projection.
    const labelPos = new T.Vector3(villager.position.x, villager.position.y + 2.05, villager.position.z);
    labelPos.project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    const x = (labelPos.x * rect.width / 2) + rect.width / 2;
    const y = -(labelPos.y * rect.height / 2) + rect.height / 2;
    const onScreen = labelPos.z < 1 && x > -40 && x < rect.width + 40 && y > -40 && y < rect.height + 40;

    tag.style.left = x + 'px';
    tag.style.top = y + 'px';
    tag.style.display = onScreen ? 'block' : 'none';
  }
}

// ---------------------------------------------------------------- scenery

const decorGroup = new T.Group();
const blightFxGroup = new T.Group();
const heartFxGroup = new T.Group();
scene.add(decorGroup, blightFxGroup, heartFxGroup);

// Point lights that belong to house windows; on at night, off by day.
const houseLights = [];

const woodMat = new T.MeshLambertMaterial({ color: 0x7a5534 });
const stoneMat = new T.MeshLambertMaterial({ color: 0x777d7f });
const waterMat = new T.MeshLambertMaterial({
  color: 0x2f7d94,
  emissive: new T.Color(0x0c2a34),
  transparent: true,
  opacity: 0.86,
});
const cloudMat = new T.MeshLambertMaterial({ color: 0xf3f0e6, transparent: true, opacity: 0.92 });

function clearGroup(group) {
  for (let i = group.children.length - 1; i >= 0; i--) {
    const child = group.children[i];
    group.remove(child);
    if (child.geometry) child.geometry.dispose();
    if (child.material && child.material !== woodMat && child.material !== stoneMat && child.material !== waterMat && child.material !== cloudMat) {
      child.material.dispose();
    }
  }
}

function addRail(ax, az, bx, bz, y) {
  const dx = bx - ax;
  const dz = bz - az;
  const length = Math.hypot(dx, dz);
  const rail = new T.Mesh(new T.BoxGeometry(length, 0.08, 0.08), woodMat);
  rail.position.set((ax + bx) / 2, y, (az + bz) / 2);
  rail.rotation.y = -Math.atan2(dz, dx);
  decorGroup.add(rail);
}

function buildGardenFence() {
  const garden = landmarks.garden;
  if (!garden) return;
  const { x0, x1, z0, z1, baseY, gate } = garden;
  const top = baseY + 1;
  const posts = [];

  for (let x = x0; x <= x1; x += 2) {
    posts.push({ x, z: z0 }, { x, z: z1 });
  }
  for (let z = z0 + 2; z <= z1 - 2; z += 2) {
    posts.push({ x: x0, z }, { x: x1, z });
  }

  const postGeo = new T.BoxGeometry(0.14, 1.1, 0.14);
  for (const post of posts) {
    if (post.x === gate.x && post.z === gate.z) continue;
    const mesh = new T.Mesh(postGeo, woodMat);
    mesh.position.set(post.x + 0.5, top + 0.55, post.z + 0.5);
    decorGroup.add(mesh);
  }

  const northZ = z0 + 0.5;
  const southZ = z1 + 0.5;
  const westX = x0 + 0.5;
  const eastX = x1 + 0.5;
  for (const y of [top + 0.38, top + 0.8]) {
    addRail(westX, northZ, eastX, northZ, y);
    addRail(westX, northZ, westX, southZ, y);
    addRail(eastX, northZ, eastX, southZ, y);
    addRail(westX, southZ, gate.x + 0.15, southZ, y);
    addRail(gate.x + 0.85, southZ, eastX, southZ, y);
  }
}

function buildWaterAndMushrooms() {
  const pond = landmarks.pond;
  if (pond) {
    const width = pond.x1 - pond.x0 + 1;
    const depth = pond.z1 - pond.z0 + 1;
    const water = new T.Mesh(new T.PlaneGeometry(width - 0.25, depth - 0.25), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set((pond.x0 + pond.x1 + 1) / 2, pond.waterY, (pond.z0 + pond.z1 + 1) / 2);
    decorGroup.add(water);

    for (const [x, z] of [[pond.x0, pond.z0], [pond.x1, pond.z1], [pond.x0 + 2, pond.z1]]) {
      const reed = new T.Mesh(new T.BoxGeometry(0.05, 0.9, 0.05), woodMat);
      reed.position.set(x + 0.5, pond.waterY + 0.45, z + 0.5);
      reed.rotation.z = 0.08;
      decorGroup.add(reed);
    }
  }

  const garden = landmarks.garden;
  if (garden) {
    const water = new T.Mesh(new T.PlaneGeometry(0.92, 0.92), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(-7.5, garden.baseY + 1.2, 1.5);
    decorGroup.add(water);
  }

  const stemGeo = new T.CylinderGeometry(0.055, 0.08, 0.32, 6);
  const capGeo = new T.SphereGeometry(0.2, 7, 5, 0, Math.PI * 2, 0, Math.PI / 2);
  const stemMat = new T.MeshLambertMaterial({ color: 0xe6d9b8 });
  const capMat = new T.MeshLambertMaterial({ color: 0xb6483c, emissive: new T.Color(0x2a0805) });
  for (const [x, z] of [[-11, 7], [1, 7], [4, 0], [-3, -6], [11, 3], [-14, 1]]) {
    const y = topSolidY(x, z);
    if (y === null) continue;
    const group = new T.Group();
    const stem = new T.Mesh(stemGeo, stemMat);
    stem.position.y = 0.16;
    const cap = new T.Mesh(capGeo, capMat);
    cap.position.y = 0.31;
    cap.scale.y = 0.62;
    group.add(stem, cap);
    group.position.set(x + 0.5, y + 1, z + 0.5);
    decorGroup.add(group);
  }
}

function buildClouds() {
  const rng = mulberry32(515);
  const spots = [[-58, -72, 27], [28, -86, 33], [-92, 14, 25], [66, 26, 31], [-16, 84, 29], [84, -22, 37], [8, -130, 39]];
  for (const [cx, cz, cy] of spots) {
    const group = new T.Group();
    const puffs = 3 + Math.floor(rng() * 3);
    for (let i = 0; i < puffs; i++) {
      const puff = new T.Mesh(new T.BoxGeometry(4 + rng() * 5, 1.2 + rng() * 1.2, 3 + rng() * 4), cloudMat);
      puff.position.set((rng() - 0.5) * 10, (rng() - 0.5) * 1.8, (rng() - 0.5) * 7);
      group.add(puff);
    }
    group.position.set(cx, cy, cz);
    decorGroup.add(group);
  }
}

function buildHouseLights() {
  houseLights.length = 0;
  // Light for original house
  if (landmarks.house) {
    const light = new T.PointLight(0xffb45e, 1.25, 10, 2);
    light.position.set(landmarks.house.x1 + 0.5, landmarks.house.baseY + 3.2, landmarks.house.door.z + 1.5);
    decorGroup.add(light);
    houseLights.push(light);
  }
  // Light for cottage
  if (landmarks.cottage) {
    const light = new T.PointLight(0xffb45e, 1.25, 10, 2);
    light.position.set(landmarks.cottage.x1 + 0.5, landmarks.cottage.baseY + 3.2, landmarks.cottage.door.z + 1.5);
    decorGroup.add(light);
    houseLights.push(light);
  }
  // Light for workshop
  if (landmarks.workshop) {
    const light = new T.PointLight(0xffb45e, 1.25, 10, 2);
    light.position.set(landmarks.workshop.x1 + 0.5, landmarks.workshop.baseY + 3.2, landmarks.workshop.door.z + 1.5);
    decorGroup.add(light);
    houseLights.push(light);
  }
  for (const lantern of landmarks.lanterns) {
    const postLight = new T.PointLight(0xffb45e, 1.1, 9, 2);
    postLight.position.set(lantern.x, lantern.y, lantern.z);
    decorGroup.add(postLight);
  }
}

// ---------------------------------------------------------------- heart fx

const heartBeamMat = new T.MeshBasicMaterial({
  color: 0xffcf74,
  transparent: true,
  opacity: 0.14,
  blending: T.AdditiveBlending,
  depthWrite: false,
  side: T.DoubleSide,
  fog: false,
});
const heartBeam = new T.Mesh(new T.CylinderGeometry(0.85, 1.9, 36, 12, 1, true), heartBeamMat);
heartBeam.position.set(0.5, 31, 0.5);
heartFxGroup.add(heartBeam);

const heartBeamCore = new T.Mesh(
  new T.CylinderGeometry(0.16, 0.42, 36, 8, 1, true),
  new T.MeshBasicMaterial({
    color: 0xfff0bf,
    transparent: true,
    opacity: 0.4,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
    fog: false,
  }),
);
heartBeamCore.position.copy(heartBeam.position);
heartFxGroup.add(heartBeamCore);

const heartHalo = new T.Mesh(
  new T.RingGeometry(1.4, 3.6, 40),
  new T.MeshBasicMaterial({
    color: 0xffc95e,
    transparent: true,
    opacity: 0.18,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
  }),
);
heartHalo.rotation.x = -Math.PI / 2;
heartHalo.position.set(0.5, 14.02, 0.5);
heartFxGroup.add(heartHalo);

function makeGlowTexture() {
  const canvasEl = document.createElement('canvas');
  canvasEl.width = canvasEl.height = 64;
  const ctx = canvasEl.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255, 244, 214, 1)');
  gradient.addColorStop(0.35, 'rgba(255, 210, 120, 0.75)');
  gradient.addColorStop(1, 'rgba(255, 190, 80, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new T.CanvasTexture(canvasEl);
  texture.colorSpace = T.SRGBColorSpace;
  return texture;
}

const glowTexture = makeGlowTexture();
const heartParticleCount = 54;
const heartParticleBase = [];
const heartParticlePhase = [];
const heartParticlePositions = new Float32Array(heartParticleCount * 3);
for (let i = 0; i < heartParticleCount; i++) {
  const angle = hash2(i, 3, 811) * Math.PI * 2;
  const radius = 0.35 + hash2(i, 9, 812) * 2.6;
  heartParticleBase.push({
    x: 0.5 + Math.cos(angle) * radius,
    y: 14 + hash2(i, 17, 813) * 9,
    z: 0.5 + Math.sin(angle) * radius,
    speed: 0.35 + hash2(i, 21, 814) * 0.5,
  });
  heartParticlePhase.push(hash2(i, 31, 815) * Math.PI * 2);
}
const heartParticles = new T.Points(
  new T.BufferGeometry(),
  new T.PointsMaterial({
    map: glowTexture,
    color: 0xffd98a,
    size: 0.5,
    transparent: true,
    opacity: 0.9,
    blending: T.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  }),
);
heartParticles.geometry.setAttribute('position', new T.BufferAttribute(heartParticlePositions, 3));
heartFxGroup.add(heartParticles);

// ---------------------------------------------------------------- particles

const fireflyCount = 150;
const fireflyBase = [];
const fireflyPhase = [];
const fireflyPositions = new Float32Array(fireflyCount * 3);
const fireflyColors = new Float32Array(fireflyCount * 3);
const fireflyColor = new T.Color();
for (let i = 0; i < fireflyCount; i++) {
  const angle = hash2(i, 41, 821) * Math.PI * 2;
  const radius = 2 + hash2(i, 43, 822) * 24;
  const x = Math.cos(angle) * radius;
  const z = Math.sin(angle) * radius;
  const ground = topSolidY(Math.floor(x), Math.floor(z));
  const y = (ground === null ? 10 : ground + 1) + 0.5 + hash2(i, 47, 823) * 4.5;
  fireflyBase.push({ x, y, z, drift: 0.4 + hash2(i, 53, 824) * 1.2 });
  fireflyPhase.push(hash2(i, 59, 825) * Math.PI * 2);
  fireflyColor.setHSL(0.11 + hash2(i, 61, 826) * 0.08, 0.85, 0.65);
  fireflyColors[i * 3] = fireflyColor.r;
  fireflyColors[i * 3 + 1] = fireflyColor.g;
  fireflyColors[i * 3 + 2] = fireflyColor.b;
}
const fireflies = new T.Points(
  new T.BufferGeometry(),
  new T.PointsMaterial({
    map: glowTexture,
    vertexColors: true,
    size: 0.3,
    transparent: true,
    opacity: 0.8,
    blending: T.AdditiveBlending,
    depthWrite: false,
  }),
);
fireflies.geometry.setAttribute('position', new T.BufferAttribute(fireflyPositions, 3));
fireflies.geometry.setAttribute('color', new T.BufferAttribute(fireflyColors, 3));
scene.add(fireflies);

let blightTendrilMesh = null;
let blightSporePoints = null;
let blightSporeBase = [];
let blightSporePhases = [];
let blightGlow = null;

function rebuildBlightFx() {
  if (blightTendrilMesh) {
    blightFxGroup.remove(blightTendrilMesh);
    blightTendrilMesh.geometry.dispose();
    blightTendrilMesh.material.dispose();
    blightTendrilMesh = null;
  }
  if (blightSporePoints) {
    blightFxGroup.remove(blightSporePoints);
    blightSporePoints.geometry.dispose();
    blightSporePoints.material.dispose();
    blightSporePoints = null;
  }
  if (blightGlow) {
    blightFxGroup.remove(blightGlow);
    blightGlow = null;
  }

  const cells = [...blightCells]
    .sort((a, b) => {
      const ca = parseKey(a);
      const cb = parseKey(b);
      return Math.hypot(ca.x, ca.z) - Math.hypot(cb.x, cb.z);
    })
    .slice(0, 180);
  if (cells.length === 0) return;

  const material = new T.MeshLambertMaterial({ color: 0x7a3d95, emissive: new T.Color(0x4a1266) });
  const geometry = new T.BoxGeometry(0.1, 1, 0.1);
  const mesh = new T.InstancedMesh(geometry, material, cells.length * 2);
  const dummy = new T.Object3D();
  let nearest = null;
  let nearestDistance = Infinity;

  cells.forEach((key, index) => {
    const cell = parseKey(key);
    const distance = Math.hypot(cell.x, cell.z);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = cell;
    }
    for (let i = 0; i < 2; i++) {
      const height = 0.35 + hash2(cell.x + i, cell.z, 831) * 0.8;
      dummy.position.set(
        cell.x + 0.15 + hash2(cell.x, cell.z + i, 832) * 0.7,
        cell.y + 1 + height / 2,
        cell.z + 0.15 + hash2(cell.x + i, cell.z, 833) * 0.7,
      );
      dummy.rotation.set(
        (hash2(cell.x, cell.z, 834) - 0.5) * 0.8,
        hash2(cell.x, cell.z, 835) * Math.PI,
        (hash2(cell.x, cell.z + i, 836) - 0.5) * 0.8,
      );
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(index * 2 + i, dummy.matrix);
    }
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  blightFxGroup.add(mesh);
  blightTendrilMesh = mesh;

  const sporeCount = Math.min(90, cells.length);
  const positions = new Float32Array(sporeCount * 3);
  blightSporeBase = [];
  blightSporePhases = [];
  for (let i = 0; i < sporeCount; i++) {
    const cell = parseKey(cells[i]);
    const base = {
      x: cell.x + hash2(cell.x, cell.z, 841) * 1.4,
      y: cell.y + 1.2 + hash2(cell.x, cell.z, 842) * 1.6,
      z: cell.z + hash2(cell.x, cell.z, 843) * 1.4,
      rise: 0.2 + hash2(cell.x, cell.z, 844) * 0.5,
    };
    blightSporeBase.push(base);
    blightSporePhases.push(hash2(cell.x, cell.z, 845) * Math.PI * 2);
    positions[i * 3] = base.x;
    positions[i * 3 + 1] = base.y;
    positions[i * 3 + 2] = base.z;
  }
  const sporeGeo = new T.BufferGeometry();
  sporeGeo.setAttribute('position', new T.BufferAttribute(positions, 3));
  blightSporePoints = new T.Points(
    sporeGeo,
    new T.PointsMaterial({
      map: glowTexture,
      color: 0xd07ae8,
      size: 0.34,
      transparent: true,
      opacity: 0.8,
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  );
  blightFxGroup.add(blightSporePoints);

  if (nearest) {
    blightGlow = new T.PointLight(0xa844c8, 1.1, 22, 2);
    blightGlow.position.set(nearest.x + 0.5, nearest.y + 1.6, nearest.z + 0.5);
    blightFxGroup.add(blightGlow);
  }
}

function buildScenery() {
  clearGroup(decorGroup);
  buildGardenFence();
  buildWaterAndMushrooms();
  buildClouds();
  buildHouseLights();
  buildBeaconBeam();
  rebuildBlightFx();
}

function updateParticles(time) {
  for (let i = 0; i < heartParticleCount; i++) {
    const base = heartParticleBase[i];
    const phase = heartParticlePhase[i];
    const rise = (time * base.speed + phase) % 10;
    heartParticlePositions[i * 3] = base.x + Math.sin(time * 0.8 + phase) * 0.25;
    heartParticlePositions[i * 3 + 1] = 13.7 + rise;
    heartParticlePositions[i * 3 + 2] = base.z + Math.cos(time * 0.7 + phase) * 0.25;
  }
  if (heartParticles.geometry.attributes.position) heartParticles.geometry.attributes.position.needsUpdate = true;

  for (let i = 0; i < fireflyCount; i++) {
    const base = fireflyBase[i];
    const phase = fireflyPhase[i];
    fireflyPositions[i * 3] = base.x + Math.sin(time * 0.22 + phase) * base.drift;
    fireflyPositions[i * 3 + 1] = base.y + Math.sin(time * 0.6 + phase * 1.7) * 0.45;
    fireflyPositions[i * 3 + 2] = base.z + Math.cos(time * 0.19 + phase) * base.drift;
  }
  if (fireflies.geometry.attributes.position) fireflies.geometry.attributes.position.needsUpdate = true;

  if (blightSporePoints) {
    const attribute = blightSporePoints.geometry.attributes.position;
    for (let i = 0; i < blightSporeBase.length; i++) {
      const base = blightSporeBase[i];
      const phase = blightSporePhases[i];
      attribute.array[i * 3] = base.x + Math.sin(time * 0.7 + phase) * 0.22;
      attribute.array[i * 3 + 1] = base.y + ((time * base.rise + phase) % 1.8);
      attribute.array[i * 3 + 2] = base.z + Math.cos(time * 0.6 + phase) * 0.22;
    }
    attribute.needsUpdate = true;
  }

  const pulse = 0.75 + Math.sin(time * 2.4) * 0.25;
  heartBeamMat.opacity = 0.1 + pulse * 0.08;
  heartBeamCore.material.opacity = 0.26 + pulse * 0.18;
  heartHalo.material.opacity = 0.1 + pulse * 0.12;
  heartHalo.rotation.z = time * 0.12;
}

// ---------------------------------------------------------------- highlight

const highlight = new T.LineSegments(
  new T.EdgesGeometry(new T.BoxGeometry(1.004, 1.004, 1.004)),
  new T.LineBasicMaterial({ color: 0xffe3a0, transparent: true, opacity: 0.85 }),
);
highlight.visible = false;
scene.add(highlight);

// ---------------------------------------------------------------- player

const player = {
  position: spawnPoint(),
  velocity: new T.Vector3(),
  yaw: SPAWN_YAW,
  pitch: SPAWN_PITCH,
  grounded: false,
};

// Blocky player character, shown only in third-person view.
const tunicMat = new T.MeshLambertMaterial({ color: 0x3f8f4a });
const skinMat = new T.MeshLambertMaterial({ color: 0xd8a877 });
const trouserMat = new T.MeshLambertMaterial({ color: 0x39466b });
const playerAvatar = new T.Group();
{
  const body = new T.Mesh(new T.BoxGeometry(0.56, 0.72, 0.3), tunicMat);
  body.position.y = 1.02;
  const head = new T.Mesh(new T.BoxGeometry(0.46, 0.46, 0.46), skinMat);
  head.position.y = 1.66;
  const legL = new T.Mesh(new T.BoxGeometry(0.22, 0.66, 0.24), trouserMat);
  legL.position.set(-0.14, 0.33, 0);
  const legR = new T.Mesh(new T.BoxGeometry(0.22, 0.66, 0.24), trouserMat);
  legR.position.set(0.14, 0.33, 0);
  const armL = new T.Mesh(new T.BoxGeometry(0.16, 0.62, 0.24), tunicMat);
  armL.position.set(-0.36, 1.05, 0);
  const armR = new T.Mesh(new T.BoxGeometry(0.16, 0.62, 0.24), tunicMat);
  armR.position.set(0.36, 1.05, 0);
  playerAvatar.add(body, head, legL, legR, armL, armR);
  playerAvatar.visible = false;
  scene.add(playerAvatar);
}

let seedsHeld = STARTING_SEEDS;
let score = 0;
let hearts = 5;
let maxHearts = 5;
let bloomsGrown = 0;
let blightCleared = 0;
let seedsPlanted = 0;
let runTime = 0;
let nightNumber = 0;
let won = false;
let bloomGoalAnnounced = false;
let blightGoalAnnounced = false;

const keys = new Set();
const raycaster = new T.Raycaster();
raycaster.far = REACH;
const screenCenter = new T.Vector2(0, 0);

function collides(px, py, pz) {
  const eps = 0.001;
  const minX = Math.floor(px - PLAYER_RADIUS + eps);
  const maxX = Math.floor(px + PLAYER_RADIUS - eps);
  const minY = Math.floor(py + eps);
  const maxY = Math.floor(py + PLAYER_HEIGHT - eps);
  const minZ = Math.floor(pz - PLAYER_RADIUS + eps);
  const maxZ = Math.floor(pz + PLAYER_RADIUS - eps);

  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        if (world.has(cellKey(x, y, z))) return true;
      }
    }
  }
  return false;
}

function moveAxis(axis, delta) {
  if (delta === 0) return;
  const steps = Math.max(1, Math.ceil(Math.abs(delta) / 0.18));
  const step = delta / steps;

  for (let i = 0; i < steps; i++) {
    player.position[axis] += step;
    if (!collides(player.position.x, player.position.y, player.position.z)) continue;

    player.position[axis] -= step;
    if (axis === 'y') {
      if (step < 0) player.grounded = true;
      player.velocity.y = 0;
    } else {
      player.velocity[axis] = 0;
    }
    return;
  }
}

function updatePlayer(dt) {
  const forward = new T.Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  const right = new T.Vector3(Math.cos(player.yaw), 0, -Math.sin(player.yaw));
  const wish = new T.Vector3();

  if (keys.has('KeyW')) wish.add(forward);
  if (keys.has('KeyS')) wish.sub(forward);
  if (keys.has('KeyD')) wish.add(right);
  if (keys.has('KeyA')) wish.sub(right);
  if (wish.lengthSq() > 0) wish.normalize().multiplyScalar(MOVE_SPEED);

  const response = player.grounded ? 18 : 6;
  const blend = Math.min(1, response * dt);
  player.velocity.x += (wish.x - player.velocity.x) * blend;
  player.velocity.z += (wish.z - player.velocity.z) * blend;

  if (keys.has('Space') && player.grounded) {
    player.velocity.y = JUMP_SPEED;
    player.grounded = false;
  }

  player.velocity.y -= GRAVITY * dt;
  player.grounded = false;

  moveAxis('y', player.velocity.y * dt);
  moveAxis('x', player.velocity.x * dt);
  moveAxis('z', player.velocity.z * dt);

  if (player.position.y < LOSS_Y) {
    fail('You fell', 'You stepped off the floating island. The dark below does not give you back.');
    return;
  }

  // Lose a heart if touching blight
  if (hasTouchedBlight() && hearts > 0) {
    hearts--;
    score -= 10;
    showToast('Blight touched · -1 heart');
    document.body.classList.add('hurt');
    setTimeout(() => document.body.classList.remove('hurt'), 150);
    updateHeartsHUD();
    if (hearts <= 0) {
      fail('The Heart is lost', 'The blight reached you. The island goes dark.');
    }
  }

  // Camera: first-person (default) or third-person behind and above the player.
  if (cameraMode === 1) {
    const back = 5.2;
    const lift = 2.6;
    const offsetX = Math.sin(player.yaw) * back;
    const offsetZ = Math.cos(player.yaw) * back;
    camera.position.set(
      player.position.x + offsetX,
      player.position.y + lift,
      player.position.z + offsetZ
    );
    camera.lookAt(player.position.x, player.position.y + 1.2, player.position.z);
  } else {
    camera.position.set(player.position.x, player.position.y + EYE_HEIGHT, player.position.z);
    camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
  }

  // Player avatar is visible only in third-person.
  playerAvatar.visible = cameraMode === 1;
  if (cameraMode === 1) {
    playerAvatar.position.copy(player.position);
    playerAvatar.rotation.y = player.yaw;
  }
}

// ---------------------------------------------------------------- picking

function pickBlock() {
  if (activeMeshes().length === 0) return null;
  raycaster.setFromCamera(screenCenter, camera);
  const hits = raycaster.intersectObjects(activeMeshes(), false);
  if (hits.length === 0) return null;

  const hit = hits[0];
  const entry = blockMeshes.get(hit.object.userData.type);
  if (!entry || hit.instanceId === undefined) return null;
  return { hit, cell: entry.cells[hit.instanceId], type: hit.object.userData.type };
}

function blockOverlapsPlayer(x, y, z) {
  const p = player.position;
  return (
    p.x + PLAYER_RADIUS > x &&
    p.x - PLAYER_RADIUS < x + 1 &&
    p.y + PLAYER_HEIGHT > y &&
    p.y < y + 1 &&
    p.z + PLAYER_RADIUS > z &&
    p.z - PLAYER_RADIUS < z + 1
  );
}

function breakBlock() {
  const target = pickBlock();
  if (!target) return;

  const baseKey = cellKey(target.cell.x, target.cell.y, target.cell.z);
  if (heart.protected.has(baseKey)) {
    showToast('The Heart is rooted here');
    return;
  }

  world.delete(baseKey);

  if (plants.has(baseKey)) {
    plants.delete(baseKey);
  } else {
    for (const plant of plants.values()) {
      const index = plant.blocks.findIndex(
        (block) => block.x === target.cell.x && block.y === target.cell.y && block.z === target.cell.z,
      );
      if (index !== -1) plant.blocks.splice(index, 1);
    }
  }

  if (target.type === 'blight') {
    blightCells.delete(baseKey);
    seedsHeld += 1;
    score += 25;
    blightCleared += 1;
    showToast(`Blight cleared · ${blightCleared} total · +1 seed · +25`);
    rebuildBlightFx();
    if (!blightGoalAnnounced && blightCleared >= BLIGHT_CLEAR_GOAL) {
      blightGoalAnnounced = true;
      score += 150;
      showToast(`Blight breaker · ${BLIGHT_CLEAR_GOAL} cleared · +150`);
    }
  } else {
    if (inventory[target.type] !== undefined) inventory[target.type] += 1;
    showToast(`${blockById.get(target.type).name} mined · +1`);
  }

  playSound('break');
  rebuildType(target.type);
  highlight.visible = false;
  updateHUD();
}

function placeBlock() {
  const target = pickBlock();
  if (!target) return;

  const normal = target.hit.face.normal;
  const cell = {
    x: target.cell.x + Math.round(normal.x),
    y: target.cell.y + Math.round(normal.y),
    z: target.cell.z + Math.round(normal.z),
  };

  if (cell.x < -40 || cell.x > 39 || cell.y < -22 || cell.y > 44 || cell.z < -40 || cell.z > 39) return;
  if (world.has(cellKey(cell.x, cell.y, cell.z))) return;
  if (blockOverlapsPlayer(cell.x, cell.y, cell.z)) return;

  const type = HOTBAR_BLOCKS[selectedIndex].id;
  if (type === 'seed') {
    showToast('Seeds are planted with E on grass or dirt');
    return;
  }
  if (type === 'blight') {
    showToast('The blight cannot be tamed or placed');
    return;
  }
  if (!inventory[type] || inventory[type] <= 0) {
    showToast(`Out of ${blockById.get(type).name.toLowerCase()} · mine more`);
    return;
  }

  inventory[type] -= 1;
  world.set(cellKey(cell.x, cell.y, cell.z), type);
  rebuildType(type);
  playSound('place');
  showToast(`${blockById.get(type).name} placed · ${inventory[type]} left`);
}

// ---------------------------------------------------------------- plants

function plantSeed() {
  if (seedsHeld <= 0) {
    showToast('No seeds held · wait for dawn or clear blight');
    return;
  }

  const target = pickBlock();
  if (!target) {
    showToast('Aim at grass, dirt, or the Heart Seed');
    return;
  }

  const targetKey = cellKey(target.cell.x, target.cell.y, target.cell.z);
  if (heart.protected.has(targetKey)) {
    feedHeart();
    return;
  }

  if (target.type !== 'grass' && target.type !== 'dirt') {
    showToast('Seeds need grass or dirt');
    return;
  }

  const base = { x: target.cell.x, y: target.cell.y + 1, z: target.cell.z };
  if (world.has(cellKey(base.x, base.y, base.z))) {
    showToast('No room for a seed there');
    return;
  }
  if (blockOverlapsPlayer(base.x, base.y, base.z)) {
    showToast('Step back to plant');
    return;
  }

  seedsHeld--;
  seedsPlanted += 1;
  const key = cellKey(base.x, base.y, base.z);
  world.set(key, 'seed');
  plants.set(key, {
    base,
    blocks: [{ x: base.x, y: base.y, z: base.z, type: 'seed' }],
    growth: 0,
    stage: 0,
  });
  rebuildType('seed');
  playSound('place');
  showToast(`Seed planted · ${seedsHeld} held`);
  updateHUD();
}

// ---------------------------------------------------------------- heart tree

function addHeartBlock(x, y, z, type, dirty) {
  const key = cellKey(x, y, z);
  if (world.has(key)) return;
  world.set(key, type);
  heart.blocks.push({ x, y, z, type });
  heart.protected.add(key);
  dirty.add(type);
}

function rebuildHeartTree() {
  const dirty = new Set();
  for (const block of heart.blocks) {
    const key = cellKey(block.x, block.y, block.z);
    if (world.get(key) === block.type) world.delete(key);
    dirty.add(block.type);
  }
  heart.blocks = [];
  heart.protected = new Set([heart.seedKey]);

  const { x, y, z } = heart.base;
  for (let dy = 1; dy <= heart.height; dy++) {
    addHeartBlock(x, y + dy, z, 'wood', dirty);
  }

  if (heart.height >= 2) {
    const crownY = y + heart.height;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dz === 0) continue;
        const bloom = heart.complete || (heart.height >= 8 && hash2(x + dx, z + dz - heart.height, 77) > 0.55);
        addHeartBlock(x + dx, crownY, z + dz, bloom ? 'bloom' : 'leaf', dirty);
      }
    }
    const topType = heart.complete ? 'bloom' : 'leaf';
    addHeartBlock(x, crownY + 1, z, topType, dirty);
    addHeartBlock(x + 1, crownY + 1, z, 'leaf', dirty);
    addHeartBlock(x - 1, crownY + 1, z, 'leaf', dirty);
    addHeartBlock(x, crownY + 1, z + 1, 'leaf', dirty);
    addHeartBlock(x, crownY + 1, z - 1, 'leaf', dirty);
  }

  for (const type of dirty) rebuildType(type);
  heartGlow.position.set(x + 0.5, y + Math.max(1, heart.height) + 0.7, z + 0.5);
  updateHUD();
}

function feedHeart() {
  if (heart.complete) {
    showToast('The Heart Tree is already in bloom');
    return;
  }
  if (seedsHeld <= 0) {
    showToast('No seeds held · wait for dawn or clear blight');
    return;
  }

  seedsHeld--;
  heart.height++;
  score += 40;
  if (heart.height >= HEART_GOAL) {
    heart.height = HEART_GOAL;
    heart.complete = true;
    score += 500;
  }
  rebuildHeartTree();
  playSound('grow');
  showToast(
    heart.complete
      ? 'Heart Tree complete · the island holds'
      : `Heart Tree grows · ${heart.height} / ${HEART_GOAL} · ${seedsHeld} seeds left`,
  );
  if (heart.complete) triggerWin();
}

function nearestBlightDistance() {
  if (!heart.base) return Infinity;
  const cx = heart.base.x + 0.5;
  const cy = heart.base.y + 0.5;
  const cz = heart.base.z + 0.5;
  let nearest = Infinity;

  for (const key of blightCells) {
    const cell = parseKey(key);
    const dx = cell.x + 0.5 - cx;
    const dy = cell.y + 0.5 - cy;
    const dz = cell.z + 0.5 - cz;
    const distance = Math.hypot(dx, dy, dz);
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

function checkHeartBlight() {
  if (lost || !heart.base) return;
  if (nearestBlightDistance() <= HEART_BLIGHT_RADIUS) {
    fail('The Heart is lost', 'The blight reached the Heart Seed. The island goes dark.');
  }
}

function addPlantBlock(plant, x, y, z, type, dirty) {
  const key = cellKey(x, y, z);
  if (world.has(key)) return;
  world.set(key, type);
  plant.blocks.push({ x, y, z, type });
  dirty.add(type);
}

function clearPlantBlocks(plant, dirty) {
  for (const block of plant.blocks) {
    const key = cellKey(block.x, block.y, block.z);
    if (world.get(key) === block.type) world.delete(key);
    dirty.add(block.type);
  }
  plant.blocks = [];
}

function buildPlantStage(plant, stage, dirty) {
  clearPlantBlocks(plant, dirty);
  const { x, y, z } = plant.base;

  if (stage === 1) {
    // Sprout: a short woody stem with one leaf.
    addPlantBlock(plant, x, y, z, 'wood', dirty);
    addPlantBlock(plant, x, y + 1, z, 'leaf', dirty);
    return;
  }

  if (stage === 2) {
    // Sapling: two stem blocks and a small five-leaf crown.
    addPlantBlock(plant, x, y, z, 'wood', dirty);
    addPlantBlock(plant, x, y + 1, z, 'wood', dirty);
    addPlantBlock(plant, x, y + 2, z, 'leaf', dirty);
    addPlantBlock(plant, x + 1, y + 2, z, 'leaf', dirty);
    addPlantBlock(plant, x - 1, y + 2, z, 'leaf', dirty);
    addPlantBlock(plant, x, y + 2, z + 1, 'leaf', dirty);
    addPlantBlock(plant, x, y + 2, z - 1, 'leaf', dirty);
    return;
  }

  // Tree, then bloom: a four-block trunk under a wide canopy.
  for (let dy = 0; dy <= 3; dy++) {
    addPlantBlock(plant, x, y + dy, z, 'wood', dirty);
  }

  const addCanopy = (dx, dy, dz) => {
    const roll = hash2(x + dx * 2 + dy, z + dz * 3 - dy, 411);
    const type = stage >= 4 && (dy === 4 || roll > 0.7) ? 'bloom' : 'leaf';
    addPlantBlock(plant, x + dx, y + dy, z + dz, type, dirty);
  };

  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      const distance = Math.abs(dx) + Math.abs(dz);
      if (dx === 0 && dz === 0) continue;
      if (distance <= 2) addCanopy(dx, 2, dz);
      if (distance <= 3) addCanopy(dx, 3, dz);
    }
  }
  addCanopy(0, 4, 0);
  addCanopy(1, 4, 0);
  addCanopy(-1, 4, 0);
  addCanopy(0, 4, 1);
  addCanopy(0, 4, -1);
}

function updatePlants(dt, isDaytime) {
  if (!isDaytime) return;
  const dirty = new Set();

  for (const plant of plants.values()) {
    plant.growth += dt;
    let nextStage = plant.stage;
    while (nextStage < STAGE_NAMES.length - 1 && plant.growth >= STAGE_TIMES[nextStage + 1]) {
      nextStage++;
    }
    if (nextStage === plant.stage) continue;

    plant.stage = nextStage;
    buildPlantStage(plant, nextStage, dirty);
    const stageScore = [0, 10, 20, 30, 50][nextStage];
    score += stageScore;
    const messages = [
      '',
      `A sprout pushes through · +${stageScore}`,
      `The sapling reaches higher · +${stageScore}`,
      `A tree stands · +${stageScore}`,
      `Bloom! The crown catches the light · +${stageScore}`,
    ];
    if (nextStage === 4) {
      seedsHeld += 2;
      bloomsGrown += 1;
      if (hearts < maxHearts) {
        hearts++;
        showToast('Bloom grew · +1 heart');
      }
      if (!bloomGoalAnnounced && bloomsGrown >= BLOOM_GOAL) {
        bloomGoalAnnounced = true;
        score += 100;
        showToast(`${messages[nextStage]} · +2 seeds · bloom goal +100`);
      } else {
        showToast(`${messages[nextStage]} · +2 seeds`);
      }
    } else {
      showToast(messages[nextStage]);
    }
    playSound('grow');
  }

  for (const type of dirty) rebuildType(type);
}

// ---------------------------------------------------------------- day cycle

let cycleTime = 0;
let dayNumber = 1;
let blightFront = 0;
let blightClock = 0;
let blightPulse = 0;
let lastPeriod = 'day';

const dayZenith = new T.Color(0x2c6d9c);
const dayHorizon = new T.Color(0xe9c7a2);
const nightZenith = new T.Color(0x030812);
const nightHorizon = new T.Color(0x2a1b38);
const dayFog = new T.Color(0x9b8a76);
const nightFog = new T.Color(0x110d1c);
const daySun = new T.Color(0xffd9a6);
const nightSun = new T.Color(0x8395c9);

function periodAt(time) {
  if (time < DAY_LENGTH) return 'day';
  if (time < NIGHT_START) return 'dusk';
  if (time < NIGHT_END) return 'night';
  return 'dawn';
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function daylightFactor(time) {
  if (time < DAY_LENGTH) return 1;
  if (time < NIGHT_START) return 1 - smoothstep((time - DAY_LENGTH) / DUSK_LENGTH);
  if (time < NIGHT_END) return 0;
  return smoothstep((time - NIGHT_END) / DAWN_LENGTH);
}

function updateEnvironment() {
  const light = daylightFactor(cycleTime);

  skyMaterial.uniforms.zenith.value.copy(nightZenith).lerp(dayZenith, light);
  skyMaterial.uniforms.horizon.value.copy(nightHorizon).lerp(dayHorizon, light);
  scene.fog.color.copy(nightFog).lerp(dayFog, light);
  scene.fog.near = 30 + 18 * light;
  scene.fog.far = 105 + 60 * light;

  sun.intensity = 0.12 + 1.23 * light;
  sun.color.copy(nightSun).lerp(daySun, light);
  hemiLight.intensity = 0.22 + 0.63 * light;
  fill.intensity = 0.12 + 0.23 * light;
  renderer.toneMappingExposure = 0.95 + 0.1 * light;

  starMaterial.opacity = 0.28 + (1 - light) * 0.55;
  moonMaterial.opacity = 0.22 + (1 - light) * 0.68;

  // House lights glow only at night.
  const night = light < 0.55;
  for (const houseLamp of houseLights) {
    houseLamp.visible = night;
  }

  const arc = Math.PI * Math.min(1, cycleTime / DAY_LENGTH);
  sun.position.set(Math.cos(arc) * 58, 18 + Math.sin(arc) * 58, 30);
}

function nightMultiplier() {
  return Math.min(3.5, 1 + Math.max(0, nightNumber - 1) * 0.35);
}

function onPeriodChange(period) {
  if (period === 'night') {
    nightNumber += 1;
    blightClock = 0;
    showToast(`Night ${nightNumber} falls · blight spreads ${nightMultiplier().toFixed(1)}× faster`);
  } else if (period === 'day') {
    showToast('Daylight · seeds and saplings grow');
  } else if (period === 'dawn') {
    seedsHeld += SEEDS_PER_DAWN;
    showToast(`Dawn breaks · +${SEEDS_PER_DAWN} seeds`);
  }
  updateHUD();
}

function updateTime(dt) {
  cycleTime += dt;
  if (cycleTime >= CYCLE_LENGTH) {
    cycleTime -= CYCLE_LENGTH;
    dayNumber++;
  }

  const period = periodAt(cycleTime);
  if (period !== lastPeriod) {
    onPeriodChange(period);
    lastPeriod = period;
  }

  if (period === 'night') {
    blightFront = Math.min(BLIGHT_FRONT_MAX, blightFront + dt * BLIGHT_FRONT_RATE * nightMultiplier());
    blightClock += dt;
    if (blightClock >= BLIGHT_PULSE) {
      blightClock -= BLIGHT_PULSE;
      blightPulse++;
      const converted = spreadBlight();
      if (converted > 0) playSound('blight');
      checkHeartBlight();
    }
  } else {
    blightClock = 0;
  }

  updateEnvironment();
}

// ---------------------------------------------------------------- blight

function spreadBlight() {
  if (blightFront <= 0) return 0;
  const dirty = new Set();
  let converted = 0;

  for (const column of islandColumns) {
    const depth = column.edge - column.radius;
    if (depth < 0 || depth > blightFront || depth < blightFront - 2.4) continue;
    if (hash2(column.x, column.z, 910 + blightPulse * 13) > 0.5) continue;

    let y = column.top;
    while (y > -20 && !world.has(cellKey(column.x, y, column.z))) y--;
    if (y <= -20) continue;

    const topKey = cellKey(column.x, y, column.z);
    const topType = world.get(topKey);
    if (!NATURAL_BLOCKS.has(topType)) continue;

    world.set(topKey, 'blight');
    blightCells.add(topKey);
    dirty.add(topType);
    dirty.add('blight');
    converted++;

    const belowKey = cellKey(column.x, y - 1, column.z);
    const belowType = world.get(belowKey);
    if (belowType && NATURAL_BLOCKS.has(belowType)) {
      world.set(belowKey, 'blight');
      blightCells.add(belowKey);
      dirty.add(belowType);
      converted++;
    }
  }

  for (const type of dirty) rebuildType(type);
  if (dirty.size > 0) rebuildBlightFx();
  return converted;
}

// ---------------------------------------------------------------- interface

const titleScreen = document.querySelector('#title-screen');
const gameOver = document.querySelector('#game-over');
const playButton = document.querySelector('#play');
const restartButton = document.querySelector('#restart');
const hotbar = document.querySelector('#hotbar');
const clockEl = document.querySelector('#clock');
const phaseLabel = document.querySelector('#phase-label');
const phaseFill = document.querySelector('#phase-fill');
const clockNote = document.querySelector('#clock-note');
const toastEl = document.querySelector('#toast');
const seedsHeldEl = document.querySelector('#seeds-held');
const heartHeightEl = document.querySelector('#heart-height');
const heartFillEl = document.querySelector('#heart-fill');
const scoreEl = document.querySelector('#score');
const blightDistanceEl = document.querySelector('#blight-distance');
const nightTimerEl = document.querySelector('#night-timer');
const dayCounterEl = document.querySelector('#day-counter');
const failTitle = document.querySelector('#fail-title');
const failReason = document.querySelector('#fail-reason');
const winScreen = document.querySelector('#win-screen');
const playAgainButton = document.querySelector('#play-again');
const winScore = document.querySelector('#win-score');
const winDays = document.querySelector('#win-days');
const winSeeds = document.querySelector('#win-seeds');
const winBlight = document.querySelector('#win-blight');
const winTime = document.querySelector('#win-time');
const objFeed = document.querySelector('#obj-feed');
const objBlooms = document.querySelector('#obj-blooms');
const objBlight = document.querySelector('#obj-blight');
const objFeedItem = document.querySelector('#obj-feed-item');
const objBloomsItem = document.querySelector('#obj-blooms-item');
const objBlightItem = document.querySelector('#obj-blight-item');
const nightStatusEl = document.querySelector('#night-status');
const nightMultEl = document.querySelector('#night-mult');
const compassArrow = document.querySelector('#compass-arrow');
const compassDistance = document.querySelector('#compass-distance');
const minimapEl = document.querySelector('#minimap');

let started = false;
let cameraMode = 0; // 0 = first-person, 1 = third-person
let locked = false;
let hasPlayed = false;
let lost = false;
let toastTimer = 0;
let hudClock = 0;

// ---------------------------------------------------------------- audio

let audioCtx = null;
let audioGain = null;

function ensureAudio() {
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return;
  try {
    if (!audioCtx) {
      audioCtx = new AudioCtor();
      audioGain = audioCtx.createGain();
      audioGain.gain.value = 0.16;
      audioGain.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  } catch {
    audioCtx = null;
    audioGain = null;
  }
}

function tone(frequency, endFrequency, duration, type, delay, volume) {
  if (!audioCtx || !audioGain) return;
  const start = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), start + duration);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain);
  gain.connect(audioGain);
  osc.start(start);
  osc.stop(start + duration + 0.03);
}

function playSound(kind) {
  if (!audioCtx) return;
  if (kind === 'break') {
    tone(170, 64, 0.13, 'square', 0, 0.22);
    tone(95, 48, 0.17, 'triangle', 0.01, 0.16);
  } else if (kind === 'place') {
    tone(260, 190, 0.09, 'triangle', 0, 0.2);
    tone(390, 310, 0.06, 'sine', 0.04, 0.1);
  } else if (kind === 'grow') {
    tone(392, 440, 0.18, 'sine', 0, 0.16);
    tone(523, 587, 0.18, 'sine', 0.07, 0.14);
    tone(659, 784, 0.22, 'triangle', 0.14, 0.1);
  } else if (kind === 'blight') {
    tone(64, 45, 0.5, 'sawtooth', 0, 0.08);
    tone(67, 49, 0.5, 'triangle', 0.02, 0.11);
    tone(121, 86, 0.36, 'sine', 0.08, 0.05);
  } else if (kind === 'win') {
    tone(392, 523, 0.28, 'sine', 0, 0.14);
    tone(523, 659, 0.28, 'sine', 0.16, 0.13);
    tone(659, 784, 0.3, 'triangle', 0.32, 0.12);
    tone(784, 1046, 0.6, 'sine', 0.5, 0.1);
  }
}

HOTBAR_BLOCKS.forEach((block, index) => {
  const slot = document.createElement('div');
  slot.className = 'slot';
  slot.dataset.index = String(index);
  slot.title = block.name;
  slot.innerHTML = `<span class="num">${index + 1}</span><span class="swatch" style="background:${block.swatch}"></span><span class="slot-label">${block.name}</span><span class="slot-count" data-count="${block.id}">0</span>`;
  hotbar.appendChild(slot);
});

function paintHotbar() {
  for (const slot of hotbar.children) {
    slot.classList.toggle('selected', Number(slot.dataset.index) === selectedIndex);
  }
}
paintHotbar();

function itemCount(id) {
  if (id === 'seed') return seedsHeld;
  if (id === 'blight') return blightCells.size;
  return inventory[id] ?? 0;
}

function paintCounts() {
  for (const el of hotbar.querySelectorAll('.slot-count')) {
    el.textContent = String(itemCount(el.dataset.count));
  }
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function formatClock(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function updateCompass() {
  if (!heart.base) return;
  const dx = heart.base.x + 0.5 - player.position.x;
  const dz = heart.base.z + 0.5 - player.position.z;
  const distance = Math.hypot(dx, dz);
  const forwardX = -Math.sin(player.yaw);
  const forwardZ = -Math.cos(player.yaw);
  const rightX = Math.cos(player.yaw);
  const rightZ = -Math.sin(player.yaw);
  const angle = Math.atan2(dx * rightX + dz * rightZ, dx * forwardX + dz * forwardZ);
  compassArrow.style.transform = `rotate(${angle}rad)`;
  compassDistance.textContent = `${Math.round(distance)} m`;
}

function updateHUD() {
  const period = periodAt(cycleTime);
  phaseLabel.textContent = period === 'day' ? 'Daylight' : period === 'night' ? 'Night' : period === 'dusk' ? 'Dusk' : 'Dawn';
  clockNote.textContent =
    period === 'day'
      ? 'Seeds grow in the light'
      : period === 'night'
        ? `Blight spreads ${nightMultiplier().toFixed(1)}× faster`
        : period === 'dusk'
          ? 'The light is failing'
          : 'The light returns';

  seedsHeldEl.textContent = String(seedsHeld);
  scoreEl.textContent = String(score);
  dayCounterEl.textContent = String(dayNumber);
  heartHeightEl.textContent = String(heart.height);
  heartFillEl.style.width = `${(heart.height / HEART_GOAL) * 100}%`;

  const blightDistance = nearestBlightDistance();
  blightDistanceEl.textContent = Number.isFinite(blightDistance) ? `${blightDistance.toFixed(1)} blk` : 'clear';
  blightDistanceEl.classList.toggle('danger', Number.isFinite(blightDistance) && blightDistance < 8);

  objFeed.textContent = `${heart.height} / ${HEART_GOAL}`;
  objBlooms.textContent = `${Math.min(bloomsGrown, BLOOM_GOAL)} / ${BLOOM_GOAL}`;
  objBlight.textContent = `${Math.min(blightCleared, BLIGHT_CLEAR_GOAL)} / ${BLIGHT_CLEAR_GOAL}`;
  objFeedItem.classList.toggle('done', heart.height >= HEART_GOAL);
  objBloomsItem.classList.toggle('done', bloomsGrown >= BLOOM_GOAL);
  objBlightItem.classList.toggle('done', blightCleared >= BLIGHT_CLEAR_GOAL);

  let timerSeconds;
  if (period === 'night') {
    nightStatusEl.textContent = 'Dawn in';
    timerSeconds = NIGHT_END - cycleTime;
  } else {
    nightStatusEl.textContent = 'Night in';
    timerSeconds = cycleTime < NIGHT_START ? NIGHT_START - cycleTime : CYCLE_LENGTH - cycleTime + NIGHT_START;
  }
  nightTimerEl.textContent = formatClock(timerSeconds);
  nightMultEl.textContent = `Night ${Math.max(1, nightNumber)} · ${nightMultiplier().toFixed(1)}× spread`;
  clockEl.classList.toggle('night', period === 'night');
  clockEl.classList.toggle('complete', heart.complete);
  document.querySelector('#night-callout').classList.toggle('night', period === 'night');
  document.querySelector('#night-callout').classList.toggle('urgent', period === 'night' && timerSeconds < 6);

  phaseFill.style.width = `${(cycleTime / CYCLE_LENGTH) * 100}%`;
  paintCounts();
  updateCompass();

  // Update hearts HUD
  updateHeartsHUD();
}

function updateHeartsHUD() {
  const heartsEl = document.querySelector('#hearts');
  if (!heartsEl) return;
  let html = '';
  for (let i = 0; i < maxHearts; i++) {
    if (i < hearts) {
      html += '<span>❤</span>';
    } else {
      html += '<span class="empty">♥</span>';
    }
  }
  heartsEl.innerHTML = html;
}

function hasTouchedBlight() {
  const eps = 0.001;
  const minX = Math.floor(player.position.x - PLAYER_RADIUS + eps);
  const maxX = Math.floor(player.position.x + PLAYER_RADIUS - eps);
  const minY = Math.floor(player.position.y + eps);
  const maxY = Math.floor(player.position.y + PLAYER_HEIGHT - eps);
  const minZ = Math.floor(player.position.z - PLAYER_RADIUS + eps);
  const maxZ = Math.floor(player.position.z + PLAYER_RADIUS - eps);

  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        const key = cellKey(x, y, z);
        if (blightCells.has(key)) return true;
      }
    }
  }
  return false;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function triggerWin() {
  if (won) return;
  won = true;
  started = false;
  highlight.visible = false;
  document.body.classList.remove('playing');
  titleScreen.classList.add('hidden');
  gameOver.classList.add('is-hidden');
  winScreen.classList.remove('is-hidden');
  winScore.textContent = String(score);
  winDays.textContent = String(dayNumber);
  winSeeds.textContent = String(seedsPlanted);
  winBlight.textContent = String(blightCleared);
  winTime.textContent = formatDuration(runTime);
  playSound('win');
  if (document.pointerLockElement) document.exitPointerLock();
}

let showcaseClock = 0;

function updateShowcase(dt) {
  if (started || lost || won) return;
  showcaseClock += dt * 0.16;
  const angle = Math.PI / 4 + Math.sin(showcaseClock) * 0.2;
  const radius = 25.5;
  camera.position.set(Math.sin(angle) * radius, 21.5, Math.cos(angle) * radius);
  camera.lookAt(0, 9.5, 0);
}

function requestPlay() {
  if (lost || won) return;
  ensureAudio();
  if (document.pointerLockElement !== canvas) canvas.requestPointerLock();
}

function fail(title, reason) {
  if (lost) return;
  lost = true;
  started = false;
  highlight.visible = false;
  failTitle.textContent = title;
  failReason.textContent = reason;
  document.body.classList.remove('playing');
  titleScreen.classList.add('hidden');
  gameOver.classList.remove('is-hidden');
  if (document.pointerLockElement) document.exitPointerLock();
}

function restartGame() {
  resetRun();
  gameOver.classList.add('is-hidden');
  winScreen.classList.add('is-hidden');
  titleScreen.classList.remove('hidden');
  requestPlay();
}

function resetRun() {
  generateIsland();
  for (const entry of blockMeshes.values()) {
    scene.remove(entry.mesh);
    entry.mesh.dispose();
  }
  blockMeshes.clear();
  rebuildAllTypes();
  buildScenery();

  player.position.copy(spawnPoint());
  player.velocity.set(0, 0, 0);
  player.yaw = SPAWN_YAW;
  player.pitch = SPAWN_PITCH;
  player.grounded = false;

  selectedIndex = 0;
  paintHotbar();
  keys.clear();
  highlight.visible = false;

  // Reset villagers and the third-person avatar to their starting spots.
  for (const villager of villagers) {
    villager.position.set(villager.userData.baseX, 0, villager.userData.baseZ);
    villager.userData.targetX = undefined;
    villager.userData.targetZ = undefined;
  }
  playerAvatar.visible = false;

  Object.assign(inventory, START_INVENTORY);
  seedsHeld = STARTING_SEEDS;
  score = 0;
  hearts = maxHearts;
  bloomsGrown = 0;
  blightCleared = 0;
  seedsPlanted = 0;
  runTime = 0;
  nightNumber = 0;
  won = false;
  bloomGoalAnnounced = false;
  blightGoalAnnounced = false;
  cycleTime = 0;
  dayNumber = 1;
  blightFront = 0;
  blightClock = 0;
  blightPulse = 0;
  lastPeriod = 'day';
  lost = false;
  hasPlayed = false;
  started = false;
  hudClock = 0;
  showcaseClock = 0;

  failTitle.textContent = 'You fell';
  failReason.textContent = 'The dark below does not give you back. Start again on a fresh island.';
  heartGlow.position.set(heart.base.x + 0.5, heart.base.y + 0.7, heart.base.z + 0.5);
  winScreen.classList.add('is-hidden');
  gameOver.classList.add('is-hidden');

  clearTimeout(toastTimer);
  toastEl.classList.remove('show');
  playButton.textContent = 'Click to play';
  started = false;
  updateShowcase(0);
  updateEnvironment();
  updateHUD();
}

playButton.addEventListener('click', requestPlay);

restartButton.addEventListener('click', restartGame);
playAgainButton.addEventListener('click', restartGame);

canvas.addEventListener('click', () => {
  if (!locked && !lost && !won) requestPlay();
});

document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  started = locked && !lost && !won;
  document.body.classList.toggle('playing', started);
  titleScreen.classList.toggle('hidden', locked || lost || won);
  if (locked) {
    hasPlayed = true;
    keys.clear();
  }
  if (!locked && hasPlayed && !lost && !won) playButton.textContent = 'Click to resume';
});

document.addEventListener('pointerlockerror', () => {
  playButton.textContent = 'Click again to play';
});

document.addEventListener('mousemove', (event) => {
  if (!locked || lost || won) return;
  player.yaw -= event.movementX * 0.0022;
  player.pitch -= event.movementY * 0.0022;
  const limit = Math.PI / 2 - 0.01;
  player.pitch = Math.max(-limit, Math.min(limit, player.pitch));
});

document.addEventListener('mousedown', (event) => {
  ensureAudio();
  if (!locked || lost || won) return;
  if (event.button === 0) breakBlock();
  else if (event.button === 2) placeBlock();
});

document.addEventListener('contextmenu', (event) => {
  if (locked) event.preventDefault();
});

document.addEventListener('keydown', (event) => {
  ensureAudio();
  if (lost || won) {
    if (event.code === 'KeyR' && !event.repeat) {
      event.preventDefault();
      restartGame();
    }
    return;
  }
  if (!locked) return;
  if (event.code === 'Space') event.preventDefault();
  keys.add(event.code);

  if (event.code.startsWith('Digit')) {
    const digit = Number(event.code.replace('Digit', ''));
    if (digit >= 1 && digit <= HOTBAR_BLOCKS.length) {
      selectedIndex = digit - 1;
      paintHotbar();
    }
  }
  if (event.code === 'KeyE' && !event.repeat) plantSeed();
  if (event.code === 'KeyV' && !event.repeat) {
    cameraMode = cameraMode === 0 ? 1 : 0;
  }
  if (event.code === 'KeyM' && !event.repeat && minimapEl) {
    const hidden = minimapEl.classList.toggle('collapsed');
    minimapEl.setAttribute('aria-hidden', String(hidden));
    // Repaint now, so the map is current the moment it comes back instead of on the next HUD tick.
    if (!hidden) renderMinimap();
    showToast(hidden ? 'Minimap hidden — press M to show' : 'Minimap shown');
  }
});

document.addEventListener('keyup', (event) => {
  keys.delete(event.code);
});

window.addEventListener('blur', () => keys.clear());

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------- loop

let lastTime = performance.now();
let highlightClock = 0;
let worldClock = 0;

function loop(now) {
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;
  worldClock += dt;

  if (started && !lost && !won) {
    runTime += dt;
    updateTime(dt);
    if (!lost) updatePlayer(dt);
    if (!lost) updatePlants(dt, periodAt(cycleTime) === 'day');
    updateVillagers(dt);
  } else if (!lost && !won) {
    updateShowcase(dt);
  }

  updateParticles(worldClock);

  hudClock += dt;
  if (hudClock >= 0.15) {
    hudClock = 0;
    updateHUD();
    renderMinimap();
  }

  if (started && !lost && !won) {
    highlightClock += dt;
    if (highlightClock > 0.1) {
      highlightClock = 0;
      const target = pickBlock();
      if (target) {
        highlight.visible = true;
        highlight.position.set(target.cell.x + 0.5, target.cell.y + 0.5, target.cell.z + 0.5);
      } else {
        highlight.visible = false;
      }
    }
  } else {
    highlight.visible = false;
  }

  renderer.render(scene, camera);
}

// ---------------------------------------------------------------- boot

generateIsland();
rebuildAllTypes();
buildScenery();
heartGlow.position.set(heart.base.x + 0.5, heart.base.y + 0.7, heart.base.z + 0.5);
updateShowcase(0);
updateEnvironment();
updateHUD();
renderer.setAnimationLoop(loop);

function renderMinimap() {
  if (!minimapEl || minimapEl.classList.contains('collapsed')) return;
  const canvas = document.querySelector('#minimap canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  canvas.width = 160;
  canvas.height = 160;

  ctx.fillStyle = '#07090f';
  ctx.fillRect(0, 0, 160, 160);

  // 64 columns at 2.5 px each = 160 px. World x/z run -32..31.
  const cell = 2.5;
  const toPx = (worldCoord) => (worldCoord + HALF) * cell;

  const blockColors = {
    grass: '#76c59c',
    dirt: '#b56300',
    stone: '#94a4b8',
    wood: '#7a5534',
    leaf: '#a8c869',
    bloom: '#ff69b4',
    blight: '#6c5ce7',
    seed: '#ffd700'
  };

  // Each column is colored by its topmost block.
  for (const column of islandColumns) {
    const type = world.get(cellKey(column.x, column.top, column.z));
    if (!type) continue;
    ctx.fillStyle = blockColors[type] || '#555555';
    ctx.fillRect(toPx(column.x), toPx(column.z), cell, cell);
  }

  // Houses as brown squares.
  const houses = [landmarks.house, landmarks.cottage, landmarks.workshop];
  for (const h of houses) {
    if (!h) continue;
    ctx.fillStyle = '#8b4513';
    ctx.fillRect(toPx(h.x0), toPx(h.z0), (h.x1 - h.x0 + 1) * cell, (h.z1 - h.z0 + 1) * cell);
  }

  // Player as a white dot with a direction arrow.
  const pxc = toPx(player.position.x) + cell / 2;
  const pzc = toPx(player.position.z) + cell / 2;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(pxc, pzc, 1.8, 0, Math.PI * 2);
  ctx.fill();

  const arrowLen = 5;
  const dx = -Math.sin(player.yaw);
  const dz = -Math.cos(player.yaw);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(pxc, pzc);
  ctx.lineTo(pxc + dx * arrowLen, pzc + dz * arrowLen);
  ctx.stroke();

  // Heart Seed as a pulsing gold dot.
  const sx = toPx(heart.base.x) + cell / 2;
  const sz = toPx(heart.base.z) + cell / 2;
  const pulse = Math.sin(Date.now() / 200) * 0.5 + 0.5;
  const size = 1.8 + pulse * 1.6;
  ctx.fillStyle = 'rgba(255, 215, 0, 0.35)';
  ctx.beginPath();
  ctx.arc(sx, sz, size * 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffd700';
  ctx.beginPath();
  ctx.arc(sx, sz, size, 0, Math.PI * 2);
  ctx.fill();
}

// A read-only snapshot used by local browser checks; it has no effect on play.
window.__rootbound = {
  state: () => ({
    started,
    locked,
    lost,
    selected: HOTBAR_BLOCKS[selectedIndex].id,
    blocks: world.size,
    blockKinds: BLOCKS.map((block) => block.id),
    position: { x: player.position.x, y: player.position.y, z: player.position.z },
    grounded: player.grounded,
    yaw: player.yaw,
    pitch: player.pitch,
    day: dayNumber,
    period: periodAt(cycleTime),
    cycleTime,
    blightFront,
    nightNumber,
    nightMultiplier: nightMultiplier(),
    seedsHeld,
    score,
    bloomsGrown,
    blightCleared,
    seedsPlanted,
    runTime: Number(runTime.toFixed(1)),
    won,
    house: landmarks.house,
    garden: landmarks.garden,
    pond: landmarks.pond,
    heart: {
      height: heart.height,
      goal: HEART_GOAL,
      complete: heart.complete,
    },
    blightDistance: nearestBlightDistance(),
    plants: [...plants.values()].map((plant) => ({
      stage: STAGE_NAMES[plant.stage],
      growth: Number(plant.growth.toFixed(1)),
      at: { ...plant.base },
    })),
  }),
};
