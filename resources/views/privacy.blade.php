<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#231f20">
    <title>Politique de confidentialité — Eagle’s Eye Optics</title>
    <link rel="icon" type="image/svg+xml" href="/icons/favicon.svg">
    <link rel="stylesheet" href="/privacy.css">
</head>
<body>
    <div class="privacy-shell">
        <header class="privacy-header">
            <div class="privacy-brand">
                <img src="/icons/favicon.svg" alt="Eagle’s Eye Optics" width="44" height="44" class="privacy-logo">
                <div>
                    <p class="privacy-brand-title">Eagle’s Eye Optics</p>
                    <p class="privacy-brand-sub">Application de gestion de cabinet d’optique (app-eagleseye.com)</p>
                </div>
            </div>
            <a href="/" class="privacy-back-link">Accéder à l’application</a>
        </header>

        <main class="privacy-card">
            <span class="privacy-badge">Politique de confidentialité · Privacy Policy</span>
            <h1>Politique de confidentialité — Eagle’s Eye Optics</h1>
            <p class="privacy-meta">
                Dernière mise à jour : 2 décembre 2026 · Domaine officiel : <code>app-eagleseye.com</code>
            </p>

            <p>
                La présente politique explique comment l’application privée <strong>Eagle’s Eye Optics</strong>
                (accessible sur <code>app-eagleseye.com</code>) collecte, utilise, protège et supprime les données
                personnelles, y compris les données issues des API Google lorsque le personnel autorisé du cabinet
                active volontairement la synchronisation avec <strong>Google Agenda (Google Calendar)</strong>.
            </p>

            <section class="privacy-section" aria-labelledby="sec-editeur">
                <h2 id="sec-editeur">1. Responsable du traitement et contact</h2>
                <p>
                    L’application <strong>Eagle’s Eye Optics</strong> est un outil professionnel réservé au personnel
                    habilité du cabinet d’optique Eagle’s Eye Optics pour la gestion des patients, des rendez-vous,
                    des examens optométriques, de la facturation et du stock.
                </p>
                <p>
                    Pour toute question relative à la confidentialité, à l’exercice de vos droits ou à la suppression
                    de données, contactez le support à l’adresse :
                    <a href="mailto:peghstartup.assistance@gmail.com">peghstartup.assistance@gmail.com</a>.
                </p>
            </section>

            <section class="privacy-section" aria-labelledby="sec-donnees-cabinet">
                <h2 id="sec-donnees-cabinet">2. Données traitées dans l’application</h2>
                <ul>
                    <li><strong>Comptes du personnel</strong> : identifiant nominatif, nom d’affichage, rôle, permissions et journaux d’audit.</li>
                    <li><strong>Gestion administrative et agenda</strong> : coordonnées des patients/clients, rendez-vous, prestations, disponibilités et facturation.</li>
                    <li><strong>Dossiers cliniques</strong> : mesures d’acuité visuelle, réfraction, prescriptions et conclusions médicales, accessibles uniquement aux comptes disposant des autorisations cliniques requises.</li>
                </ul>
            </section>

            <section class="privacy-section" aria-labelledby="sec-google">
                <h2 id="sec-google">3. Utilisation des données Google (Google Calendar API &amp; OAuth 2.0)</h2>
                <p>
                    La connexion à Google Agenda est <strong>strictement facultative</strong> et déclenchée uniquement
                    lorsqu’un membre autorisé du cabinet clique sur <em>« Connecter Google Agenda »</em> et consent
                    explicitement sur l’écran d’autorisation Google.
                </p>
                <ul>
                    <li>
                        <strong>Autorisations (scopes) demandées</strong> :
                        <code>userinfo.email</code>, <code>userinfo.profile</code>,
                        <code>calendar.readonly</code> et <code>calendar.events</code>.
                    </li>
                    <li>
                        <strong>Finalité exclusive</strong> : identifier le compte Google connecté, afficher la liste
                        des agendas modifiables afin de choisir l’agenda cible, créer/mettre à jour/supprimer les
                        événements correspondant aux rendez-vous du cabinet, et importer les plages horaires occupées
                        de Google Agenda pour empêcher les doubles réservations.
                    </li>
                </ul>

                <div class="privacy-callout">
                    <strong>Strict isolement des données médicales :</strong> aucune donnée clinique (diagnostic,
                    acuité visuelle, réfraction, ordonnance, antécédents ou notes médicales) n’est jamais envoyée à
                    Google Agenda. Seuls l’horaire du rendez-vous, le libellé générique de la prestation et une
                    référence technique de rendez-vous sont synchronisés.
                </div>

                <div class="privacy-callout">
                    <strong>Conformité Google API Services User Data Policy (Limited Use) :</strong>
                    l’utilisation et le transfert vers toute autre application des informations reçues des API Google
                    par Eagle’s Eye Optics respectent intégralement la politique relative aux données utilisateur des
                    services API Google (<em>Google API Services User Data Policy</em>), y compris les exigences
                    d’utilisation limitée (<em>Limited Use requirements</em>). Les données Google ne sont jamais
                    vendues, louées, utilisées à des fins publicitaires, ni exploitées pour entraîner des modèles
                    d’intelligence artificielle ou d’apprentissage automatique.
                </div>
            </section>

            <section class="privacy-section" aria-labelledby="sec-securite">
                <h2 id="sec-securite">4. Stockage, sécurité et conservation</h2>
                <ul>
                    <li>Toutes les communications entre votre navigateur, le serveur de l’application et les API Google sont chiffrées via <strong>HTTPS/TLS</strong>.</li>
                    <li>Les jetons OAuth Google (<code>access_token</code> et <code>refresh_token</code>) et les jetons de synchronisation sont stockés exclusivement côté serveur, <strong>chiffrés au repos par libsodium (XSalsa20-Poly1305)</strong>, et ne sont jamais exposés dans le navigateur ni dans les journaux applicatifs.</li>
                    <li>Les jetons Google sont conservés uniquement tant que la synchronisation est active, puis immédiatement détruits dès la déconnexion.</li>
                </ul>
            </section>

            <section class="privacy-section" aria-labelledby="sec-revocation">
                <h2 id="sec-revocation">5. Révocation de l’accès et suppression des données</h2>
                <ul>
                    <li>
                        <strong>Déconnexion en un clic dans l’application</strong> : dans l’écran <em>Agenda</em>,
                        cliquer sur <em>« Déconnecter »</em> révoque immédiatement le jeton auprès de Google, supprime
                        les identifiants chiffrés de la base de données et arrête toute synchronisation (tout en
                        conservant les rendez-vous déjà enregistrés dans le cabinet).
                    </li>
                    <li>
                        <strong>Révocation depuis votre compte Google</strong> : vous pouvez retirer l’accès à
                        <em>Eagle’s Eye Optics</em> à tout moment dans les paramètres de sécurité de votre compte
                        Google (<code>myaccount.google.com/permissions</code>).
                    </li>
                    <li>
                        <strong>Demande de suppression ou d’exercice de droits</strong> : écrivez à
                        <a href="mailto:peghstartup.assistance@gmail.com">peghstartup.assistance@gmail.com</a>.
                    </li>
                </ul>
            </section>

            <section class="privacy-section" lang="en" aria-labelledby="sec-english">
                <h2 id="sec-english">6. English Summary — Google API Data Disclosure</h2>
                <p>
                    <strong>Eagle’s Eye Optics</strong> (<code>app-eagleseye.com</code>) is a private optical clinic
                    management application. When an authorized clinic staff member chooses to connect their Google
                    account, the app requests read/write access to Google Calendar events
                    (<code>calendar.readonly</code>, <code>calendar.events</code>) and basic account identity
                    (<code>userinfo.email</code>, <code>userinfo.profile</code>) solely to synchronize appointment
                    time slots between the clinic schedule and the user’s chosen Google Calendar, and to import busy
                    periods to prevent double bookings.
                </p>
                <p>
                    No medical, diagnostic, refraction, or prescription data is ever transmitted to Google Calendar.
                    OAuth tokens are encrypted at rest on the server using libsodium (XSalsa20-Poly1305) and are
                    revoked and permanently erased immediately when the user clicks <em>Disconnect</em> inside the
                    application.
                </p>
                <p>
                    Eagle’s Eye Optics’s use and transfer to any other app of information received from Google APIs
                    will adhere to the <strong>Google API Services User Data Policy</strong>, including the
                    <strong>Limited Use</strong> requirements (documented at
                    <code>developers.google.com/terms/api-services-user-data-policy</code>). Google user data is
                    never sold, shared with third parties for advertising, or used to train AI/ML models.
                </p>
                <p>
                    Privacy inquiries and deletion requests:
                    <a href="mailto:peghstartup.assistance@gmail.com">peghstartup.assistance@gmail.com</a>.
                </p>
            </section>
        </main>

        <footer class="privacy-footer">
            Eagle’s Eye Optics · <a href="/confidentialite">Politique de confidentialité</a> ·
            <a href="/conditions-utilisation">Conditions d’utilisation</a>
        </footer>
    </div>
</body>
</html>
