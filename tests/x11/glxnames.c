/* glxnames.c -- GLX 1.1's strings and the two names of glXGetProcAddress (tools/gate-guest.mjs). */
#include <stdio.h>
#include <GL/glx.h>
int main(void)
{
  Display *d = XOpenDisplay(0);
  printf("client %s, server %s, extensions [%s] [%s], unknown %d\n", glXGetClientString(d, GLX_VERSION), glXQueryServerString(d, 0, GLX_VERSION),
         glXGetClientString(d, GLX_EXTENSIONS), glXQueryExtensionsString(d, 0), glXGetClientString(d, 9) != 0);
  printf("same string %d, glBegin %d, glNope %d\n", glXGetClientString(d, GLX_VENDOR) == glXGetClientString(d, GLX_VENDOR),
         glXGetProcAddressARB((const unsigned char *)"glBegin") != 0, glXGetProcAddressARB((const unsigned char *)"glNope") != 0);
  {
    Display *d2 = XOpenDisplay(0);
    printf("another display, its own string %d\n", glXGetClientString(d2, GLX_VENDOR) != glXGetClientString(d, GLX_VENDOR));
  }
  return 0;
}
