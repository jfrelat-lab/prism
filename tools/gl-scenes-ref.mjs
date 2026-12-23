// gl-scenes-ref.mjs — tests/gl/scenes.c's pictures and tests/gl/gets.c's lines from Mesa, for the two gates that
// compare with them: gate-gl-scenes (the software rasteriser) and gate-gl-webgl (WebGL2). Each scene is a
// reference of its own (ref-cache.mjs), so the gates share what they both ask for.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { glutFiles } from './oracle.mjs';
import { reference } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** A binary PPM's picture, rows top first: { w, h, rgb }. */
export const readPpm = (b) => {
  const m = b.toString('latin1', 0, 32).match(/^P6\n(\d+) (\d+)\n255\n/);
  return { w: +m[1], h: +m[2], rgb: b.subarray(m[0].length) };
};
/** { scene: picture }, and `gets`, its lines, when asked for. */
export function mesaScenes(scenes) {
  const test = (f) => readFileSync(join(ROOT, 'tests', 'gl', f)), glut = glutFiles(), out = {};
  const link = (libs) => `glut-egl.c glut-c-*.c -lGLU ${libs} -lm`;
  // The programs are built once: they are inputs of each scene's own reference. The accumulation scene's is
  // built on OSMesa (see scenes.c).
  const built = new Map();
  const program = (scene) => {
    const kind = scene === 'accum' ? 'accum' : 'scenes';
    if (!built.has(kind)) {
      built.set(kind, reference({ ...glut, 'scenes.c': test('scenes.c') },
        `gcc -O0 -I. ${kind === 'accum' ? '-DPRISM_OSMESA ' : ''}-o scenes scenes.c ${link(kind === 'accum' ? '-lOSMesa' : '-lEGL -lOpenGL')}`, { outputs: ['scenes'] }).files.scenes);
    }
    return built.get(kind);
  };
  for (const scene of scenes) {
    if (scene === 'gets') out.gets = reference({ ...glut, 'gets.c': test('gets.c') }, `gcc -O0 -I. -o gets gets.c ${link('-lEGL -lOpenGL')} && ./gets`).stdout.trim().split('\n');
    else out[scene] = readPpm(reference({ scenes: program(scene) }, `chmod +x scenes && PRISM_GLUT_FRAMES=0 ./scenes ${scene}`, { outputs: ['frame-0.ppm'] }).files['frame-0.ppm']);
  }
  return out;
}
