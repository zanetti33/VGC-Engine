/**
 * Test teams, never used for training (about a fifth of the pool). The Reg M-D ones share at most
 * 4 of 6 Pokémon with any training team, so near-copies of a build cannot leak into the test set;
 * see examples/teams/SOURCES.md.
 */
export const HOLDOUT = [
  'trap-nava', 'trickroom-yukihiro', 'rain-tricki', 'balance-okaime',
  'md-sunshow8-offense-fardeen003x', 'md-sunshow8-trickroom-heisenberg81', 'md-int58-rain-gus0z',
  'md-int58-sun-iamnito', 'md-grim15-sand-quanxi', 'md-grim15-veil-vinz99',
  'md-amy22-tailwind-lighthouses', 'md-sketch-trickroom-vinnamon', 'md-sketch-offense-rinaldileo',
];
