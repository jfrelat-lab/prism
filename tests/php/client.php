<?php
// Asks a `php -S` of $argv[1] for a page, a file, a missing page and a POST: what each answers, less its date.
$u = $argv[1];
for ($i = 0; $i < 60 && !($up = @fsockopen(parse_url($u, PHP_URL_HOST), parse_url($u, PHP_URL_PORT))); $i++) usleep(100000);
echo $up ? "up\n" : "no server\n"; if (!$up) exit(1); fclose($up);
$post = ['method' => 'POST', 'content' => 'x=1&y=é', 'header' => 'Content-Type: text/plain'];
foreach ([['/?q=a%3Cb', []], ['/a.txt', []], ['/nope.php?z', []], ['/nope.txt', []], ['/post', $post], ['/a.txt', ['method' => 'HEAD']]] as [$path, $how]) {
    $body = file_get_contents($u . $path, false, stream_context_create(['http' => $how + ['ignore_errors' => true]]));
    $head = preg_grep('/^(Date|Host):/i', http_get_last_response_headers(), PREG_GREP_INVERT);
    echo $path, ' => ', implode(' ; ', $head), "\n  ", strlen($body), ' ', md5($body), ' ', json_encode(substr($body, 0, 200), JSON_UNESCAPED_UNICODE), "\n";
}
