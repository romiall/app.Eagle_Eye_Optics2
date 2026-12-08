@php
    $origin = rtrim((string) config('app.url', 'https://app-eagleseye.com'), '/');
    $pageUrl = $origin.'/formation';
    $videoUrl = $origin.'/guide/formation_eagles_eye_optics.mp4';
    $posterUrl = $origin.'/guide/poster_formation.jpg';
    $pageTitle = 'Formation vidéo — Eagle’s Eye Optics Medical (22 min 46 s)';
    $pageDesc = 'Démonstration pas à pas : ouverture et clôture de caisse, ventes patients et clients ponctuels, rendez-vous, consultations, stock, inventaire et statistiques.';
    $chapters = [
        ['time' => '00:00', 'sec' => 0, 'label' => 'Intro & journée en 4 étapes'],
        ['time' => '01:40', 'sec' => 100, 'label' => '1. Connexion & Accueil'],
        ['time' => '03:50', 'sec' => 230, 'label' => '2. Caisse (matin → soir)'],
        ['time' => '08:01', 'sec' => 481, 'label' => '3. Patients'],
        ['time' => '09:58', 'sec' => 598, 'label' => '4. Agenda & Rendez-vous'],
        ['time' => '11:19', 'sec' => 679, 'label' => '5. Aujourd’hui & Consultations'],
        ['time' => '12:41', 'sec' => 761, 'label' => '6. Ventes, Factures & Reçus'],
        ['time' => '16:42', 'sec' => 1002, 'label' => '7. Stock & Inventaire'],
        ['time' => '20:51', 'sec' => 1251, 'label' => '8. Statistiques & Finance'],
        ['time' => '21:51', 'sec' => 1311, 'label' => 'Les 5 bons réflexes'],
    ];
@endphp
<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#231f20">
    <title>{{ $pageTitle }}</title>
    <meta name="description" content="{{ $pageDesc }}">
    <link rel="canonical" href="{{ $pageUrl }}">
    <link rel="icon" type="image/svg+xml" href="/icons/favicon.svg">

    <!-- Aperçu enrichi WhatsApp / Open Graph / réseaux sociaux -->
    <meta property="og:site_name" content="Eagle’s Eye Optics Medical">
    <meta property="og:type" content="video.other">
    <meta property="og:locale" content="fr_FR">
    <meta property="og:url" content="{{ $pageUrl }}">
    <meta property="og:title" content="{{ $pageTitle }}">
    <meta property="og:description" content="{{ $pageDesc }}">
    <meta property="og:image" content="{{ $posterUrl }}">
    <meta property="og:image:secure_url" content="{{ $posterUrl }}">
    <meta property="og:image:type" content="image/jpeg">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="Aperçu de la vidéo de formation Eagle’s Eye Optics Medical">
    <meta property="og:video" content="{{ $videoUrl }}">
    <meta property="og:video:url" content="{{ $videoUrl }}">
    <meta property="og:video:secure_url" content="{{ $videoUrl }}">
    <meta property="og:video:type" content="video/mp4">
    <meta property="og:video:width" content="1920">
    <meta property="og:video:height" content="1080">

    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="{{ $pageTitle }}">
    <meta name="twitter:description" content="{{ $pageDesc }}">
    <meta name="twitter:image" content="{{ $posterUrl }}">

    <link rel="stylesheet" href="/guide/formation.css">
    <script src="/guide/formation.js" defer></script>
</head>
<body>
    <div class="formation-shell">
        <header class="formation-header">
            <div class="formation-brand">
                <img src="/icons/favicon.svg" alt="Eagle’s Eye Optics Medical" width="42" height="42" class="formation-logo">
                <div>
                    <p class="formation-brand-title">Eagle’s Eye Optics Medical</p>
                    <p class="formation-brand-sub">Formation vidéo pratique · Accès public</p>
                </div>
            </div>
            <a href="/" class="formation-app-link">Ouvrir l’application</a>
        </header>

        <main class="formation-card">
            <p class="formation-badge">Formation vidéo complète · 22 min 46 s · Full HD 1080p</p>
            <h1>Prendre en main l’application pas à pas</h1>
            <p class="formation-intro">
                Regardez la démonstration commentée directement sur cette page (sur téléphone ou ordinateur,
                sans compte requis), ou cliquez sur un chapitre ci-dessous pour aller droit à l’essentiel.
            </p>

            <div class="formation-player-wrap">
                <video
                    id="training-video"
                    class="formation-video"
                    controls
                    playsinline
                    preload="metadata"
                    poster="/guide/poster_formation.jpg"
                    aria-label="Vidéo de formation complète Eagle’s Eye Optics Medical"
                >
                    <source src="/guide/formation_eagles_eye_optics.mp4" type="video/mp4">
                    Votre navigateur ne lit pas cette vidéo directement.
                    <a href="/guide/formation_eagles_eye_optics.mp4">Ouvrir le fichier vidéo (MP4)</a>.
                </video>
            </div>

            <section class="formation-chapters" aria-labelledby="chapters-title">
                <h2 id="chapters-title">Aller directement à un chapitre</h2>
                <div class="formation-chapter-grid">
                    @foreach ($chapters as $index => $chapter)
                        <button
                            type="button"
                            class="formation-chapter-btn{{ $index === 0 ? ' is-active' : '' }}"
                            data-seek="{{ $chapter['sec'] }}"
                            aria-pressed="{{ $index === 0 ? 'true' : 'false' }}"
                        >
                            <span class="formation-chapter-time">{{ $chapter['time'] }}</span>
                            <span>{{ $chapter['label'] }}</span>
                        </button>
                    @endforeach
                </div>
            </section>

            <div class="formation-actions">
                <a
                    href="/guide/formation_eagles_eye_optics.mp4"
                    class="formation-btn-primary"
                    download="Formation_Eagles_Eye_Optics_Medical.mp4"
                >
                    Télécharger la vidéo (MP4 · 39 Mo)
                </a>
                <a href="/aide" class="formation-btn-secondary">
                    Voir le guide illustré dans l’application
                </a>
            </div>
        </main>

        <footer class="formation-footer">
            Eagle’s Eye Optics Medical · Démonstration réalisée sur des données 100 % fictives.
        </footer>
    </div>
</body>
</html>
