/*
 * sdlmixer-mikmod.c — the modules of SDL_mixer's music, played by the real libmikmod, for a target that lists this
 * file and the library (targets/tuxracer.json).
 *
 * src/env/sdlmixer.js finds these functions by name; without them Mix_LoadMUS knows no format. What they do is what
 * libsdl-mixer1.2 1.2.1-5's own code does (Debian woody's, whose MikMod_GetVersion answers 3.1.8), read in the
 * binary: open_music's settings, Mix_LoadMUS's MOD case, music_mixer's, and the driver it registers, "SDL",
 * libmikmod's software mixer with nothing behind it: the samples are asked for with VC_WriteBytes.
 */
#include "mikmod_internals.h"

static BOOL present(void) { return 1; }
static BOOL init(void) { md_mode |= DMODE_SOFT_MUSIC | DMODE_SOFT_SNDFX; return VC_Init(); }
static void update(void) {}

static MDRIVER driver = {
  NULL, "SDL", "MikMod Simple DirectMedia Layer driver v1.1", 0, 255, "SDL",
  NULL, present,
  VC_SampleLoad, VC_SampleUnload, VC_SampleSpace, VC_SampleLength,
  init, VC_Exit, NULL, VC_SetNumVoices, VC_PlayStart, VC_PlayStop, update, NULL,
  VC_VoiceSetVolume, VC_VoiceGetVolume, VC_VoiceSetFrequency, VC_VoiceGetFrequency, VC_VoiceSetPanning, VC_VoiceGetPanning,
  VC_VoicePlay, VC_VoiceStop, VC_VoiceStopped, VC_VoiceGetPosition, VC_VoiceRealVolume
};

/* 0, or -1 with the reason in prism_mod_error(). Once for each opening of the device. */
int prism_mod_open(int freq, int bits16, int channels) {
  static int registered;
  md_mode = (bits16 ? DMODE_16BITS : 0) | (channels > 1 ? DMODE_STEREO : 0);
  md_mixfreq = freq;
  md_device = 0;
  md_volume = 96;
  md_musicvolume = 128;
  md_sndfxvolume = 128;
  md_pansep = 128;
  md_reverb = 0;
  if (!registered) { MikMod_RegisterAllLoaders(); MikMod_RegisterDriver(&driver); registered = 1; }
  return MikMod_Init("") ? -1 : 0;
}
void prism_mod_close(void) { MikMod_Exit(); }
char *prism_mod_error(void) { return MikMod_strerror(MikMod_errno); }

MODULE *prism_mod_load(char *path) {
  MODULE *m = Player_Load(path, 64, 0);
  if (m) { m->extspd = 1; m->panflag = 1; m->wrap = 0; m->loop = 0; }
  return m;
}
void prism_mod_free(MODULE *m) { Player_Free(m); }
void prism_mod_start(MODULE *m) { Player_Start(m); Player_SetPosition(0); }
void prism_mod_stop(void) { Player_Stop(); }
int prism_mod_active(void) { return Player_Active(); }
/* SDL_mixer's copy of the library also keeps it as the module's initial volume ("Fixed MOD music volume when
   looping", its 1.2.1 change log): starting again resets to that one. */
void prism_mod_volume(int v) {
  MODULE *m = Player_GetModule();
  Player_SetVolume(v);
  if (m) m->initvolume = v < 0 ? 0 : v > 128 ? 128 : v;
}
void prism_mod_write(SBYTE *stream, int len) { VC_WriteBytes(stream, len); }
