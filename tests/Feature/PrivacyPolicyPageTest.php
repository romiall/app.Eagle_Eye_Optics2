<?php

namespace Tests\Feature;

use Tests\TestCase;

final class PrivacyPolicyPageTest extends TestCase
{
    public function test_public_privacy_policy_pages_are_accessible_without_authentication(): void
    {
        foreach (['/confidentialite', '/privacy-policy'] as $uri) {
            $response = $this->get($uri);

            $response->assertOk();
            $response->assertHeader('Content-Type', 'text/html; charset=utf-8');
            $response->assertSee('Politique de confidentialité — Eagle’s Eye Optics', false);
            $response->assertSee('Google API Services User Data Policy', false);
            $response->assertSee('Limited Use', false);
            $response->assertSee('peghstartup.assistance@gmail.com', false);
            $response->assertSee('/privacy.css', false);
            $response->assertDontSee('<div id="app"></div>', false);
            $this->assertSame([], $response->headers->getCookies());
        }
    }
}
