<?php
declare(strict_types=1);

namespace ReportDesigner;

/**
 * Ready-made data source for `rest` sources: an HTTP GET to a JSON endpoint (stdlib only, via
 * `file_get_contents`/streams — no ext-curl required).
 *
 *   $rest = new RestProvider(['main' => 'https://api.example.com/']);
 *   $engine = new ReportEngine($rest);
 *
 * The report's `connection` names a registry entry (empty -> the first one). `query` is a path (joined to
 * the base URL) or a full URL, with `@Name` tokens replaced by the URL-encoded value of the report
 * parameter of the same name (missing -> empty string). The response body must be JSON: either an array,
 * or an object with exactly one array-valued property (so `{"data": [...]}`-style envelopes work too).
 *
 * A connection may instead be a callable `(string $url, array $params): array` for full control (auth
 * headers, a different HTTP method, pagination, a mock in tests, ...).
 */
final class RestProvider
{
    /** @var array<string, string|callable(string,array<string,mixed>):array<int,array<string,mixed>>> */
    private array $connections;

    /** @param array<string, string|callable> $connections */
    public function __construct(array $connections)
    {
        if ($connections === []) {
            throw new \InvalidArgumentException('RestProvider needs at least one connection');
        }
        $this->connections = $connections;
    }

    /** Replaces `@Name` (outside quoted strings) with the URL-encoded value of `params[Name]` (missing/null -> ""). */
    public static function substitute(string $text, array $params): string
    {
        $out = '';
        $i = 0;
        $n = strlen($text);
        while ($i < $n) {
            $c = $text[$i];
            if ($c === "'" || $c === '"') {
                $j = $i + 1;
                while ($j < $n && $text[$j] !== $c) { $j++; }
                $e = min($j + 1, $n);
                $out .= substr($text, $i, $e - $i);
                $i = $e;
            } elseif ($c === '@' && preg_match('/[A-Za-z_]/', $text[$i + 1] ?? ' ') === 1
                && !($i > 0 && preg_match('/[@\w]/', $text[$i - 1]) === 1)) {
                $j = $i + 1;
                while ($j < $n && preg_match('/\w/', $text[$j]) === 1) { $j++; }
                $name = substr($text, $i + 1, $j - $i - 1);
                $v = $params[$name] ?? null;
                $out .= $v === null ? '' : rawurlencode(is_string($v) ? $v : (is_bool($v) ? ($v ? 'true' : 'false') : (string)$v));
                $i = $j;
            } else {
                $out .= $c;
                $i++;
            }
        }
        return $out;
    }

    private static function join(string $base, string $path): string
    {
        if ($path === '') { return $base; }
        if (preg_match('#^https?://#i', $path) === 1) { return $path; }
        return rtrim($base, '/') . '/' . ltrim($path, '/');
    }

    /** @return array<int, array<string,mixed>> */
    private static function rowsOf(mixed $body, string $source): array
    {
        if (is_array($body) && array_is_list($body)) {
            return $body;
        }
        if (is_array($body)) {
            $arrays = array_values(array_filter($body, fn($v) => is_array($v) && array_is_list($v)));
            if (count($arrays) === 1) { return $arrays[0]; }
            if (count($arrays) === 0) {
                throw new \UnexpectedValueException('source "' . $source . '": REST response is a JSON object with no array property');
            }
            throw new \UnexpectedValueException('source "' . $source . '": REST response is a JSON object with more than one array property; return the array directly or narrow it to one');
        }
        throw new \UnexpectedValueException('source "' . $source . '": REST response is not a JSON array');
    }

    /**
     * @param array<string,mixed> $ds
     * @param array<string,mixed> $params
     * @return array<int, array<string,mixed>>
     */
    public function __invoke(array $ds, array $params): array
    {
        $name = (string)($ds['name'] ?? '');
        if (($ds['type'] ?? '') !== 'rest') {
            throw new \InvalidArgumentException('RestProvider handles only "rest" sources, not "' . ($ds['type'] ?? '') . '" (source "' . $name . '")');
        }
        $key = ($ds['connection'] ?? '') !== '' ? (string)$ds['connection'] : (string)array_key_first($this->connections);
        if (!array_key_exists($key, $this->connections)) {
            throw new \InvalidArgumentException('connection "' . $key . '" is not registered (source "' . $name . '"); registered: ' . implode(', ', array_keys($this->connections)));
        }
        $query = (string)($ds['query'] ?? '');
        if ($query === '') {
            throw new \InvalidArgumentException('source "' . $name . '" has no query');
        }
        $path = self::substitute($query, $params);
        $conn = $this->connections[$key];
        if (is_callable($conn)) {
            $body = $conn($path, $params);
        } else {
            $url = self::join((string)$conn, $path);
            $context = stream_context_create(['http' => ['method' => 'GET', 'ignore_errors' => true, 'timeout' => 60]]);
            $text = @file_get_contents($url, false, $context);
            $status = 0;
            foreach ($http_response_header ?? [] as $h) {
                if (preg_match('#^HTTP/\S+\s+(\d+)#', $h, $m) === 1) { $status = (int)$m[1]; }
            }
            if ($text === false) {
                throw new \RuntimeException('GET ' . $url . ': request failed');
            }
            if ($status < 200 || $status >= 300) {
                throw new \RuntimeException('GET ' . $url . ': HTTP ' . $status);
            }
            $body = json_decode($text, true);
            if (json_last_error() !== JSON_ERROR_NONE) {
                throw new \RuntimeException('GET ' . $url . ': bad JSON body');
            }
        }
        return self::rowsOf($body, $name);
    }
}
