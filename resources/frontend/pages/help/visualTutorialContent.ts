/**
 * Contenu structuré du « Guide visuel pas à pas » intégré à la page Documentation (`/aide`).
 *
 * Rédigé en français très simple, sans jargon informatique ni comptable, aligné exactement sur le
 * fonctionnement réel de l’application (droits par profil, boutons exacts, captures d’écran réelles
 * issues d’un environnement de démonstration 100 % fictif servies depuis `/guide/*.webp`).
 *
 * Aucun mot interdit (« payé », « soldé », « acquitté », « gratuit », « offert »).
 */

export interface TutorialScreenshot {
  readonly src: string
  readonly alt: string
  readonly caption: string
}

export interface TutorialStep {
  readonly title: string
  readonly intro?: string
  readonly actions: readonly string[]
  readonly note?: string
  readonly screenshots?: readonly TutorialScreenshot[]
}

export interface TutorialSection {
  readonly id: string
  readonly number: string
  readonly shortLabel: string
  readonly title: string
  readonly audience: string
  readonly summary: string
  /** Nom de route Vue Router (facultatif) pour proposer un accès direct à l’écran si le compte y a droit. */
  readonly practiceRoute?: string
  readonly practiceLabel?: string
  readonly goldenRule?: string
  readonly steps: readonly TutorialStep[]
}

export interface WorkflowCard {
  readonly step: string
  readonly title: string
  readonly detail: string
}

export interface DayRoutineRow {
  readonly moment: string
  readonly action: string
  readonly where: string
}

export interface TroubleAnswer {
  readonly question: string
  readonly answer: string
}

export interface VideoChapter {
  readonly timeLabel: string
  readonly seconds: number
  readonly title: string
}

export interface TrainingVideoSpec {
  readonly src: string
  readonly poster: string
  readonly durationLabel: string
  readonly title: string
  readonly subtitle: string
  readonly chapters: readonly VideoChapter[]
}

export const TRAINING_VIDEO: TrainingVideoSpec = {
  src: '/guide/formation_eagles_eye_optics.mp4',
  poster: '/guide/poster_formation.webp',
  durationLabel: '22 min 46 s',
  title: 'Vidéo de formation complète : prendre en main l’application',
  subtitle:
    'Regardez la démonstration commentée directement ici (Full HD 1080p) ou sautez tout de suite au chapitre dont vous avez besoin.',
  chapters: [
    { timeLabel: '00:00', seconds: 0, title: 'Intro & journée en 4 étapes' },
    { timeLabel: '01:40', seconds: 100, title: '1. Connexion & Accueil' },
    { timeLabel: '03:50', seconds: 230, title: '2. Caisse (matin → soir)' },
    { timeLabel: '08:01', seconds: 481, title: '3. Patients' },
    { timeLabel: '09:58', seconds: 598, title: '4. Agenda & Rendez-vous' },
    { timeLabel: '11:19', seconds: 679, title: '5. Aujourd’hui & Consultations' },
    { timeLabel: '12:41', seconds: 761, title: '6. Ventes, Factures & Reçus' },
    { timeLabel: '16:42', seconds: 1002, title: '7. Stock & Inventaire' },
    { timeLabel: '20:51', seconds: 1251, title: '8. Statistiques & Finance' },
    { timeLabel: '21:51', seconds: 1311, title: 'Les 5 bons réflexes' },
  ],
}

export const WORKFLOW_OVERVIEW: readonly WorkflowCard[] = [
  {
    step: '1. Le matin',
    title: 'Ouvrir la caisse',
    detail:
      'Comptez les billets dans le tiroir et cliquez sur « Ouvrir la caisse » avant la première vente en espèces.',
  },
  {
    step: '2. À l’arrivée',
    title: 'Patient ou Client ponctuel ?',
    detail:
      'Pour un examen de vue : fiche « Patient » puis « Enregistrer une arrivée ». Pour un achat direct au comptoir : « Client ponctuel ».',
  },
  {
    step: '3. Au comptoir',
    title: 'Vendre, encaisser et remettre le reçu',
    detail:
      'Choisissez les articles, émettez la facture, encaissez (tout ou acompte) puis imprimez le reçu.',
  },
  {
    step: '4. Le soir',
    title: 'Dépôt et clôture de caisse',
    detail:
      'Notez un « Dépôt fin de journée » si vous sortez la recette, comptez ce qui reste dans le tiroir et clôturez.',
  },
]

export const VISUAL_TUTORIAL_SECTIONS: readonly TutorialSection[] = [
  {
    id: 'demarrer',
    number: '1',
    shortLabel: 'Connexion & Accueil',
    title: 'Se connecter et se repérer sur l’écran',
    audience: 'Tout le cabinet',
    summary:
      'Ouvrir l’application avec son compte personnel et reconnaître immédiatement les zones utiles de l’écran.',
    practiceRoute: 'accueil',
    practiceLabel: 'Aller à l’Accueil',
    steps: [
      {
        title: '1.1 Comment se connecter',
        actions: [
          'Ouvrez le navigateur (Chrome ou Edge) sur l’adresse du cabinet.',
          'Tapez votre « Identifiant » puis votre « Mot de passe » (donnés par la gérante).',
          'Cliquez sur le bouton noir « Se connecter ».',
        ],
        note: 'Ne partagez jamais votre mot de passe : chaque opération enregistrée porte automatiquement votre nom.',
        screenshots: [
          {
            src: '/guide/01_connexion.webp',
            alt: 'Écran de connexion avec identifiant, mot de passe et bouton Se connecter',
            caption: 'Écran de connexion : identifiant, mot de passe et bouton « Se connecter ».',
          },
        ],
      },
      {
        title: '1.2 Reconnaître les 3 zones de l’écran d’accueil',
        actions: [
          'En haut : la pastille verte « En ligne » confirme la connexion, « Accès dossier (Ctrl+K) » retrouve un patient en 2 secondes, et « Aide » ouvre l’aide de la page où vous êtes.',
          'À gauche : le menu principal affiche uniquement les rubriques autorisées pour votre profil (Accueil, Aujourd’hui, Patients, Consultations, Ventes, Caisse, Stock, Agenda…).',
          'Au centre : les grandes cartes « Actions » démarrent directement vos tâches du quotidien, suivies du résumé « Aujourd’hui » (avec le « Montant en caisse ») et du tableau de bord par période (Aujourd’hui, Cette semaine, Ce mois, Cette année).',
        ],
        screenshots: [
          {
            src: '/guide/02_accueil_tableau_de_bord.webp',
            alt: 'Page d’accueil complète avec menu latéral, actions rapides et tableau de bord',
            caption:
              'Accueil : vos actions rapides en haut, le montant en caisse et les bilans par période en dessous.',
          },
        ],
      },
    ],
  },
  {
    id: 'caisse',
    number: '2',
    shortLabel: 'Caisse (matin → soir)',
    title: 'Gérer la caisse : de l’ouverture du matin à la clôture du soir',
    audience: 'Caissière / Vendeuse · Gérante',
    summary:
      'Ouvrir le tiroir le matin, suivre les espèces en direct, noter une dépense ou un dépôt, puis clôturer le soir.',
    practiceRoute: 'caisse',
    practiceLabel: 'Ouvrir l’écran Caisse',
    goldenRule:
      'Chaque matin on ouvre la caisse ; chaque soir on compte les billets dans le tiroir et on clôture. Aucun encaissement en espèces n’est possible tant que la caisse est fermée.',
    steps: [
      {
        title: '2.1 Le matin : ouvrir la caisse',
        actions: [
          'Cliquez sur « Caisse » dans le menu de gauche (ou validez directement la fenêtre matinale si vous allez sur « Ventes »).',
          'Comptez les billets et pièces présents dans le tiroir-caisse ce matin.',
          'Saisissez ce montant dans « Fond de caisse » (ou 0 si le tiroir est vide ; si la veille a été clôturée, un bouton propose de reprendre ce montant).',
          'Cliquez sur le bouton noir « Ouvrir la caisse ».',
        ],
        screenshots: [
          {
            src: '/guide/03_caisse_ouverture_matin.webp',
            alt: 'Formulaire d’ouverture de la caisse avec fond de caisse en FCFA',
            caption:
              'Ouverture du matin : déclarez le montant présent dans le tiroir puis cliquez sur « Ouvrir la caisse ».',
          },
        ],
      },
      {
        title: '2.2 Pendant la journée : lire sa caisse en direct',
        actions: [
          '« Entrées » (en vert) montre tout l’argent en espèces entré dans le tiroir (ventes espèces + approvisionnements).',
          '« Sorties » (en rouge) montre tout ce qui est sorti en espèces (dépenses au tiroir, dépôts fin de journée, remboursements espèces).',
          '« Espèces attendues dans le tiroir » indique exactement combien de billets vous devez avoir dans le tiroir (Mobile Money, virements et chèques sont comptés à part).',
          'Sur la droite, la carte « État de la caisse » reste visible sur tous les écrans de Ventes et de Caisse.',
        ],
        screenshots: [
          {
            src: '/guide/04_caisse_ouverte_operations.webp',
            alt: 'Écran Caisse ouverte avec Entrées, Sorties, Espèces attendues et carte État de la caisse',
            caption:
              'Caisse ouverte : tout est calculé automatiquement et la carte de droite reste visible partout.',
          },
        ],
      },
      {
        title: '2.3 Approvisionnement et Dépôt fin de journée',
        actions: [
          'Pour ajouter de la monnaie dans le tiroir : cliquez sur « Approvisionnement », tapez le montant et le motif, puis enregistrez.',
          'Pour sortir la recette du soir (remise au coffre, à la banque ou à la gérante) : cliquez sur « Dépôt fin de journée », saisissez le montant et le motif.',
          'Important : un dépôt fin de journée vide uniquement le tiroir espèces en laissant une trace officielle — il ne diminue JAMAIS le chiffre d’affaires du jour, de la semaine ni du mois.',
        ],
        note: 'La gérante enregistre directement les approvisionnements et dépôts ; un compte Caissière suit l’écran qui propose de demander l’accord de la gérante. Les dépenses, elles, sont saisies directement par les deux profils.',
        screenshots: [
          {
            src: '/guide/05_caisse_mouvement_appro_depot.webp',
            alt: 'Formulaire d’approvisionnement ou de sortie d’espèces dans Caisse',
            caption:
              'Boutons rapides « Approvisionnement », « Dépense rapide » et « Dépôt fin de journée ».',
          },
        ],
      },
      {
        title: '2.4 Enregistrer une dépense du cabinet',
        actions: [
          'Utilisez « Dépense rapide » dans « Caisse » (pour une sortie du tiroir), ou ouvrez « Dépenses » (/ventes/depenses) pour tous les canaux (Espèces ou Mobile Money).',
          'Saisissez le « Montant (FCFA) », choisissez la « Catégorie » (ex. Fournitures de bureau, Transport…) et le « Canal de règlement ».',
          'Ajoutez un court « Motif » si utile, puis cliquez sur « Enregistrer la dépense ».',
        ],
        screenshots: [
          {
            src: '/guide/06_depenses.webp',
            alt: 'Écran Dépenses pour saisir une dépense catégorisée',
            caption:
              'Saisie directe d’une dépense : montant, catégorie, canal de règlement et motif.',
          },
        ],
      },
      {
        title: '2.5 Consulter « Caisse du jour » et clôturer le soir',
        actions: [
          'Cliquez sur « Caisse du jour » pour voir sur un seul écran toutes les entrées, sorties, reçus et ventes de la journée.',
          'Le soir (rappel automatique à partir de 16h30), faites d’abord votre « Dépôt fin de journée » si vous sortez la recette.',
          'Descendez au cadre « Clôturer la caisse », comptez réellement les billets restants dans le tiroir et saisissez le chiffre dans « Montant compté dans le tiroir » (ou cliquez sur « Compté = Attendu » si c’est exactement juste).',
          'S’il y a une différence, expliquez-la dans « Motif de l’écart », puis cliquez sur « Clôturer la caisse » et confirmez.',
        ],
        note: 'Si la caisse d’hier est restée ouverte, l’application vous demande simplement de la clôturer d’abord le matin avant d’ouvrir celle d’aujourd’hui.',
        screenshots: [
          {
            src: '/guide/07_caisse_du_jour.webp',
            alt: 'Page Caisse du jour affichant le résumé complet de la journée',
            caption: 'Caisse du jour : bilan global des entrées, sorties et encaissements du jour.',
          },
          {
            src: '/guide/08_caisse_cloture_soir.webp',
            alt: 'Cadre Clôturer la caisse en bas de la page Caisse',
            caption:
              'Le soir : comptez les billets, vérifiez l’écart et cliquez sur « Clôturer la caisse ».',
          },
        ],
      },
    ],
  },
  {
    id: 'patients',
    number: '3',
    shortLabel: 'Patients',
    title: 'Gérer les patients : chercher, créer et utiliser une fiche',
    audience: 'Accueil · Professionnel · Caissière (lecture) · Gérante',
    summary:
      'Retrouver un dossier existant sans doublon et créer une nouvelle fiche uniquement pour les patients suivis au cabinet.',
    practiceRoute: 'patients',
    practiceLabel: 'Ouvrir les Patients',
    goldenRule:
      'Ne créez une fiche Patient que pour une personne suivie ou qui vient pour une consultation. Un client de passage qui achète juste un article au comptoir passe en « Client ponctuel » dans Ventes.',
    steps: [
      {
        title: '3.1 Toujours chercher avant de créer',
        actions: [
          'Cliquez sur « Patients » dans le menu de gauche (ou sur « Accès dossier Ctrl+K » tout en haut).',
          'Tapez les premières lettres du nom, le téléphone ou le numéro de dossier (EE-2026-…).',
          'Cliquez sur le nom du patient pour ouvrir sa fiche.',
        ],
        screenshots: [
          {
            src: '/guide/09_patients_liste_et_recherche.webp',
            alt: 'Liste des patients et barre de recherche',
            caption:
              'Page Patients : recherche rapide par nom, prénom, téléphone ou numéro de dossier.',
          },
        ],
      },
      {
        title: '3.2 Créer une nouvelle fiche patient',
        actions: [
          'Si le patient n’existe pas encore, cliquez sur « Nouveau patient ».',
          'Remplissez « Nom (obligatoire) », « Prénom(s) », « Sexe », « Date de naissance » (format JJ/MM/AAAA ou 8 chiffres) et « Téléphone principal ».',
          'Cliquez sur « Enregistrer le patient ». Si un dossier proche existe déjà, l’application vous prévient automatiquement pour éviter les doublons.',
        ],
        screenshots: [
          {
            src: '/guide/10_patient_nouveau.webp',
            alt: 'Formulaire Nouveau patient rempli avec un exemple fictif',
            caption: 'Formulaire Nouveau patient : simple, rapide et protégé contre les doublons.',
          },
        ],
      },
      {
        title: '3.3 Agir directement depuis la fiche patient',
        actions: [
          'Depuis la fiche créée, tous les boutons utiles sont visibles : « Enregistrer une arrivée » (pour la consultation du jour), « Prendre un rendez-vous », « Nouveau devis », « Créer une facture » et « Modifier ».',
        ],
        screenshots: [
          {
            src: '/guide/11_patient_fiche.webp',
            alt: 'Fiche d’un patient fictif montrant son numéro de dossier et ses boutons d’action',
            caption:
              'Fiche patient : tous les raccourcis (arrivée, facture, rendez-vous) au même endroit.',
          },
        ],
      },
    ],
  },
  {
    id: 'agenda',
    number: '4',
    shortLabel: 'Agenda & RDV',
    title: 'Gérer les rendez-vous et l’agenda',
    audience: 'Accueil · Professionnel · Gérante (lecture pour la Caissière)',
    summary:
      'Consulter le planning par jour, semaine ou mois, fixer un rendez-vous et suivre les patients à rappeler.',
    practiceRoute: 'agenda',
    practiceLabel: 'Ouvrir l’Agenda',
    steps: [
      {
        title: '4.1 Lire l’agenda et les patients à rappeler',
        actions: [
          'Cliquez sur « Agenda » dans le menu de gauche.',
          'Choisissez la vue « Jour », « Semaine » ou « Mois » et avancez/reculez avec les flèches ou une date précise.',
          'Cliquez sur un rendez-vous pour voir son détail, marquer l’arrivée du patient ou annuler avec un motif.',
          'Cliquez sur « Patients à rappeler » en haut pour voir la liste des suivis et contrôles à recontacter.',
        ],
        screenshots: [
          {
            src: '/guide/12_agenda_vue_semaine.webp',
            alt: 'Vue semaine de l’Agenda avec un rendez-vous confirmé',
            caption:
              'Agenda : vue Jour / Semaine / Mois et accès direct aux « Patients à rappeler ».',
          },
        ],
      },
      {
        title: '4.2 Prendre un nouveau rendez-vous',
        actions: [
          'Cliquez sur « Nouveau rendez-vous » (dans Agenda, sur l’Accueil ou depuis une fiche patient).',
          'Sélectionnez le « Patient », choisissez le « Jour (obligatoire) », la « Prestation » et le « Professionnel ou salle ».',
          'Cochez un créneau disponible (ou tapez une heure précise) puis cliquez sur « Confirmer le rendez-vous ».',
          'Attendez la confirmation verte « Rendez-vous confirmé par le serveur ».',
        ],
        screenshots: [
          {
            src: '/guide/13_rdv_nouveau.webp',
            alt: 'Formulaire Nouveau rendez-vous avec date, prestation et créneaux proposés',
            caption: 'Nouveau rendez-vous : les créneaux disponibles s’affichent automatiquement.',
          },
        ],
      },
    ],
  },
  {
    id: 'consultations',
    number: '5',
    shortLabel: 'Accueil & Consultations',
    title: 'Accueillir les patients du jour et faire les consultations',
    audience: 'Accueil (file du jour) · Professionnel / Gérante (consultation)',
    summary:
      'Inscrire les arrivées dans la file d’attente « Aujourd’hui » et suivre les 6 étapes de l’examen de vue.',
    practiceRoute: 'aujourdhui',
    practiceLabel: 'Ouvrir Aujourd’hui',
    steps: [
      {
        title: '5.1 À l’accueil : enregistrer une arrivée dans « Aujourd’hui »',
        actions: [
          'Cliquez sur « Aujourd’hui » puis sur « Enregistrer une arrivée » (ou faites-le directement depuis la fiche du patient).',
          'Choisissez le patient, le « Motif de la visite » (ex. Examen de vue) et une note facultative.',
          'Cliquez sur « Enregistrer l’arrivée » : le patient rejoint la file du jour en statut « En attente ».',
        ],
        screenshots: [
          {
            src: '/guide/14_aujourdhui_arrivee_file.webp',
            alt: 'Écran Aujourd’hui avec la file d’attente du jour et les compteurs',
            caption:
              'File du jour : suivez en direct les patients en attente, en consultation et terminés.',
          },
        ],
      },
      {
        title: '5.2 En salle : remplir la consultation (6 étapes sur une seule page)',
        actions: [
          'Depuis « Aujourd’hui », le professionnel clique sur « Démarrer l’examen » sur la ligne du patient.',
          'Les 6 rubriques apparaissent à gauche : 1. Motif et lunettes · 2. Antécédents · 3. Acuité visuelle · 4. Réfraction · 5. Médicaments · 6. Conclusion et orientation.',
          'Cliquez régulièrement sur le bouton noir « Enregistrer » en bas (ou Ctrl+S) jusqu’au message vert « Enregistré sur le serveur ».',
          'À la fin de l’examen, cliquez sur « Terminer l’examen » puis rédigez et imprimez la prescription optique si besoin.',
        ],
        screenshots: [
          {
            src: '/guide/15_consultation_formulaire.webp',
            alt: 'Fiche de consultation montrant les 6 rubriques à gauche et le bouton Enregistrer',
            caption:
              'Consultation : 6 rubriques claires, formules rapides en 1 clic et sauvegarde serveur.',
          },
        ],
      },
    ],
  },
  {
    id: 'ventes',
    number: '6',
    shortLabel: 'Ventes, Factures & Reçus',
    title: 'Faire une vente, émettre la facture, encaisser et imprimer le reçu',
    audience: 'Caissière / Vendeuse · Gérante',
    summary:
      'Vendre en 4 étapes simples (1. Qui achète → 2. Quoi → 3. Encaissement → 4. Reçu), pour un patient ou un client ponctuel.',
    practiceRoute: 'facture-nouvelle',
    practiceLabel: 'Faire une nouvelle vente',
    goldenRule:
      'Suivez les 4 cases numérotées en haut de l’écran : 1. Qui achète → 2. Quoi → 3. Encaissement → 4. Reçu. La carte « État de la caisse » à droite vous confirme que le tiroir est ouvert.',
    steps: [
      {
        title: '6.1 Vendre à un Patient (suivi au cabinet)',
        actions: [
          'Cliquez sur « Ventes » dans le menu gauche puis sur « Nouvelle vente » (ou cliquez directement sur « Nouvelle vente » sur l’Accueil).',
          'À l’étape 1, laissez « Patient » coché, tapez son nom et sélectionnez-le dans la liste.',
          'À l’étape 2, cliquez dans « Ajouter un article du catalogue » pour ajouter montures, verres, examen ou accessoires (vous pouvez ajouter plusieurs lignes).',
          'Vérifiez les quantités, prix et remises éventuelles puis le « Total TTC » en bas.',
        ],
        screenshots: [
          {
            src: '/guide/16_vente_patient.webp',
            alt: 'Écran Nouvelle facture en mode Patient avec barre des 4 étapes et carte État de la caisse',
            caption:
              'Vente Patient : les 4 étapes en haut, les articles au centre et l’état de la caisse à droite.',
          },
        ],
      },
      {
        title: '6.2 Vendre à un Client ponctuel (achat comptoir sans consultation)',
        actions: [
          'À l’étape 1 « Qui achète ? », cliquez sur le bouton radio « Client ponctuel ».',
          'Saisissez le « Nom du client ponctuel (obligatoire) » et, autant que possible, son « Téléphone (facultatif) ».',
          'Ajoutez un ou plusieurs produits à l’étape 2 exactement comme pour un patient.',
          'Aucune fiche médicale n’est créée dans « Patients » : les clients de passage restent bien séparés des patients.',
        ],
        screenshots: [
          {
            src: '/guide/17_vente_client_ponctuel.webp',
            alt: 'Écran Nouvelle facture en mode Client ponctuel avec nom et téléphone facultatif',
            caption:
              'Vente Client ponctuel : bouton dédié, nom obligatoire, téléphone facultatif et plusieurs produits possibles.',
          },
        ],
      },
      {
        title: '6.3 Émettre la facture et encaisser tout de suite',
        actions: [
          'Cliquez sur « Enregistrer et émettre la facture » (ou « Enregistrer le brouillon » puis « Émettre la facture »).',
          'Dans la fenêtre qui s’ouvre, choisissez : « Tout encaisser », « Encaisser une partie (acompte) » (en tapant le montant reçu) ou « Encaisser plus tard (0 FCFA) ».',
          'Choisissez le « Mode de règlement » (Espèces, MTN Mobile Money, Orange Money, Virement, Chèque…). En espèces, le calculateur de rendu de monnaie vous aide au comptoir.',
          'Cliquez sur le bouton noir « Émettre la facture ».',
        ],
        screenshots: [
          {
            src: '/guide/18_vente_emission_encaissement.webp',
            alt: 'Boîte de dialogue Émettre la facture avec choix totalité ou acompte et mode de règlement',
            caption:
              'Émission + encaissement immédiat en une seule fenêtre, avec calcul du reste à encaisser.',
          },
        ],
      },
      {
        title: '6.4 Imprimer facture & reçu, encaisser un reste et corriger un paiement',
        actions: [
          'Sur la facture émise, vérifiez « Total de la facture », « Total encaissé » et « Reste à encaisser ».',
          'Cliquez sur « Imprimer la facture » ou « Imprimer le dernier reçu » (le PDF s’ouvre : utilisez Ctrl+P pour imprimer).',
          'Quand le patient revient régler le solde, ouvrez sa facture et utilisez le bloc « Encaisser » (bouton « Encaisser le reste ») pour générer un nouveau reçu.',
          'En cas d’erreur sur un paiement (mauvais montant ou mode), descendez au bloc « Corriger un paiement ou rembourser » et cliquez sur « Corriger le paiement » (réservé à la gérante — en cas d’erreur en caisse, prévenez aussitôt la gérante).',
          'Quand vous remettez physiquement la monture ou le collyre au client, validez la sortie de stock dans le bloc « Remise au patient ».',
        ],
        note: 'Pour préparer une estimation avant vente sans toucher ni au stock ni à la caisse, utilisez « Ventes → Devis » : un devis accepté se transforme en facture en un clic.',
        screenshots: [
          {
            src: '/guide/19_facture_emise_recu_correction.webp',
            alt: 'Page complète d’une facture émise avec impression, encaissement du reste et correction de paiement',
            caption:
              'Facture émise : impression du reçu, encaissement du reste, remise au patient et « Corriger le paiement ».',
          },
        ],
      },
    ],
  },
  {
    id: 'stock',
    number: '7',
    shortLabel: 'Stock & Inventaire',
    title: 'Gérer le stock : toutes les opérations de stock',
    audience:
      'Lecture pour Caissière / Professionnel · Réceptions, casse et validation d’inventaire par la Gérante',
    summary:
      'Consulter les quantités disponibles, entrer une livraison fournisseur, déclarer une casse, lire l’historique et faire l’inventaire.',
    practiceRoute: 'stock',
    practiceLabel: 'Ouvrir le Stock',
    steps: [
      {
        title: '7.1 Consulter les disponibilités et les alertes de stock bas',
        actions: [
          'Cliquez sur « Stock » dans le menu de gauche.',
          'Pour chaque produit, lisez « Physique » (dans le cabinet), « Réservé » (sur factures émises non remises) et « Disponible » (ce que vous pouvez vendre maintenant).',
          'Cochez « Stock bas ou nul uniquement » ou cliquez sur « Alertes et seuils » pour voir rapidement les produits à recommander.',
        ],
        screenshots: [
          {
            src: '/guide/20_stock_vue_generale.webp',
            alt: 'Écran Stock principal montrant les boutons d’accès et les quantités disponibles',
            caption:
              'Vue générale du Stock : accès direct aux réceptions, fournisseurs, catalogue, inventaires et alertes.',
          },
          {
            src: '/guide/20b_stock_alertes.webp',
            alt: 'Écran Alertes et seuils de stock',
            caption:
              'Alertes et seuils : repérez vite les articles passés sous leur quantité minimale.',
          },
        ],
      },
      {
        title: '7.2 Mettre à jour le stock : réceptionner une commande fournisseur',
        actions: [
          'Si le fournisseur est nouveau, créez-le d’abord dans « Stock → Fournisseurs ».',
          'Cliquez sur « Stock → Réceptions fournisseur → Nouvelle réception ».',
          'Choisissez le « Fournisseur », l’« Emplacement de réception », saisissez la « Référence de livraison » (numéro du bon de livraison), ajoutez chaque article et sa « Quantité reçue ».',
          'Cliquez sur « Enregistrer le brouillon » (le stock ne bouge pas encore), puis sur « Passer à la validation ».',
          'Indiquez si demandé le numéro de lot, la date d’expiration et le « Coût d’achat unitaire (FCFA) », puis cliquez sur « Valider la réception » (et confirmez votre mot de passe) : les quantités entrent aussitôt en stock !',
        ],
        screenshots: [
          {
            src: '/guide/21_stock_reception_fournisseur.webp',
            alt: 'Formulaire Nouvelle réception fournisseur avec fournisseur, référence BL et article',
            caption: 'Étape 1 : saisissez le bon de livraison fournisseur et les quantités reçues.',
          },
          {
            src: '/guide/21b_stock_reception_validation.webp',
            alt: 'Écran de validation d’une réception fournisseur avec lot, expiration et coût unitaire',
            caption:
              'Étape 2 : confirmez le lot, l’expiration et le coût puis cliquez sur « Valider la réception ».',
          },
        ],
      },
      {
        title: '7.3 Casse, perte, ajustement et historique des mouvements',
        actions: [
          'Pour sortir un article cassé ou perdu : ouvrez « Stock → Casse ou ajustement », choisissez l’article, la nature « Casse ou perte », la quantité et écrivez obligatoirement le motif.',
          'Pour comprendre d’où vient une quantité en stock : cliquez sur « Historique des mouvements » sous l’article — chaque entrée (+10) et sortie (−1) est tracée avec sa date et son auteur.',
        ],
        screenshots: [
          {
            src: '/guide/22_stock_casse_ajustement.webp',
            alt: 'Formulaire Casse ou ajustement de stock avec article, quantité et motif',
            caption: 'Casse ou ajustement : toute sortie hors vente exige un motif clair.',
          },
          {
            src: '/guide/22b_stock_historique.webp',
            alt: 'Historique des mouvements de stock d’une monture',
            caption: 'Historique des mouvements : traçabilité complète de chaque entrée et sortie.',
          },
        ],
      },
      {
        title: '7.4 Faire un inventaire (compter les rayons)',
        actions: [
          'Cliquez sur « Stock → Inventaires », choisissez l’emplacement, tapez une « Référence de l’inventaire » (ex. INV-DEC-2026) puis cliquez sur « Ouvrir l’inventaire ».',
          'Pour chaque article sur les étagères, saisissez la « Quantité trouvée » (ou cliquez sur « Reprendre le théorique » si le comptage est identique).',
          'En cas de différence, l’application calcule automatiquement l’écart et demande un « Motif de l’écart ».',
          'Cliquez sur « Enregistrer les comptages » au fur et à mesure, puis « Terminer le comptage » quand tout est compté.',
          'Enfin, la gérante saisit le motif d’approbation et clique sur « Valider l’inventaire » (avec confirmation de mot de passe) : le stock est mis à jour automatiquement.',
        ],
        screenshots: [
          {
            src: '/guide/23_stock_inventaire.webp',
            alt: 'Écran d’inventaire avec barre d’avancement, quantité trouvée et calcul automatique d’écart',
            caption:
              'Inventaire : barre d’avancement, filtres « Restant à compter » / « Avec écart » et validation contrôlée.',
          },
        ],
      },
    ],
  },
  {
    id: 'statistiques',
    number: '8',
    shortLabel: 'Statistiques & Finance',
    title: 'Lire les statistiques et la finance du cabinet',
    audience: 'Accueil / Professionnel (Statistiques) · Gérante (Finance du cabinet)',
    summary:
      'Suivre le chiffre d’affaires, les encaissements, les créances et le nombre de visites par jour, semaine, mois ou année.',
    practiceRoute: 'statistiques',
    practiceLabel: 'Ouvrir les Statistiques',
    steps: [
      {
        title: '8.1 Sur l’Accueil, dans « Statistiques » et dans « Finance du cabinet »',
        actions: [
          'Sur la page « Accueil », choisissez directement « Aujourd’hui », « Cette semaine », « Ce mois » ou « Cette année » (ou deux dates Du / Au) pour lire immédiatement tous les indicateurs clés.',
          'Dans « Statistiques » (/rapports/statistiques), consultez le détail des visites, nouveaux patients, motifs et examens sur la période choisie.',
          'Dans « Finance du cabinet » (réservé à la gérante), consultez le chiffre d’affaires net, les encaissements par mode de règlement, les créances clients et les dépenses.',
        ],
        screenshots: [
          {
            src: '/guide/24_statistiques.webp',
            alt: 'Page Statistiques avec filtres de période et compteurs de visites',
            caption:
              'Statistiques : changez de période en un clic (Aujourd’hui, Cette semaine, Ce mois, Cette année).',
          },
          {
            src: '/guide/25_finance_cabinet.webp',
            alt: 'Page Finance du cabinet avec chiffre d’affaires net et fraîcheur des totaux',
            caption:
              'Finance du cabinet : chiffre d’affaires, encaissements, créances et dépenses calculés automatiquement.',
          },
        ],
      },
    ],
  },
]

export const DAY_ROUTINE_ROWS: readonly DayRoutineRow[] = [
  {
    moment: '1. En arrivant le matin',
    action: 'Se connecter et ouvrir la caisse avec les espèces du tiroir.',
    where: 'Caisse → Fond de caisse → Ouvrir la caisse',
  },
  {
    moment: '2. Un patient arrive pour examen',
    action: 'Vérifier s’il a déjà une fiche (sinon la créer) puis noter son arrivée.',
    where: 'Patients (ou Ctrl+K) → fiche → Enregistrer une arrivée',
  },
  {
    moment: '3. Prise de rendez-vous',
    action: 'Choisir le patient, le jour, la prestation et un créneau disponible.',
    where: 'Agenda → Nouveau rendez-vous → Confirmer',
  },
  {
    moment: '4. Vente à un patient',
    action: 'Ajouter les articles, émettre la facture, encaisser et imprimer le reçu.',
    where: 'Ventes → Nouvelle vente → Patient → Émettre → Imprimer le dernier reçu',
  },
  {
    moment: '5. Achat d’un client de passage',
    action: 'Choisir « Client ponctuel » (sans créer de fiche patient).',
    where: 'Ventes → Nouvelle vente → Client ponctuel → nom (+ tél.) → Émettre',
  },
  {
    moment: '6. Petite dépense du cabinet',
    action: 'Enregistrer la sortie tout de suite pour garder le tiroir exact.',
    where: 'Caisse → Dépense rapide (ou page Dépenses)',
  },
  {
    moment: '7. Livraison fournisseur',
    action: 'Saisir les articles reçus et valider la réception pour augmenter le stock.',
    where: 'Stock → Réceptions fournisseur → Nouvelle réception → Valider',
  },
  {
    moment: '8. Le soir avant de partir',
    action:
      'Faire un Dépôt fin de journée si on sort la recette, compter ce qui reste et clôturer.',
    where: 'Caisse → Dépôt fin de journée → Clôturer la caisse',
  },
]

export const TROUBLESHOOTING_QA: readonly TroubleAnswer[] = [
  {
    question: 'Je ne peux pas encaisser en espèces !',
    answer:
      'Regardez la carte « État de la caisse » à droite : si elle indique « Fermée », cliquez sur « Ouvrir la caisse », saisissez le montant présent dans le tiroir puis revenez sur la vente.',
  },
  {
    question: 'Le client n’existe pas dans la liste des patients : dois-je créer une fiche ?',
    answer:
      'S’il vient pour une consultation, oui : créez sa fiche dans « Patients → Nouveau patient ». S’il passe juste acheter un article (lingettes, monture, collyre…), choisissez simplement « Client ponctuel » dans le formulaire de vente.',
  },
  {
    question: 'Je me suis trompée de montant ou de mode de paiement sur un reçu.',
    answer:
      'Ouvrez la facture concernée et descendez jusqu’au bloc « Corriger un paiement ou rembourser ». La gérante clique sur « Corriger le paiement » pour rectifier proprement sans rien effacer.',
  },
  {
    question: 'Quand je clique sur Imprimer, rien ne sort de l’imprimante.',
    answer:
      'Le bouton « Imprimer » ouvre le PDF dans un nouvel onglet : appuyez sur Ctrl+P (ou cliquez sur l’icône imprimante du PDF). Ne refaites jamais l’encaissement !',
  },
  {
    question:
      'Faire un « Dépôt fin de journée » va-t-il effacer les ventes ou le chiffre d’affaires ?',
    answer:
      'Jamais. Le dépôt fin de journée vide uniquement le tiroir espèces en laissant une trace. Le chiffre d’affaires du jour, de la semaine et du mois reste 100 % intact.',
  },
  {
    question: 'Le matin, l’écran dit qu’une ancienne session de caisse est encore ouverte.',
    answer:
      'Cliquez sur le bouton proposé pour aller clôturer l’ancienne session (en déclarant ce qui est dans le tiroir), puis ouvrez immédiatement la caisse d’aujourd’hui.',
  },
  {
    question: 'La page s’est rechargée toute seule pendant que je travaillais.',
    answer:
      'C’est normal : lorsqu’une amélioration est mise en ligne, l’application se met à jour automatiquement (sans interrompre une saisie en cours et sans vous déconnecter).',
  },
]
