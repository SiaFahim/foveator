import type { ScenePreset } from '../types/foveator';

export const DEMO_SCENES: ScenePreset[] = [
  {
    id: 'tokyo',
    name: 'Shinjuku Twilight',
    subtitle: 'Dense micro-typography & chromatic neon spectrum',
    url: '/scenes/tokyo.webp',
    tag: 'TYPOGRAPHY · L-M / S',
  },
  {
    id: 'botanical',
    name: 'Conservatory Spectrum',
    subtitle: 'Crimson-emerald & cobalt-saffron opponent cone benchmark',
    url: '/scenes/botanical.webp',
    tag: 'OPPONENT CONES',
  },
  {
    id: 'optics',
    name: 'Optical Bench 04',
    subtitle: 'Vernier scales, prism dispersion & fine blueprint lines',
    url: '/scenes/optics.webp',
    tag: 'HIGH-FREQ ACUITY',
  },
];
