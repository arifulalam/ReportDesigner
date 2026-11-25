<?php
declare(strict_types=1);

namespace ReportDesigner;

/**
 * Ready-made data source for `sql` sources, on top of PDO (pdo_sqlite, pdo_sqlsrv, pdo_odbc, pdo_dblib, pdo_mysql ...).
 *
 *   $sql = new SqlProvider(['main' => fn() => new \PDO('sqlite:/data/sales.db')]);   // or a PDO instance
 *   $engine = new ReportEngine($sql);
 *
 * The report's `connection` names a registry entry (empty -> the first one). `@Name` tokens in the query are
 * bound from the report parameters of the same name (missing -> NULL); quoted strings, "identifiers",
 * [identifiers] and comments are left alone.
 */
final class SqlProvider
{
    /** @var array<string, \PDO|callable():\PDO> */
    private array $connections;

    /** @param array<string, \PDO|callable():\PDO> $connections */
    public function __construct(array $connections)
    {
        if ($connections === []) {
            throw new \InvalidArgumentException('SqlProvider needs at least one connection');
        }
        $this->connections = $connections;
    }

    /**
     * Rewrites `@Name` (outside quotes/comments) to `?`.
     * @return array{0:string,1:string[]} [text, names in order]
     */
    public static function bindNamed(string $text): array
    {
        $names = [];
        $out = '';
        $i = 0;
        $n = strlen($text);
        while ($i < $n) {
            $c = $text[$i];
            if ($c === "'" || $c === '"' || $c === '`') {
                $j = $i + 1;
                while ($j < $n) {
                    if ($text[$j] === $c) {
                        if (($text[$j + 1] ?? '') === $c) { $j += 2; continue; }
                        break;
                    }
                    $j++;
                }
                $out .= substr($text, $i, $j + 1 - $i);
                $i = $j + 1;
            } elseif ($c === '[') {
                $j = strpos($text, ']', $i);
                $e = $j === false ? $n : $j + 1;
                $out .= substr($text, $i, $e - $i);
                $i = $e;
            } elseif ($c === '-' && ($text[$i + 1] ?? '') === '-') {
                $j = strpos($text, "\n", $i);
                if ($j === false) { $j = $n; }
                $out .= substr($text, $i, $j - $i);
                $i = $j;
            } elseif ($c === '/' && ($text[$i + 1] ?? '') === '*') {
                $j = strpos($text, '*/', $i + 2);
                $e = $j === false ? $n : $j + 2;
                $out .= substr($text, $i, $e - $i);
                $i = $e;
            } elseif ($c === '@' && preg_match('/[A-Za-z_]/', $text[$i + 1] ?? ' ') === 1
                && !($i > 0 && preg_match('/[@\w]/', $text[$i - 1]) === 1)) {
                $j = $i + 1;
                while ($j < $n && preg_match('/\w/', $text[$j]) === 1) { $j++; }
                $names[] = substr($text, $i + 1, $j - $i - 1);
                $out .= '?';
                $i = $j;
            } else {
                $out .= $c;
                $i++;
            }
        }
        return [$out, $names];
    }

    /**
     * @param array<string,mixed> $ds
     * @param array<string,mixed> $params
     * @return array<int, array<string,mixed>>
     */
    public function __invoke(array $ds, array $params): array
    {
        $name = (string)($ds['name'] ?? '');
        if (($ds['type'] ?? '') !== 'sql') {
            throw new \InvalidArgumentException('SqlProvider handles only "sql" sources, not "' . ($ds['type'] ?? '') . '" (source "' . $name . '")');
        }
        $key = ($ds['connection'] ?? '') !== '' ? (string)$ds['connection'] : (string)array_key_first($this->connections);
        if (!array_key_exists($key, $this->connections)) {
            throw new \InvalidArgumentException('connection "' . $key . '" is not registered (source "' . $name . '"); registered: ' . implode(', ', array_keys($this->connections)));
        }
        $query = (string)($ds['query'] ?? '');
        if ($query === '') {
            throw new \InvalidArgumentException('source "' . $name . '" has no query');
        }
        $entry = $this->connections[$key];
        $pdo = $entry instanceof \PDO ? $entry : $entry();
        if (!$pdo instanceof \PDO) {
            throw new \UnexpectedValueException('connection "' . $key . '" factory must return a PDO');
        }
        $pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        [$text, $names] = self::bindNamed($query);
        $st = $pdo->prepare($text);
        foreach ($names as $i => $nm) {
            $v = $params[$nm] ?? null;
            if (is_bool($v)) {
                $st->bindValue($i + 1, $v ? 1 : 0, \PDO::PARAM_INT);
            } elseif (is_int($v)) {
                $st->bindValue($i + 1, $v, \PDO::PARAM_INT);
            } elseif ($v === null) {
                $st->bindValue($i + 1, null, \PDO::PARAM_NULL);
            } elseif (is_array($v)) {
                $st->bindValue($i + 1, json_encode($v), \PDO::PARAM_STR);
            } else {
                $st->bindValue($i + 1, (string)$v, \PDO::PARAM_STR);
            }
        }
        $st->execute();
        $rows = $st->columnCount() > 0 ? $st->fetchAll(\PDO::FETCH_ASSOC) : [];
        $st->closeCursor();
        return $rows;
    }
}
