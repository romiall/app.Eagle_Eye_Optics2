<?php

namespace App\Support\Integrations\GoogleCalendar;

/**
 * Contrat OAuth 2.0 Google Agenda (code d'autorisation avec PKCE, échange de jetons,
 * rafraîchissement automatique et révocation). Toute communication réseau sortante reste
 * confinée sous `app/Support/Integrations/*`.
 */
interface GoogleOAuthClientInterface
{
    public function isConfigured(): bool;

    public function redirectUri(): string;

    public function buildAuthorizationUrl(string $state, string $codeChallenge): string;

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
    public function exchangeCode(string $code, string $codeVerifier): array;

    /**
     * @return array{
     *     ok: bool,
     *     error_code: string|null,
     *     access_token: string|null,
     *     refresh_token: string|null,
     *     expires_in: int|null
     * }
     */
    public function refreshAccessToken(string $refreshToken): array;

    public function revokeToken(string $token): bool;
}
