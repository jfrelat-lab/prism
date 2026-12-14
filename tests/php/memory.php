<?php echo "memory\n";
$a = str_repeat('a', 3000000); $b = str_repeat('b', 3000000); $s = ''; for ($i = 0; $i < 12; $i++) { $s .= $a; } echo strlen($s), ' ', md5($s), ' ', md5($b), ' ', md5($a), "\n";
$x = []; for ($i = 0; $i < 400000; $i++) $x[] = "v$i"; echo count($x), ' ', crc32(implode(',', $x)), ' ', memory_get_usage() > 0, "\n"; unset($x); $y = range(1, 300000); echo array_sum($y), "\n";
