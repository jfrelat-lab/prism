<?php
// The language and the libraries the CLI target has: everything printed is the same on every run and machine.
enum Suit: string { case Hearts = 'H'; case Spades = 'S'; public function color(): string { return match ($this) { Suit::Hearts => 'Red', Suit::Spades => 'Black' }; } }
final class Point { public function __construct(public readonly int $x = 0, public readonly int $y = 0) {} }
$p = new Point(y: 4); echo $p->x, $p->y, ' ', Suit::from('H')->color(), ' ', Suit::tryFrom('X')?->color() ?? 'none', "\n";
try { $p->x = 1; } catch (Error $e) { echo get_class($e), ': ', $e->getMessage(), "\n"; }
function gen() { for ($i = 1; $i <= 3; $i++) { $x = yield $i => $i * $i; if ($x) echo "[got $x]"; } return 99; }
$g = gen(); foreach ($g as $k => $v) echo "$k=$v "; echo $g->getReturn(), ' '; $g = gen(); $g->current(); $g->send('hi'); echo "\n";
try { try { intdiv(1, 0); } finally { echo 'finally '; } } catch (DivisionByZeroError $e) { echo $e->getMessage(), "\n"; }
echo PHP_INT_MAX + 1, ' ', 7 <=> 3, ' ', 0.1 + 0.2, ' ', 2 ** 62, ' ', 1e100, ' ', -7 % 3, ' ', (int) 7.5 % 2, ' ', 1 <=> 2, ' ', round(2.5), ' ', 1.5e-7, ' ', (int) '12abc', "\n";
printf("%05.2f %x %b %'*10s %-5d| %e %s\n", 3.14159, 255, 5, 'pad', 42, 12345.678, var_export(1.0, true));
echo preg_replace_callback('/\d+/', fn($m) => $m[0] * 2, 'a1 b22 c333'), ' ', preg_match('/^(?<a>\p{Lu}\w+)\s\1$/u', 'Été Été', $m), $m['a'], ' ', implode('|', preg_split('/[\s,]+/', "a, b  c,d")), "\n";
echo json_encode(['a' => 1.5, 'b' => [true, null, "é"], 'c' => ['x' => 1]], JSON_UNESCAPED_UNICODE), ' ', json_encode(json_decode('{"a":{"b":[1,2,{"c":null}]}}')), ' ', json_last_error_msg(), "\n";
foreach (['md5', 'sha1', 'sha256', 'sha512', 'crc32b', 'xxh3', 'murmur3f'] as $h) echo $h, '=', substr(hash($h, 'abc'), 0, 32), ' '; echo crc32('abc'), "\n";
$d = new DateTimeImmutable('2024-02-28 12:00:00', new DateTimeZone('Europe/Paris')); echo $d->modify('+2 days')->format(DATE_ATOM), ' ', $d->diff(new DateTime('2025-07-14', new DateTimeZone('UTC')))->format('%R%a %m %d %h'), ' ', date('D N z t L', 951782400), "\n";
echo serialize([1, 'a' => true, 'o' => new ArrayObject([1])]), ' ', count(unserialize('a:2:{i:0;d:0.5;i:1;s:1:"x";}')), "\n";
$q = new SplPriorityQueue(); foreach ([3, 1, 2] as $n) $q->insert("p$n", $n); $h = new SplFixedArray(3); $h[1] = 5; echo $q->extract(), ' ', array_sum($h->toArray()), ' ', iterator_count(new LimitIterator(new InfiniteIterator(new ArrayIterator([1, 2])), 0, 7)), "\n";
mt_srand(42); echo mt_rand(), ' ', mt_rand(1, 100), ' '; $r = new Random\Randomizer(new Random\Engine\Xoshiro256StarStar(5)); echo $r->getInt(1, 1000), ' ', implode(',', $r->shuffleArray(range(1, 8))), "\n";
$a = ['b' => 2, 'a' => 1, 'c' => 3]; ksort($a); echo json_encode($a), ' '; $l = [[2, 'x'], [1, 'y']]; usort($l, fn($x, $y) => $x[0] <=> $y[0]); echo $l[0][1], ' '; asort($a); arsort($a); echo implode(',', array_keys($a)), ' ', similar_text('World', 'Word'), levenshtein('kitten', 'sitting'), soundex('Robert'), "\n";
echo number_format(1234567.891, 2, ',', ' '), ' ', wordwrap('The quick brown fox', 10, '/', true), ' ', strrev('abc'), ' ', ucwords('hello php'), ' ', htmlspecialchars('<a&"b">'), ' ', bin2hex(pack('nvNVd', 1, 2, 3, 4, 1.5)), "\n";
$t = tempnam(sys_get_temp_dir(), 'x'); file_put_contents($t, "l1\nl2\nl3\n", LOCK_EX); file_put_contents($t, "l4", FILE_APPEND); echo count(file($t)), ' ', filesize($t), ' ', fgetcsv(fopen('data:text/plain,a;"b c";d', 'r'), null, ';', '"', '')[1], "\n"; unlink($t);
