/*
 * curl.c — libcurl's easy interface for a host with no network, for a target that lists it.
 *
 * A program whose configure insists on libcurl (FreeCiv 2.6: its metaserver list and modpack
 * downloads) gets libcurl's own answer on a machine where no name resolves: every transfer fails
 * with CURLE_COULDNT_RESOLVE_HOST and the error buffer says so in libcurl's words. Everything
 * around a transfer is real, because the caller builds and frees it: handles, header lists (whose
 * layout the caller may walk: struct curl_slist is public), MIME posts, options recorded and
 * reset. Constants and messages as libcurl 7.88.1 has them (curl/curl.h in src/env/headers.js).
 */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <curl/curl.h>

struct prism_curl {
  char *errorbuffer;
  char url[512];
};

struct prism_mimepart { char *name, *data; struct prism_mimepart *next; };
struct curl_mime { struct prism_mimepart *parts; };

CURLcode curl_global_init(long flags) { (void)flags; return CURLE_OK; }
void curl_global_cleanup(void) {}

CURL *curl_easy_init(void) { return calloc(1, sizeof(struct prism_curl)); }
void curl_easy_cleanup(CURL *h) { free(h); }
void curl_easy_reset(CURL *h) { memset(h, 0, sizeof(struct prism_curl)); }

/* An option's argument type is in its number: below 10000 a long, then an object pointer, then a
 * function pointer, and from 30000 a curl_off_t. */
CURLcode curl_easy_setopt(CURL *handle, CURLoption option, ...)
{
  struct prism_curl *h = handle;
  va_list ap;
  if (!h) return CURLE_BAD_FUNCTION_ARGUMENT;
  va_start(ap, option);
  if (option == CURLOPT_ERRORBUFFER) {
    h->errorbuffer = va_arg(ap, char *);
  } else if (option == CURLOPT_URL) {
    const char *u = va_arg(ap, const char *);
    strncpy(h->url, u ? u : "", sizeof h->url - 1);
    h->url[sizeof h->url - 1] = '\0';
  }
  va_end(ap);
  return CURLE_OK;
}

static const char *host_of(const char *url, char *buf, size_t n)
{
  const char *p = strstr(url, "://"), *e;
  size_t len;
  p = p ? p + 3 : url;
  if ((e = strchr(p, '@')) && e < p + strcspn(p, "/")) p = e + 1;   /* user:password@ */
  len = strcspn(p, ":/?#");
  if (len >= n) len = n - 1;
  memcpy(buf, p, len);
  buf[len] = '\0';
  return buf;
}

CURLcode curl_easy_perform(CURL *handle)
{
  struct prism_curl *h = handle;
  char host[256];
  if (!h) return CURLE_BAD_FUNCTION_ARGUMENT;
  if (!h->url[0]) return CURLE_URL_MALFORMAT;   /* and the error buffer left empty, as libcurl leaves it */
  if (h->errorbuffer)
    snprintf(h->errorbuffer, CURL_ERROR_SIZE, "Could not resolve host: %s", host_of(h->url, host, sizeof host));
  return CURLE_COULDNT_RESOLVE_HOST;
}

/* Nothing was transferred, so every number is 0 and every string NULL -- as libcurl leaves them. */
CURLcode curl_easy_getinfo(CURL *handle, CURLINFO info, ...)
{
  va_list ap;
  void *out;
  (void)handle;
  va_start(ap, info);
  out = va_arg(ap, void *);
  va_end(ap);
  if (!out) return CURLE_BAD_FUNCTION_ARGUMENT;
  switch (info & CURLINFO_TYPEMASK) {
  case CURLINFO_LONG: *(long *)out = 0; break;
  case CURLINFO_DOUBLE: *(double *)out = 0; break;
  case CURLINFO_OFF_T: *(curl_off_t *)out = 0; break;
  default: *(void **)out = NULL; break;
  }
  return CURLE_OK;
}

const char *curl_easy_strerror(CURLcode code)
{
  switch (code) {
  case CURLE_OK: return "No error";
  case CURLE_UNSUPPORTED_PROTOCOL: return "Unsupported protocol";
  case CURLE_FAILED_INIT: return "Failed initialization";
  case CURLE_URL_MALFORMAT: return "URL using bad/illegal format or missing URL";
  case CURLE_NOT_BUILT_IN: return "A requested feature, protocol or option was not found built-in in this libcurl due to a build-time decision.";
  case CURLE_COULDNT_RESOLVE_PROXY: return "Couldn't resolve proxy name";
  case CURLE_COULDNT_RESOLVE_HOST: return "Couldn't resolve host name";
  case CURLE_COULDNT_CONNECT: return "Couldn't connect to server";
  case CURLE_OUT_OF_MEMORY: return "Out of memory";
  case CURLE_BAD_FUNCTION_ARGUMENT: return "A libcurl function was given a bad argument";
  default: return "Unknown error";
  }
}

struct curl_slist *curl_slist_append(struct curl_slist *list, const char *data)
{
  struct curl_slist *n = malloc(sizeof *n), *t;
  if (!n) return NULL;
  n->data = strdup(data);
  n->next = NULL;
  if (!n->data) { free(n); return NULL; }
  if (!list) return n;
  for (t = list; t->next; t = t->next) ;
  t->next = n;
  return list;
}

void curl_slist_free_all(struct curl_slist *list)
{
  while (list) { struct curl_slist *n = list->next; free(list->data); free(list); list = n; }
}

curl_mime *curl_mime_init(CURL *easy) { (void)easy; return calloc(1, sizeof(curl_mime)); }

curl_mimepart *curl_mime_addpart(curl_mime *mime)
{
  struct prism_mimepart *p, **t;
  if (!mime) return NULL;
  p = calloc(1, sizeof *p);
  for (t = &mime->parts; *t; t = &(*t)->next) ;
  *t = p;
  return (curl_mimepart *)p;
}

static CURLcode set_copy(char **dst, const char *src, size_t n)
{
  free(*dst);
  *dst = NULL;
  if (!src) return CURLE_OK;
  if (n == CURL_ZERO_TERMINATED) n = strlen(src);
  if (!(*dst = malloc(n + 1))) return CURLE_OUT_OF_MEMORY;
  memcpy(*dst, src, n);
  (*dst)[n] = '\0';
  return CURLE_OK;
}

CURLcode curl_mime_name(curl_mimepart *part, const char *name)
{
  if (!part) return CURLE_BAD_FUNCTION_ARGUMENT;
  return set_copy(&((struct prism_mimepart *)part)->name, name, CURL_ZERO_TERMINATED);
}

CURLcode curl_mime_data(curl_mimepart *part, const char *data, size_t datasize)
{
  if (!part) return CURLE_BAD_FUNCTION_ARGUMENT;
  return set_copy(&((struct prism_mimepart *)part)->data, data, datasize);
}

void curl_mime_free(curl_mime *mime)
{
  struct prism_mimepart *p;
  if (!mime) return;
  for (p = mime->parts; p; ) { struct prism_mimepart *n = p->next; free(p->name); free(p->data); free(p); p = n; }
  free(mime);
}
