<?php

namespace App\Support\Integrations\GoogleCalendar;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Http;

/**
 * Adaptateur HTTP OAuth 2.0 Google officiel (mode `live`) : flux Authorization Code + PKCE (S256),
 * récupération du profil email et de la liste des agendas modifiables, rafraîchissement de jeton
 * (`refresh_token`) et révocation lors de la déconnexion.
 */
final class HttpGoogleOAuthClient implements GoogleOAuthClientInterface
{
    private const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

    private const TOKEN_URL = 'https://oauth2.googleapis.com/token';

    private const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

    private const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';

    private const CALENDAR_LIST_URL = 'https://www.googleapis.com/calendar/v3/users/me/calendarList';

    /** @var list<string> */
    private const SCOPES = [
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/userinfo.profile',
    ];

    public function isConfigured(): bool
    {
        return $this->clientId() !== '' && $this->clientSecret() !== '';
    }

    public function redirectUri(): string
    {
        $explicit = config('eeo.integrations.google.redirect_uri');
        if (is_string($explicit) && trim($explicit) !== '') {
            return trim($explicit);
        }

        $appUrl = rtrim((string) config('app.url', ''), '/');

        return $appUrl.'/api/v1/integrations/google/oauth/callback';
    }

    public function buildAuthorizationUrl(string $state, string $codeChallenge): string
    {
        $query = http_build_query([
            'client_id' => $this->clientId(),
            'redirect_uri' => $this->redirectUri(),
            'response_type' => 'code',
            'scope' => implode(' ', self::SCOPES),
            'access_type' => 'offline',
            'prompt' => 'consent',
            'include_granted_scopes' => 'true',
            'state' => $state,
            'code_challenge' => $codeChallenge,
            'code_challenge_method' => 'S256',
        ], '', '&', PHP_QUERY_RFC3986);

        return self::AUTH_URL.'?'.$query;
    }

    public function exchangeCode(string $code, string $codeVerifier): array
    {
        if (! $this->isConfigured()) {
            return $this->failedExchange('GOOGLE_OAUTH_NOT_CONFIGURED');
        }

        try {
            $tokenResponse = Http::asForm()
                ->acceptJson()
                ->timeout($this->timeoutSeconds())
                ->post(self::TOKEN_URL, [
                    'grant_type' => 'authorization_code',
                    'code' => $code,
                    'client_id' => $this->clientId(),
                    'client_secret' => $this->clientSecret(),
                    'redirect_uri' => $this->redirectUri(),
                    'code_verifier' => $codeVerifier,
                ]);
        } catch (ConnectionException) {
            return $this->failedExchange('GOOGLE_TIMEOUT');
        }

        if (! $tokenResponse->successful()) {
            /** @var array<string, mixed> $errJson */
            $errJson = is_array($tokenResponse->json()) ? $tokenResponse->json() : [];
            $oauthErr = is_string($errJson['error'] ?? null) ? strtoupper($errJson['error']) : null;

            return $this->failedExchange(
                $oauthErr !== null ? 'GOOGLE_OAUTH_'.$oauthErr : 'GOOGLE_TOKEN_HTTP_'.$tokenResponse->status(),
            );
        }

        /** @var array<string, mixed> $tokenJson */
        $tokenJson = is_array($tokenResponse->json()) ? $tokenResponse->json() : [];
        $accessToken = is_string($tokenJson['access_token'] ?? null) ? trim($tokenJson['access_token']) : '';
        if ($accessToken === '') {
            return $this->failedExchange('GOOGLE_MISSING_ACCESS_TOKEN');
        }

        $refreshToken = is_string($tokenJson['refresh_token'] ?? null) && trim($tokenJson['refresh_token']) !== ''
            ? trim($tokenJson['refresh_token'])
            : null;
        $expiresIn = is_numeric($tokenJson['expires_in'] ?? null) ? max(60, (int) $tokenJson['expires_in']) : 3600;
        $scope = is_string($tokenJson['scope'] ?? null) ? trim($tokenJson['scope']) : null;

        [$email, $name] = $this->fetchUserInfo($accessToken);
        $calendars = $this->fetchWritableCalendars($accessToken);

        if ($email === null) {
            foreach ($calendars as $calendar) {
                if ($calendar['primary'] && str_contains($calendar['id'], '@')) {
                    $email = $calendar['id'];
                    break;
                }
            }
        }

        return [
            'ok' => true,
            'error_code' => null,
            'access_token' => $accessToken,
            'refresh_token' => $refreshToken,
            'expires_in' => $expiresIn,
            'scope' => $scope,
            'email' => $email,
            'name' => $name,
            'calendars' => $calendars,
        ];
    }

    public function refreshAccessToken(string $refreshToken): array
    {
        if (! $this->isConfigured()) {
            return $this->failedRefresh('GOOGLE_OAUTH_NOT_CONFIGURED');
        }

        try {
            $response = Http::asForm()
                ->acceptJson()
                ->timeout($this->timeoutSeconds())
                ->post(self::TOKEN_URL, [
                    'grant_type' => 'refresh_token',
                    'refresh_token' => $refreshToken,
                    'client_id' => $this->clientId(),
                    'client_secret' => $this->clientSecret(),
                ]);
        } catch (ConnectionException) {
            return $this->failedRefresh('GOOGLE_TIMEOUT');
        }

        if (! $response->successful()) {
            /** @var array<string, mixed> $errJson */
            $errJson = is_array($response->json()) ? $response->json() : [];
            $error = is_string($errJson['error'] ?? null) ? strtolower($errJson['error']) : '';
            if ($error === 'invalid_grant') {
                return $this->failedRefresh('GOOGLE_TOKEN_EXPIRED');
            }

            return $this->failedRefresh('GOOGLE_REFRESH_HTTP_'.$response->status());
        }

        /** @var array<string, mixed> $json */
        $json = is_array($response->json()) ? $response->json() : [];
        $accessToken = is_string($json['access_token'] ?? null) ? trim($json['access_token']) : '';
        if ($accessToken === '') {
            return $this->failedRefresh('GOOGLE_MISSING_ACCESS_TOKEN');
        }

        $rotatedRefresh = is_string($json['refresh_token'] ?? null) && trim($json['refresh_token']) !== ''
            ? trim($json['refresh_token'])
            : null;
        $expiresIn = is_numeric($json['expires_in'] ?? null) ? max(60, (int) $json['expires_in']) : 3600;

        return [
            'ok' => true,
            'error_code' => null,
            'access_token' => $accessToken,
            'refresh_token' => $rotatedRefresh,
            'expires_in' => $expiresIn,
        ];
    }

    public function revokeToken(string $token): bool
    {
        if (trim($token) === '') {
            return false;
        }

        try {
            $response = Http::asForm()
                ->timeout($this->timeoutSeconds())
                ->post(self::REVOKE_URL, ['token' => $token]);

            return $response->successful();
        } catch (ConnectionException) {
            return false;
        }
    }

    /**
     * @return array{0: string|null, 1: string|null}
     */
    private function fetchUserInfo(string $accessToken): array
    {
        try {
            $response = Http::withToken($accessToken)
                ->acceptJson()
                ->timeout($this->timeoutSeconds())
                ->get(self::USERINFO_URL);
        } catch (ConnectionException) {
            return [null, null];
        }

        if (! $response->successful()) {
            return [null, null];
        }

        /** @var array<string, mixed> $json */
        $json = is_array($response->json()) ? $response->json() : [];
        $email = is_string($json['email'] ?? null) && trim($json['email']) !== '' ? trim($json['email']) : null;
        $name = is_string($json['name'] ?? null) && trim($json['name']) !== '' ? trim($json['name']) : null;

        return [$email, $name];
    }

    /**
     * @return list<array{id: string, summary: string, primary: bool}>
     */
    private function fetchWritableCalendars(string $accessToken): array
    {
        $fallback = [['id' => 'primary', 'summary' => 'Agenda principal', 'primary' => true]];

        try {
            $response = Http::withToken($accessToken)
                ->acceptJson()
                ->timeout($this->timeoutSeconds())
                ->get(self::CALENDAR_LIST_URL, ['minAccessRole' => 'writer']);
        } catch (ConnectionException) {
            return $fallback;
        }

        if (! $response->successful()) {
            return $fallback;
        }

        /** @var array<string, mixed> $json */
        $json = is_array($response->json()) ? $response->json() : [];
        $items = is_array($json['items'] ?? null) ? $json['items'] : [];
        $calendars = [];

        foreach ($items as $item) {
            if (! is_array($item) || ! is_string($item['id'] ?? null) || trim($item['id']) === '') {
                continue;
            }
            $isPrimary = (bool) ($item['primary'] ?? false);
            $summary = is_string($item['summary'] ?? null) && trim($item['summary']) !== ''
                ? trim($item['summary'])
                : ($isPrimary ? 'Agenda principal' : trim($item['id']));

            $calendars[] = [
                'id' => $isPrimary ? 'primary' : trim($item['id']),
                'summary' => $isPrimary ? 'Agenda principal ('.$summary.')' : $summary,
                'primary' => $isPrimary,
            ];
        }

        if ($calendars === []) {
            return $fallback;
        }

        usort($calendars, static fn (array $a, array $b): int => ($b['primary'] <=> $a['primary']) ?: strcmp($a['summary'], $b['summary']));

        return array_slice($calendars, 0, 25);
    }

    /**
     * @return array{
     *     ok: bool,
     *     error_code: string|null,
     *     access_token: string|null,
     *     refresh_token: string|null,
     *     expires_in: int|null,
     *     scope: string|null,
     *     email: string|null,
     *     name: string|null,
     *     calendars: list<array{id: string, summary: string, primary: bool}>
     * }
     */
    private function failedExchange(string $code): array
    {
        return [
            'ok' => false,
            'error_code' => $code,
            'access_token' => null,
            'refresh_token' => null,
            'expires_in' => null,
            'scope' => null,
            'email' => null,
            'name' => null,
            'calendars' => [],
        ];
    }

    /**
     * @return array{
     *     ok: bool,
     *     error_code: string|null,
     *     access_token: string|null,
     *     refresh_token: string|null,
     *     expires_in: int|null
     * }
     */
    private function failedRefresh(string $code): array
    {
        return [
            'ok' => false,
            'error_code' => $code,
            'access_token' => null,
            'refresh_token' => null,
            'expires_in' => null,
        ];
    }

    private function clientId(): string
    {
        $raw = config('eeo.integrations.google.client_id', '');

        return is_string($raw) ? trim($raw) : '';
    }

    private function clientSecret(): string
    {
        $raw = config('eeo.integrations.google.client_secret', '');

        return is_string($raw) ? trim($raw) : '';
    }

    private function timeoutSeconds(): int
    {
        $seconds = (int) config('eeo.integrations.timeout_seconds', 10);

        return max(1, min(30, $seconds));
    }
}
