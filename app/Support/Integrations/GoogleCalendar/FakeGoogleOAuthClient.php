<?php

namespace App\Support\Integrations\GoogleCalendar;

/**
 * Adaptateur OAuth 2.0 Google déterministe en mémoire pour le mode `fake` (`EEO_INTEGRATIONS_MODE=fake`).
 * Aucun appel réseau sortant : permet de tester et démontrer la connexion Google Agenda en 1 clic
 * localement et dans la suite de tests.
 */
final class FakeGoogleOAuthClient implements GoogleOAuthClientInterface
{
    private string $email = 'cabinet.optique@gmail.com';

    private string $name = 'Cabinet Eagle Eye';

    /** @var list<array{id: string, summary: string, primary: bool}> */
    private array $calendars = [
        ['id' => 'primary', 'summary' => 'Agenda principal (cabinet.optique@gmail.com)', 'primary' => true],
        ['id' => 'cabinet-rdv@group.calendar.google.com', 'summary' => 'Rendez-vous Cabinet', 'primary' => false],
    ];

    private ?string $forcedExchangeError = null;

    private ?string $forcedRefreshError = null;

    /** @var list<string> */
    private array $revokedTokens = [];

    private int $refreshCount = 0;

    public function reset(): void
    {
        $this->email = 'cabinet.optique@gmail.com';
        $this->name = 'Cabinet Eagle Eye';
        $this->calendars = [
            ['id' => 'primary', 'summary' => 'Agenda principal (cabinet.optique@gmail.com)', 'primary' => true],
            ['id' => 'cabinet-rdv@group.calendar.google.com', 'summary' => 'Rendez-vous Cabinet', 'primary' => false],
        ];
        $this->forcedExchangeError = null;
        $this->forcedRefreshError = null;
        $this->revokedTokens = [];
        $this->refreshCount = 0;
    }

    /**
     * @param  list<array{id: string, summary: string, primary: bool}>|null  $calendars
     */
    public function setFakeProfile(string $email, string $name = 'Compte Google Test', ?array $calendars = null): void
    {
        $this->email = $email;
        $this->name = $name;
        if ($calendars !== null) {
            $this->calendars = $calendars;
        }
    }

    public function failNextExchange(string $errorCode = 'GOOGLE_OAUTH_INVALID_GRANT'): void
    {
        $this->forcedExchangeError = $errorCode;
    }

    public function failNextRefresh(string $errorCode = 'GOOGLE_TOKEN_EXPIRED'): void
    {
        $this->forcedRefreshError = $errorCode;
    }

    /**
     * @return list<string>
     */
    public function revokedTokens(): array
    {
        return $this->revokedTokens;
    }

    public function refreshCount(): int
    {
        return $this->refreshCount;
    }

    public function isConfigured(): bool
    {
        return true;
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
            'code' => 'fake-google-oauth-code',
            'state' => $state,
        ], '', '&', PHP_QUERY_RFC3986);

        return '/api/v1/integrations/google/oauth/callback?'.$query;
    }

    public function exchangeCode(string $code, string $codeVerifier): array
    {
        if ($this->forcedExchangeError !== null) {
            $error = $this->forcedExchangeError;
            $this->forcedExchangeError = null;

            return [
                'ok' => false,
                'error_code' => $error,
                'access_token' => null,
                'refresh_token' => null,
                'expires_in' => null,
                'scope' => null,
                'email' => null,
                'name' => null,
                'calendars' => [],
            ];
        }

        return [
            'ok' => true,
            'error_code' => null,
            'access_token' => 'fake-google-access-'.substr(sha1($code.':'.$codeVerifier), 0, 12),
            'refresh_token' => 'fake-google-refresh-'.substr(sha1($this->email), 0, 12),
            'expires_in' => 3600,
            'scope' => 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/userinfo.email',
            'email' => $this->email,
            'name' => $this->name,
            'calendars' => $this->calendars,
        ];
    }

    public function refreshAccessToken(string $refreshToken): array
    {
        $this->refreshCount++;
        if ($this->forcedRefreshError !== null) {
            $error = $this->forcedRefreshError;
            $this->forcedRefreshError = null;

            return [
                'ok' => false,
                'error_code' => $error,
                'access_token' => null,
                'refresh_token' => null,
                'expires_in' => null,
            ];
        }

        return [
            'ok' => true,
            'error_code' => null,
            'access_token' => 'fake-google-refreshed-'.$this->refreshCount.'-'.substr(sha1($refreshToken), 0, 8),
            'refresh_token' => null,
            'expires_in' => 3600,
        ];
    }

    public function revokeToken(string $token): bool
    {
        if (trim($token) !== '') {
            $this->revokedTokens[] = $token;
        }

        return true;
    }
}
