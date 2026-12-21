/*
 * wrap.c -- LD_PRELOAD for the native Craft reference (tools/gate-craft.mjs).
 *
 * glfwGetTime answers the last time glfwSetTime gave: the clock stands still, as the page's does with
 * clock=still (glfw.js `now` constant), so the time of day, the sky and the daylight are the same on
 * both sides and nothing moves. glfwSwapBuffers writes the picture as a PPM (PPM=<path>) and ends the
 * program: after FRAMES swaps, or once STABLE swaps in a row drew the same picture -- the world loaded,
 * as Craft's own line of text counts the chunks it draws. The rows are read bottom-up, as glReadPixels
 * gives them, and written top-down. MEM=1 prints the C heap in use and the peak resident size.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <GL/gl.h>
#include <malloc.h>
#include <string.h>

typedef struct GLFWwindow GLFWwindow;
static double still;
static int swaps, same;
static unsigned char *last;

double glfwGetTime(void) { return still; }
void glfwSetTime(double t) { still = t; }

void glfwGetFramebufferSize(GLFWwindow *w, int *width, int *height);

void glfwSwapBuffers(GLFWwindow *w)
{
    static void (*real)(GLFWwindow *);
    const char *frames = getenv("FRAMES"), *ppm = getenv("PPM");
    if (!real) real = (void (*)(GLFWwindow *))dlsym(RTLD_NEXT, "glfwSwapBuffers");
    const char *stable = getenv("STABLE");
    ++swaps;
    if (ppm && ((frames && swaps >= atoi(frames)) || stable)) {
        int W = 0, H = 0, y;
        unsigned char *px;
        FILE *f;
        glfwGetFramebufferSize(w, &W, &H);
        px = malloc((size_t)W * H * 3);
        glPixelStorei(GL_PACK_ALIGNMENT, 1);
        glReadBuffer(GL_BACK);
        glReadPixels(0, 0, W, H, GL_RGB, GL_UNSIGNED_BYTE, px);
        if (stable && !(frames && swaps >= atoi(frames))) {
            same = last && !memcmp(last, px, (size_t)W * H * 3) ? same + 1 : 0;
            free(last); last = px;
            if (same < atoi(stable)) { real(w); return; }
            fprintf(stderr, "stable at swap %d\n", swaps);
        }
        f = fopen(ppm, "wb");
        fprintf(f, "P6\n%d %d\n255\n", W, H);
        for (y = H - 1; y >= 0; y--) fwrite(px + (size_t)y * W * 3, 1, (size_t)W * 3, f);
        fclose(f);
        if (getenv("MEM")) {   /* the C heap in use, and the process's peak (Mesa's buffers included) */
            struct mallinfo2 mi = mallinfo2();
            char line[128];
            FILE *st = fopen("/proc/self/status", "r");
            fprintf(stderr, "heap in use %zu KB, mmapped %zu KB\n", mi.uordblks / 1024, mi.hblkhd / 1024);
            while (st && fgets(line, sizeof line, st)) if (!strncmp(line, "VmHWM", 5)) fputs(line, stderr);
            if (st) fclose(st);
        }
        exit(0);
    }
    real(w);
}
