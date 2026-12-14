<?php
$db = new PDO('sqlite::memory:'); $db->exec('create table t(id integer primary key, name text, v real)');
$st = $db->prepare('insert into t(name, v) values(?, ?)'); foreach ([['a', 1.5], ['b', 2.25], ['c', 3]] as $r) $st->execute($r);
echo json_encode($db->query('select name, v * 2 as d from t where v > 1.6 order by name desc')->fetchAll(PDO::FETCH_ASSOC)), "\n";
$f = 'prism-pdo-test.db'; @unlink($f); $d = new PDO("sqlite:$f"); $d->exec('create table u(x)'); $d->beginTransaction(); for ($i = 0; $i < 1000; $i++) $d->exec("insert into u values($i)"); $d->commit();
$d = null; $d = new PDO("sqlite:$f"); echo $d->query('select sum(x), count(*) from u')->fetch(PDO::FETCH_NUM)[0], ' ', filesize($f), ' ', $d->query('pragma integrity_check')->fetchColumn(), "\n"; unlink($f);
