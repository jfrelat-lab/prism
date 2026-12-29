/*
 * glx.c -- the native side of tools/stkdiff.mjs: PLIB asks glXGetCurrentContext() whether GL is ready (ssgInit,
 * fntTexFont), and the native build draws through EGL, which has no GLX context. The answer is EGL's current
 * context: none before SDL_SetVideoMode, one after, as src/env/glx.js answers.
 */
#include <EGL/egl.h>
void *glXGetCurrentContext(void) { return eglGetCurrentContext(); }
