// Order matters: terrain first (others read height and water), unpave before vegetation (it adds soil), wildlife after vegetation.
import type { Create } from './api';
import { create as terrain } from './terrain';
import { create as unpave } from './unpave';
import { create as vegetation } from './vegetation';
import { create as wildlife } from './wildlife';
import { create as build } from './build';
import { create as audio } from './audio';
export const systems: Create[] = [terrain, unpave, vegetation, wildlife, build, audio];
