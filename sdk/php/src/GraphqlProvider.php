<?php
declare(strict_types=1);

namespace ReportDesigner;

/**
 * Ready-made data source for `graphql` sources: a POST of `{"query": ..., "variables": ...}` to a GraphQL
 * endpoint (stdlib only, via `file_get_contents`/streams — no ext-curl required).
 *
 *   $gql = new GraphqlProvider(['main' => 'https://api.example.com/graphql']);
 *   $engine = new ReportEngine($gql);
 *
 * The report's `connection` names a registry entry (empty -> the first one). `query` is the GraphQL query
 * text itself (not a URL). Report parameters are sent as GraphQL `variables`, matched by name — the query
 * declares which ones it wants (`query($Region: String) { ... }`); parameters the query doesn't reference
 * are simply ignored by the server. The response must be `{"data": {...}}` with no (or an empty) top-level
 * `errors` array; `data` must have exactly one field (the query's result), which must be an array, or an
 * object with exactly one array-valued property (one level deep, for Relay-style
 * `{"people": {"nodes": [...]}}` wrappers).
 *
 * A connection may instead be a callable `(array $body): array` for full control (auth headers, a mock in
 * tests, ...); `$body` is `['query' => ..., 'variables' => ...]` and the callable must return the decoded
 * JSON response.
 */
final class GraphqlProvider
{
    /** @var array<string, string|callable(array<string,mixed>):array<string,mixed>> */
    private array $connections;

    /** @param array<string, string|callable> $connections */
    public function __construct(array $connections)
    {
        if ($connections === []) {
            throw new \InvalidArgumentException('GraphqlProvider needs at least one connection');
        }
        $this->connections = $connections;
    }

    /** @return array<int, array<string,mixed>> */
    private static function unwrapRows(mixed $value, string $source): array
    {
        if (is_array($value) && array_is_list($value)) {
            return $value;
        }
        if (is_array($value)) {
            $arrays = array_values(array_filter($value, fn($v) => is_array($v) && array_is_list($v)));
            if (count($arrays) === 1) { return $arrays[0]; }
            if (count($arrays) === 0) {
                throw new \UnexpectedValueException('source "' . $source . '": GraphQL query result has no array property');
            }
            throw new \UnexpectedValueException('source "' . $source . '": GraphQL query result has more than one array property; narrow the query to one list field');
        }
        throw new \UnexpectedValueException('source "' . $source . '": GraphQL query result is not a list');
    }

    /** @return array<int, array<string,mixed>> */
    private static function dataOf(mixed $body, string $source): array
    {
        if (!is_array($body) || array_is_list($body)) {
            throw new \UnexpectedValueException('source "' . $source . '": GraphQL response is not a JSON object');
        }
        $errors = $body['errors'] ?? null;
        if (is_array($errors) && array_is_list($errors) && count($errors) > 0) {
            $first = (is_array($errors[0]) ? ($errors[0]['message'] ?? null) : null) ?? '(no message)';
            throw new \UnexpectedValueException('source "' . $source . '": GraphQL errors (' . count($errors) . '): ' . $first);
        }
        if (!array_key_exists('data', $body)) {
            throw new \UnexpectedValueException('source "' . $source . '": GraphQL response has no "data"');
        }
        $data = $body['data'];
        if ($data === null) {
            throw new \UnexpectedValueException('source "' . $source . '": GraphQL response\'s "data" is null');
        }
        if (!is_array($data) || array_is_list($data)) {
            throw new \UnexpectedValueException('source "' . $source . '": GraphQL response\'s "data" is not a JSON object');
        }
        if (count($data) !== 1) {
            throw new \UnexpectedValueException('source "' . $source . '": GraphQL response\'s "data" must have exactly one field (the query\'s result), has ' . count($data));
        }
        return self::unwrapRows(array_values($data)[0], $source);
    }

    /**
     * @param array<string,mixed> $ds
     * @param array<string,mixed> $params
     * @return array<int, array<string,mixed>>
     */
    public function __invoke(array $ds, array $params): array
    {
        $name = (string)($ds['name'] ?? '');
        if (($ds['type'] ?? '') !== 'graphql') {
            throw new \InvalidArgumentException('GraphqlProvider handles only "graphql" sources, not "' . ($ds['type'] ?? '') . '" (source "' . $name . '")');
        }
        $key = ($ds['connection'] ?? '') !== '' ? (string)$ds['connection'] : (string)array_key_first($this->connections);
        if (!array_key_exists($key, $this->connections)) {
            throw new \InvalidArgumentException('connection "' . $key . '" is not registered (source "' . $name . '"); registered: ' . implode(', ', array_keys($this->connections)));
        }
        $query = (string)($ds['query'] ?? '');
        if ($query === '') {
            throw new \InvalidArgumentException('source "' . $name . '" has no query');
        }
        $requestBody = ['query' => $query, 'variables' => $params];
        $conn = $this->connections[$key];
        if (is_callable($conn)) {
            $response = $conn($requestBody);
        } else {
            $url = (string)$conn;
            $payload = json_encode($requestBody);
            $context = stream_context_create(['http' => [
                'method' => 'POST',
                'header' => "Content-Type: application/json\r\n",
                'content' => $payload,
                'ignore_errors' => true,
                'timeout' => 60,
            ]]);
            $text = @file_get_contents($url, false, $context);
            $status = 0;
            foreach ($http_response_header ?? [] as $h) {
                if (preg_match('#^HTTP/\S+\s+(\d+)#', $h, $m) === 1) { $status = (int)$m[1]; }
            }
            if ($text === false) {
                throw new \RuntimeException('POST ' . $url . ': request failed');
            }
            if ($status < 200 || $status >= 300) {
                throw new \RuntimeException('POST ' . $url . ': HTTP ' . $status);
            }
            $response = json_decode($text, true);
            if (json_last_error() !== JSON_ERROR_NONE) {
                throw new \RuntimeException('POST ' . $url . ': bad JSON body');
            }
        }
        return self::dataOf($response, $name);
    }
}
