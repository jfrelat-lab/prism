/* A per-pixel function with branches, called for each pixel of a column, as a raycaster's (Anarch RE's SFG_pixelFunc):
 * put in place of the call inside the loop, left a call where it is called once. Each line is one column band. */
#include <stdio.h>

struct px { int x, y, depth; unsigned char wall, floor; int tex; };
static unsigned short screen[64 * 48];
static int blur;

void shade(struct px *p)
{
  int c;
  if (p->wall) {
    int t = p->floor ? (p->tex & 7) : (p->tex >> 3) & 7;
    if (p->depth > 100) t += 2;
    else t -= 1;
    c = t * 3 + (p->x & 3);
  } else {
    c = p->floor ? 5 : 9;
    blur = (blur + 1) % 8;
    c += blur;
  }
  screen[p->y * 64 + p->x] = (unsigned short)(c * 257);
}

static void column(int x, struct px *p)
{
  for (int y = 0; y < 48; y++) {
    p->y = y; p->depth = x * 7 + y * 3; p->wall = (x + y) % 3 != 0; p->floor = y > 24; p->tex = x * y;
    shade(p);
  }
}

static int once(struct px *p) { p->x = 1; p->y = 1; p->wall = 0; shade(p); return screen[65]; }

int main(void)
{
  struct px p = { 0 };
  for (int x = 0; x < 64; x++) { p.x = x; column(x, &p); }
  for (int band = 0; band < 8; band++) {
    unsigned h = 2166136261u;
    for (int y = 0; y < 48; y++) for (int x = band * 8; x < band * 8 + 8; x++) h = (h ^ screen[y * 64 + x]) * 16777619u;
    printf("band%d %08x\n", band, h);
  }
  int one = once(&p);   /* before the printf: the order its arguments are worked out in is not C's to say */
  printf("once %d blur %d\n", one, blur);
  return 0;
}
