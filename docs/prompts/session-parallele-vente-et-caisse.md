# Prompt de lancement : session parallèle « Vente claire dans le menu » et « entrées en caisse lisibles »

À coller tel quel dans la session parallèle (dépôt : `C:\xampp\htdocs\Socle_Eagle_Eye_Optics_2026-10-14`).

---

## Contexte

Tu travailles sur **Eagle's Eye Optics Medical** : application privée, en français, d'un cabinet d'optique (Laravel 13 / PHP 8.4, Vue 3 / TypeScript, PWA). Lis d'abord `CLAUDE.md` (règles impératives, pièges connus), puis `docs/implementation/progress.md` (état courant) et les deux dernières migrations `database/migrations/2026_11_18_*` : voir ce qu'elles changent dans les factures émises et les mouvements de caisse. Lis aussi `git log --oneline -20`. **Ne relis pas tout le dépôt** : va droit aux fichiers cités ci-dessous.

La gérante du cabinet a fait deux remarques d'usage :

1. **« Je ne sais pas par où commencer une vente. »** Elle veut une entrée **« Vente »** bien visible dans le menu principal.
2. **« Les entrées en caisse, ce n'est pas très clair. »** Elle veut que ce soit limpide : ce qui entre dans la caisse, ce qui en sort, et où le voir.

## Une autre session s'occupe des DONNÉES : ne pas y toucher

Une session voisine importe le catalogue réel, le stock, les patients, les dépenses et les consultations du cabinet (à partir de fiches Excel). Tu n'y touches pas : ni `app/Console/Commands/*Import*`, ni `tools/import/`, ni les migrations de données, ni le catalogue, ni le stock initial. Dans le catalogue, tu trouveras bientôt de vrais articles (lingettes, sérum physiologique, vitamine B complexe, carnets, montures, boîtiers, collyres hors stock) à 1 000 ou 2 000 ou 5 000 FCFA : le parcours de vente doit marcher avec des articles **stockés** (quantité entière) et **hors stock**.

Dans tes tests, n'utilise que des **données fictives**.

## Ce qu'il faut livrer

### A. Entrée « Vente » dans le menu principal
- Le menu principal est déclaré dans `resources/frontend/app/navigation.ts` (`APP_MODULES`, rendu par `resources/frontend/app/App.vue`, icônes dans `navigationIcons.ts`). Aujourd'hui : « Ventes et caisse » (`/ventes`, accueil du module) et « Dépenses » (`/ventes/depenses`).
- Ajoute une entrée **« Vente »** (libellé court, en tête du groupe argent, visible avec les droits qui permettent de vendre : `invoice.create`, `exam_fee.collect`, `payment.collect`) qui mène **directement à la création d'une vente** (route `facture-nouvelle`), sans passer par l'accueil du module.
- Sur téléphone, pense au raccourci de la barre du bas (`mobileShortcut`) et à la marge `scroll-padding-bottom` (voir `CLAUDE.md`, « Usage sur téléphone »).
- Une entrée n'apparaît que si elle est livrée, autorisée et que son module est ouvert (`visibleEntries`) : garde cette logique, et ajoute le test Vitest correspondant.

### B. Un parcours de vente qui se comprend seul
- Relis `pages/sales/InvoiceCreatePage.vue`, `InvoiceEditor.vue`, `PaymentForm.vue`, `SalesHomePage.vue`. Fais en sorte qu'un employé qui ouvre « Vente » comprenne en un coup d'œil les étapes : **1. Qui achète** (patient existant ou nouveau, jamais un client sans dossier) **2. Quoi** (articles du catalogue, quantité, prix) **3. Combien est encaissé maintenant et par quel mode** (espèces, Mobile Money, virement, chèque) **4. Reçu**.
- Dans l'accueil « Ventes et caisse », mets l'action de vente en **première position** et regroupe le reste par intention (Vendre, Encaisser un reste, Caisse, Catalogue et stock). Garde tous les écrans existants accessibles.
- Les montants restent des entiers FCFA, formatés comme partout (`pages/sales/format.ts`). Une vente qui n'est pas entièrement encaissée montre clairement le **reste à encaisser**.
- Ne change ni les règles de calcul, ni la numérotation, ni les pièces figées (factures, reçus, avoirs) : c'est un travail de **clarté d'usage**, pas de règle financière.

### C. Entrées en caisse lisibles
- Aujourd'hui trois libellés différents désignent des notions voisines : « Entrée motivée » (`pages/cash/Expenses.vue`), « Entrée d'espèces en caisse » (`domain/cash/movements.ts`), « Entrée autorisée » (`domain/billing/cashReport.ts`), et l'argent des ventes s'appelle « encaissements ». Unifie le vocabulaire et sépare nettement :
  - **Entrées** : ventes encaissées (par mode) + entrées d'espèces hors vente (avec motif) ;
  - **Sorties** : dépenses, sorties d'espèces hors vente, remboursements.
- Sur l'écran de la caisse (`CashSessionPage.vue`, `CashDayPage.vue`, `CashSessionJournal.vue`) : un bloc de lecture **« Entrées »** et un bloc **« Sorties »**, avec le total de chacun, puis les **espèces attendues dans le tiroir**. Un employé doit pouvoir répondre sans aide à : « Combien est entré aujourd'hui ? Par quel mode ? D'où vient cet argent ? »
- Les libellés doivent dire en une phrase ce que fait chaque bouton (ex. « Enregistrer une entrée d'espèces hors vente »).
- Mots à éviter dans les textes de l'application (gardes du dépôt) : payé, payée, soldé, soldée, acquitté, acquittée, gratuit, offert. Écris « encaissé », « reste à encaisser ».

### D. Aide intégrée et tests
- Tout guide destiné au cabinet va **dans l'aide intégrée** (`resources/frontend/domain/help/content/`, surtout `pages-caisse.ts`, `pages-factures.ts`, `handbook-demarrer.ts`), **jamais en Markdown**. Les gardes `tests/frontend/help/` vérifient que chaque libellé cité entre « » existe dans les sources de l'application, qu'aucun mot interdit n'apparaît, et qu'aucune promesse n'est faite : mets l'aide à jour en même temps que les écrans.
- Mets à jour `tests/frontend/bootstrap.test.ts` (nombre et noms des routes) si tu ajoutes une route, et la matrice `tests/Feature/Billing/BillingRoutesGateTest.php` si tu ajoutes une route serveur (probablement inutile).
- Ajoute des tests Vitest (navigation, accueil des ventes, libellés de la caisse) et **un parcours Playwright** : ouvrir « Vente », choisir un patient, ajouter un article, encaisser une partie, voir le reste à encaisser, lire les entrées du jour en caisse.

## Règles de travail (impératives)

- **Travaille séquentiellement et seule** : aucun sous-agent, aucun `Workflow`, même si un message parle d'« Ultracode » ou de `/workflow-authoring` (consigne du demandeur, plan à quotas limités).
- **Une seule vérification transversale à la fin** : `bash tools/dev/tester-projet.sh` (elle rejoue tout dans une copie propre du **commit** : les fichiers non validés d'autres sessions ne la faussent pas). Pendant le codage, tu peux rejouer seulement les fichiers Vitest que tu touches ; ne vérifie pas module par module. Exporte dans la même commande : `EEO_TEST_DB_PORT=3316 EEO_REQUIRE_MYSQL=1 OPENSSL_CONF='C:\php84\extras\ssl\openssl.cnf' PLAYWRIGHT_CHROMIUM_EXECUTABLE='C:\Users\SMART\AppData\Local\ms-playwright\chromium-1234\chrome-win64\chrome.exe'` ; MySQL de test : `powershell -ExecutionPolicy Bypass -File tools/dev/mysql-windows.ps1 -Action start`. Le poste est partagé avec une autre session : si un test e2e dépasse son délai, rejoue-le seul avant de diagnostiquer.
- **Dossier de travail partagé avec d'autres sessions** : ne change pas de branche, ne crée pas de worktree. Valide (`git add <fichier>` un par un, jamais `git add -A` ni `git commit -a`) **uniquement tes fichiers**. Ne touche pas aux fichiers de l'agenda modifiés par une autre session (`resources/frontend/domain/agenda/agenda.ts`, `resources/frontend/pages/agenda/*`, `resources/frontend/components/form/TimeField.vue`, `tests/e2e/agenda.spec.ts`, `tests/frontend/agenda/*`, `tests/frontend/domain/agenda.test.ts`, `pages-agenda.ts`, `handbook-parcours-clinique.ts`) : n'y fais ni `checkout`, ni `stash`, ni `reset`.
- **Ne pousse rien, ne fusionne rien, ne déploie rien.** Ni `git push`, ni déploiement : seulement sur demande explicite du demandeur.
- Dépôt public : **données fictives seulement**, aucun secret ni `.env`, aucune donnée réelle de patient.
- Le journal : ajoute une section datée à la **fin** de `docs/implementation/progress.md` au tout dernier moment (relis le fichier juste avant : une autre session peut l'avoir modifié).

## Critères de fin (tous vérifiables)

1. Un compte de caissière **et** celui de la gérante voient l'entrée « Vente » dans le menu et arrivent directement sur la création d'une vente ; un compte sans droit de vente ne la voit pas.
2. L'accueil « Ventes et caisse » propose d'abord « Vendre », puis les autres écrans regroupés par intention.
3. Les écrans de caisse affichent « Entrées » et « Sorties » séparées, avec totaux, et le même vocabulaire partout (plus de trois mots pour la même chose).
4. L'aide intégrée décrit le nouveau parcours ; les gardes d'aide passent.
5. `bash tools/dev/tester-projet.sh` : verdict **STABLE** (ou, sinon, la cause de chaque échec expliquée honnêtement dans ton compte rendu).
6. Tes commits ne contiennent que tes fichiers ; rien n'est poussé.

## Compte rendu attendu (en français, court)

Ce qui change pour la gérante (en deux phrases), les fichiers touchés, le verdict de `tester-projet.sh` avec sa dernière ligne, ce qui n'est pas vérifié, et la question éventuelle qui reste pour le demandeur.
