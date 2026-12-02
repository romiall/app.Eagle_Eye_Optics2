<?php

namespace App\Support\Integrations\GoogleCalendar;

use App\Domain\Shared\BusinessError;
use Illuminate\Contracts\Container\Container;

/**
 * Résout le client OAuth 2.0 Google selon `eeo.integrations.mode` (`fake` vs `live`).
 */
final class GoogleOAuthClientFactory
{
    public function __construct(private readonly Container $container) {}

    public function make(): GoogleOAuthClientInterface
    {
        $mode = strtolower(trim((string) config('eeo.integrations.mode', 'fake')));

        if ($mode === 'fake') {
            if (! $this->container->bound(FakeGoogleOAuthClient::class)) {
                $this->container->instance(FakeGoogleOAuthClient::class, new FakeGoogleOAuthClient);
            }

            /** @var FakeGoogleOAuthClient $fake */
            $fake = $this->container->make(FakeGoogleOAuthClient::class);

            return $fake;
        }

        if ($mode === 'disabled') {
            throw new BusinessError(
                'DEPENDENCY_UNAVAILABLE',
                'Les intégrations externes sont désactivées.',
                503,
            );
        }

        return $this->container->make(HttpGoogleOAuthClient::class);
    }
}
