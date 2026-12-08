<?php

namespace Tests\Feature;

use Tests\TestCase;

class PublicTrainingVideoTest extends TestCase
{
    public function test_public_formation_page_serves_open_graph_preview_and_video_without_authentication(): void
    {
        $response = $this->get('/formation');

        $response->assertOk();
        $response->assertHeader('Cache-Control', 'max-age=3600, public');
        $response->assertSee('property="og:title"', false);
        $response->assertSee('property="og:description"', false);
        $response->assertSee('property="og:image"', false);
        $response->assertSee('/guide/poster_formation.jpg', false);
        $response->assertSee('property="og:video"', false);
        $response->assertSee('/guide/formation_eagles_eye_optics.mp4', false);
        $response->assertSee('<video', false);
        $response->assertSee('href="/guide/formation.css"', false);
        $response->assertSee('src="/guide/formation.js"', false);

        // Vérifier l'absence totale de mot interdit dans la page publique.
        $body = mb_strtolower($response->getContent() ?: '');
        foreach (['payé', 'payée', 'soldé', 'soldée', 'acquitté', 'acquittée', 'gratuit', 'gratuite', 'offert', 'offerte'] as $word) {
            $this->assertDoesNotMatchRegularExpression('/\b'.preg_quote($word, '/').'\b/u', $body);
        }
    }
}
