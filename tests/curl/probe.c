/*
 * probe.c -- libcurl's easy interface as FreeCiv 2.6's utility/netfile.c uses it, printed: run against
 * the real libcurl (gcc, the oracle) and against src/env/curl.c (PRISM). Hosts are under .invalid
 * (RFC 6761), which never resolves anywhere -- so the real library's answer is the no-network answer
 * whatever network the oracle has.
 */
#include <stdio.h>
#include <string.h>
#include <curl/curl.h>

static int written;
static size_t on_write(char *ptr, size_t size, size_t nmemb, void *userdata)
{
  (void)ptr; (void)userdata;
  written++;
  return size * nmemb;
}

static void fetch(CURL *h, const char *url, char *eb)
{
  struct curl_slist *headers = NULL, *s;
  CURLcode r;
  long code = 77;
  int n = 0;

  eb[0] = '\0';
  curl_easy_setopt(h, CURLOPT_ERRORBUFFER, eb);
  headers = curl_slist_append(headers, "User-Agent: Freeciv/2.6.11");
  headers = curl_slist_append(headers, "Accept: */*");
  for (s = headers; s; s = s->next) n++;
  if (url) curl_easy_setopt(h, CURLOPT_URL, url);
  curl_easy_setopt(h, CURLOPT_WRITEFUNCTION, on_write);
  curl_easy_setopt(h, CURLOPT_WRITEDATA, &written);
  curl_easy_setopt(h, CURLOPT_HTTPHEADER, headers);
  curl_easy_setopt(h, CURLOPT_FAILONERROR, 1L);
  r = curl_easy_perform(h);
  curl_slist_free_all(headers);
  curl_easy_getinfo(h, CURLINFO_RESPONSE_CODE, &code);
  printf("%s: %d [%s] [%s] code %ld headers %d written %d\n", url ? url : "(none)", r, curl_easy_strerror(r), eb, code, n, written);
}

int main(void)
{
  char eb[CURL_ERROR_SIZE];
  CURL *h;
  curl_mime *mime;
  curl_mimepart *part;
  int i;

  printf("init %d\n", curl_global_init(CURL_GLOBAL_DEFAULT));
  h = curl_easy_init();
  fetch(h, "http://meta.freeciv.invalid/meta/metaserver.php", eb);
  fetch(h, "https://user:pw@files.freeciv.invalid:8443/modinst/2.6/index.json?x=1#top", eb);
  fetch(h, "nohost.invalid", eb);

  mime = curl_mime_init(h);
  part = curl_mime_addpart(mime);
  printf("mime %d %d\n", curl_mime_data(part, "Freeciv 2.6.11", CURL_ZERO_TERMINATED), curl_mime_name(part, "version"));
  part = curl_mime_addpart(mime);
  printf("mime %d %d\n", curl_mime_data(part, "abcdef", 3), curl_mime_name(part, "port"));
  curl_easy_setopt(h, CURLOPT_MIMEPOST, mime);
  fetch(h, "http://meta.freeciv.invalid/meta/metaserver.php", eb);
  curl_mime_free(mime);

  curl_easy_reset(h);
  fetch(h, NULL, eb);

  for (i = 0; i <= 7; i++) printf("%d %s\n", i, curl_easy_strerror((CURLcode)i));
  printf("27 %s\n43 %s\n", curl_easy_strerror(CURLE_OUT_OF_MEMORY), curl_easy_strerror(CURLE_BAD_FUNCTION_ARGUMENT));
  curl_easy_cleanup(h);
  curl_global_cleanup();
  return 0;
}
