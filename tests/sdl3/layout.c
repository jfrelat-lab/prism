/* The SDL 3 structures src/env/sdl3.js reads and writes, as SDL's own headers lay them out: printed by
   PRISM and by i386 gcc (tools/gate-sdl3.mjs), which must agree with each other and with sdl3.js. */
#include <stdio.h>
#include <stddef.h>
#include <SDL3/SDL.h>

#define O(t, m) printf(#t "." #m " %d\n", (int)offsetof(t, m))
#define Z(t) printf("sizeof " #t " %d\n", (int)sizeof(t))

int main(void) {
  Z(SDL_Surface); O(SDL_Surface, flags); O(SDL_Surface, format); O(SDL_Surface, w); O(SDL_Surface, h);
  O(SDL_Surface, pitch); O(SDL_Surface, pixels); O(SDL_Surface, refcount);
  Z(SDL_Palette); O(SDL_Palette, ncolors); O(SDL_Palette, colors);
  Z(SDL_Color); Z(SDL_FRect); Z(SDL_Rect); Z(SDL_FPoint);
  Z(SDL_AudioSpec); O(SDL_AudioSpec, format); O(SDL_AudioSpec, channels); O(SDL_AudioSpec, freq);
  Z(SDL_Locale); O(SDL_Locale, language); O(SDL_Locale, country);
  Z(SDL_Event); O(SDL_Event, type);
  O(SDL_CommonEvent, timestamp);
  O(SDL_WindowEvent, windowID); O(SDL_WindowEvent, data1); O(SDL_WindowEvent, data2);
  O(SDL_KeyboardEvent, windowID); O(SDL_KeyboardEvent, which); O(SDL_KeyboardEvent, scancode);
  O(SDL_KeyboardEvent, key); O(SDL_KeyboardEvent, mod); O(SDL_KeyboardEvent, raw);
  O(SDL_KeyboardEvent, down); O(SDL_KeyboardEvent, repeat);
  O(SDL_TouchFingerEvent, touchID); O(SDL_TouchFingerEvent, fingerID); O(SDL_TouchFingerEvent, x);
  O(SDL_TouchFingerEvent, y); O(SDL_TouchFingerEvent, dx); O(SDL_TouchFingerEvent, dy);
  O(SDL_TouchFingerEvent, pressure); O(SDL_TouchFingerEvent, windowID);
  O(SDL_MouseWheelEvent, windowID); O(SDL_MouseWheelEvent, which); O(SDL_MouseWheelEvent, x);
  O(SDL_MouseWheelEvent, y); O(SDL_MouseWheelEvent, direction); O(SDL_MouseWheelEvent, mouse_x);
  O(SDL_MouseWheelEvent, mouse_y);
  O(SDL_GamepadDeviceEvent, which);
  printf("SDL_EVENT_QUIT %d\nSDL_EVENT_WINDOW_RESIZED %d\nSDL_EVENT_KEY_DOWN %d\nSDL_EVENT_KEY_UP %d\n",
         SDL_EVENT_QUIT, SDL_EVENT_WINDOW_RESIZED, SDL_EVENT_KEY_DOWN, SDL_EVENT_KEY_UP);
  printf("SDL_EVENT_FINGER_DOWN %d\nSDL_EVENT_FINGER_UP %d\nSDL_EVENT_FINGER_MOTION %d\nSDL_EVENT_MOUSE_WHEEL %d\n",
         SDL_EVENT_FINGER_DOWN, SDL_EVENT_FINGER_UP, SDL_EVENT_FINGER_MOTION, SDL_EVENT_MOUSE_WHEEL);
  printf("SDL_PIXELFORMAT_RGB565 %u\nSDL_PIXELFORMAT_INDEX1LSB %u\nSDL_AUDIO_U8 %d\nSDL_AUDIO_S16 %d\nSDL_AUDIO_F32 %d\n",
         (unsigned)SDL_PIXELFORMAT_RGB565, (unsigned)SDL_PIXELFORMAT_INDEX1LSB, SDL_AUDIO_U8, SDL_AUDIO_S16, SDL_AUDIO_F32);
  printf("SDL_BLENDMODE_BLEND %u\nSDL_BLENDMODE_BLEND_PREMULTIPLIED %u\nSDL_SCANCODE_COUNT %d\n",
         (unsigned)SDL_BLENDMODE_BLEND, (unsigned)SDL_BLENDMODE_BLEND_PREMULTIPLIED, SDL_SCANCODE_COUNT);
  return 0;
}
