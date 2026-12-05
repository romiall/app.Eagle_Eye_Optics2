import { expect, test, type Browser, type Page } from '@playwright/test'

import { demoAccount } from './support/accounts'

/**
 * Parcours complet des ventes, clients ponctuels, caisse unifiée et accueil (Lots 1 à 4) :
 *  - la caissière et la gérante voient « Ventes » et « Caisse » dans le menu principal ; un compte
 *    sans droit de vente (accueil) ne les voit pas ;
 *  - l'accueil place « Actions » en tête, « Montant en caisse » en 3e position de la 1re ligne
 *    sans « Alertes péremption », et permet de basculer la période du tableau de bord ;
 *  - une vente patient avec article stocké + hors stock et encaissement partiel affiche le reste à
 *    encaisser, la carte latérale « État de la caisse » et les blocs « Entrées » / « Sorties » ;
 *  - une vente « Client ponctuel » (nom obligatoire, téléphone facultatif, remise 100 % en 1 clic)
 *    s'émet sans créer de dossier patient dans « Patients ».
 * Aucun mot interdit ; aucun débordement horizontal sur téléphone (360 px). Données FICTIVES.
 */

const FORBIDDEN = ['payé', 'payée', 'soldé', 'soldée', 'acquitté', 'acquittée', 'gratuit', 'offert']

async function signIn(page: Page, role: string): Promise<void> {
  const account = demoAccount(role)
  await page.goto('/connexion')
  await page.getByLabel('Identifiant').fill(account.login)
  await page.locator('#connexion-mot-de-passe').fill(account.password)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await expect(page.getByRole('heading', { level: 1, name: /^Bonjour / })).toBeVisible()
}

async function createPatient(browser: Browser, lastName: string, phone: string): Promise<void> {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signIn(page, 'RECEPTION')
  // Un compte sans droit de vente ne voit ni « Ventes » ni « Caisse » dans le menu principal.
  const nav = page.getByRole('navigation', { name: 'Navigation principale' })
  await expect(nav.getByRole('link', { name: 'Ventes', exact: true })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Caisse', exact: true })).toHaveCount(0)

  await page.goto('/patients/nouveau')
  await page.getByLabel('Nom (obligatoire)').fill(lastName)
  await page.getByLabel('Prénom(s)').fill('Claire')
  await page.getByLabel('Sexe').selectOption({ label: 'Féminin' })
  await page.getByLabel('Date de naissance', { exact: true }).fill('14/04/1990')
  await page.getByLabel('Téléphone principal').fill(phone)
  await page.getByRole('button', { name: 'Enregistrer le patient' }).click()
  await expect(page).toHaveURL(/\/patients\/[0-9A-HJKMNP-TV-Z]{26}$/)
  await context.close()
}

async function ensureCashOpen(page: Page): Promise<void> {
  await page.goto('/ventes/caisse')
  await expect(page.getByRole('heading', { level: 1, name: 'Caisse' })).toBeVisible()
  const main = page.getByRole('main')
  await expect(
    main.getByText(/Session ouverte|Aucune session de caisse ouverte/).first(),
  ).toBeVisible()
  if (await main.getByText('Aucune session de caisse ouverte').isVisible()) {
    await page.getByLabel('Fond de caisse').fill('10 000')
    await page.getByRole('button', { name: 'Ouvrir la caisse' }).click()
  }
  await expect(main.getByRole('heading', { level: 2, name: /^Session ouverte/ })).toBeVisible()
}

test.describe('ventes, clients ponctuels, caisse unifiée et accueil', () => {
  test('parcours patient + encaissement partiel + carte État de la caisse + accueil unifié', async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    const suffix = String(Date.now()).slice(-4)
    const lastName = `VenteClarte${suffix}`
    const phone = `+237 600 91 ${suffix.slice(0, 2)} ${suffix.slice(2)}`

    // 1. L'accueil ne voit ni « Ventes » ni « Caisse » et crée le patient fictif.
    await createPatient(browser, lastName, phone)

    // 2. La gérante vérifie l'accueil unifié (Montant en caisse en 3e position, zéro Alertes péremption)
    //    puis le menu « Ventes » / « Caisse » et la page /ventes recentrée.
    const managerCtx = await browser.newContext()
    const managerPage = await managerCtx.newPage()
    await signIn(managerPage, 'MANAGER')
    const managerMain = managerPage.getByRole('main')
    await expect(managerMain).toContainText('Montant en caisse')
    await expect(managerMain).not.toContainText('Alertes péremption')
    const row1Labels = await managerMain.locator('[data-accueil-ligne="1"] dt').allInnerTexts()
    expect(row1Labels.map((label) => label.trim())).toEqual([
      'Patients en attente',
      'En consultation',
      'Montant en caisse',
      'Visites terminées',
    ])
    await managerMain.getByRole('button', { name: 'Ce mois' }).click()
    await expect(managerMain.locator('[data-dashboard-kpi="caisse"]')).toBeVisible()

    const managerNav = managerPage.getByRole('navigation', { name: 'Navigation principale' })
    await expect(managerNav.getByRole('link', { name: 'Ventes', exact: true })).toBeVisible()
    await expect(managerNav.getByRole('link', { name: 'Caisse', exact: true })).toBeVisible()
    await managerPage.goto('/ventes')
    await expect(managerMain.locator('h2')).toHaveText(['Ventes', 'Caisse', 'État de la caisse'])
    await expect(managerMain.locator('a').first()).toContainText('Nouvelle vente')
    await managerCtx.close()

    // 3. La caissière ouvre la caisse puis réalise une vente partiellement encaissée depuis « Ventes ».
    const cashierCtx = await browser.newContext()
    const page = await cashierCtx.newPage()
    await signIn(page, 'CASHIER')
    await ensureCashOpen(page)

    const nav = page.getByRole('navigation', { name: 'Navigation principale' })
    await nav.getByRole('link', { name: 'Ventes', exact: true }).click()
    await expect(page).toHaveURL(/\/ventes\/factures$/)
    await page.getByRole('main').getByRole('link', { name: 'Nouvelle vente' }).click()
    await expect(page).toHaveURL(/\/ventes\/factures\/nouvelle$/)

    const main = page.getByRole('main')
    await expect(main).toContainText('Qui achète')
    await expect(main).toContainText('Quoi')
    await expect(main).toContainText('Encaissement')
    await expect(main).toContainText('Reçu')
    await expect(main.locator('[data-caisse-carte="solde"]')).toBeVisible()

    // Choisir le patient fictif.
    await page.getByRole('combobox', { name: 'Patient' }).fill(lastName)
    await page.getByRole('option', { name: new RegExp(lastName, 'i') }).click()

    // Ajouter un article stocké (DEMO-MONTURE, 40 000 FCFA) et un article hors stock (DEMO-EXAMEN, 15 000 FCFA).
    await page.getByRole('combobox', { name: 'Ajouter un article du catalogue' }).fill('DEMO-MON')
    await page.getByRole('option', { name: /Monture fictive/ }).click()
    await page.getByRole('combobox', { name: 'Ajouter un article du catalogue' }).fill('DEMO-EXA')
    await page.getByRole('option', { name: /Examen de vue \(fictif\)/ }).click()
    await expect(main).toContainText('Total TTC : 55 000 FCFA')

    await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click()
    await expect(page).toHaveURL(/\/ventes\/factures\/[0-9A-HJKMNP-TV-Z]{26}$/)

    // Émettre en encaissant seulement 15 000 FCFA en espèces -> reste à encaisser 40 000 FCFA.
    await page.getByRole('button', { name: 'Émettre la facture' }).click()
    const dialog = page.getByRole('dialog', { name: 'Émettre la facture ?' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: /Encaisser une partie/ }).click()
    await dialog.locator('#emission-montant-encaisse').fill('15 000')
    await dialog.locator('#emission-montant-encaisse').blur()
    await expect(dialog.locator('[data-montant="reste-apres-emission"]')).toContainText('40 000')
    await dialog.getByRole('button', { name: 'Émettre la facture' }).click()

    await expect(
      page.getByRole('heading', { level: 1, name: /^Facture TEST-FAC-\d{4}-\d{6}$/ }),
    ).toBeVisible()
    await expect(main).toContainText(/Total encaissé\s*15\s*000\s*FCFA/)
    await expect(main).toContainText(/Reste à encaisser\s*40\s*000\s*FCFA/)
    await expect(main.locator('[data-caisse-carte="solde"]')).toBeVisible()

    // 4. Lire les Entrées, Sorties et Espèces attendues dans « Caisse » et « Caisse du jour ».
    await nav.getByRole('link', { name: 'Caisse', exact: true }).click()
    await expect(page).toHaveURL(/\/ventes\/caisse$/)
    await expect(
      main.getByRole('heading', { level: 3, name: 'Entrées', exact: true }),
    ).toBeVisible()
    await expect(
      main.getByRole('heading', { level: 3, name: 'Sorties', exact: true }),
    ).toBeVisible()
    await expect(main.locator('[data-montant="entrees-especes"]')).toBeVisible()
    await expect(main.locator('[data-montant="sorties-especes"]')).toBeVisible()
    await expect(main.locator('[data-montant="attendu"]')).toBeVisible()
    await expect(main.getByRole('button', { name: 'Approvisionnement' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Dépôt fin de journée' })).toBeVisible()
    const cashText = (await main.innerText()).toLowerCase()
    for (const word of FORBIDDEN) expect(cashText, `caisse:${word}`).not.toContain(word)

    await main.getByRole('link', { name: 'Caisse du jour' }).click()
    await expect(page).toHaveURL(/\/ventes\/caisse-du-jour$/)
    await expect(
      main.getByRole('heading', { level: 3, name: 'Entrées', exact: true }),
    ).toBeVisible()
    await expect(
      main.getByRole('heading', { level: 3, name: 'Sorties', exact: true }),
    ).toBeVisible()
    await expect(main.locator('[data-montant="total-entrees-jour"]')).toBeVisible()
    await expect(main.locator('[data-montant="total-sorties-jour"]')).toBeVisible()
    await expect(main).toContainText('Espèces attendues dans le tiroir')
    const dayText = (await main.innerText()).toLowerCase()
    for (const word of FORBIDDEN) expect(dayText, `jour:${word}`).not.toContain(word)

    // 5. Sur téléphone (360 px) : raccourci « Ventes » visible dans la barre du bas sans débordement horizontal.
    await page.setViewportSize({ width: 360, height: 740 })
    const bottomBar = page.getByRole('navigation', { name: 'Raccourcis' })
    await expect(bottomBar.getByRole('link', { name: 'Ventes', exact: true })).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflow).toBe(false)

    await cashierCtx.close()
  })

  test('client ponctuel sans dossier patient avec remise 100 % en 1 clic et encaissement partiel', async ({
    browser,
  }) => {
    test.setTimeout(180_000)
    const suffix = String(Date.now()).slice(-4)
    const walkInName = `Comptoir E2E ${suffix}`

    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    await signIn(page, 'MANAGER')

    await page.goto('/ventes/factures/nouvelle')
    const main = page.getByRole('main')

    // Choisir « Client ponctuel » (téléphone facultatif laissé vide).
    await main.getByRole('radio', { name: /Client ponctuel/ }).check()
    await main.getByLabel('Nom du client ponctuel').fill(walkInName)

    // Ajouter deux articles et cocher « Remise 100 % » sur la seconde ligne.
    await page.getByRole('combobox', { name: 'Ajouter un article du catalogue' }).fill('DEMO-MON')
    await page.getByRole('option', { name: /Monture fictive/ }).click()
    await page.getByRole('combobox', { name: 'Ajouter un article du catalogue' }).fill('DEMO-EXA')
    await page.getByRole('option', { name: /Examen de vue \(fictif\)/ }).click()
    await expect(main).toContainText('Total TTC : 55 000 FCFA')

    await main.getByRole('checkbox', { name: 'Remise 100 %' }).nth(1).check()
    await expect(main).toContainText('Total TTC : 40 000 FCFA')

    await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click()
    await expect(page).toHaveURL(/\/ventes\/factures\/[0-9A-HJKMNP-TV-Z]{26}$/)

    await page.getByRole('button', { name: 'Émettre la facture' }).click()
    const dialog = page.getByRole('dialog', { name: 'Émettre la facture ?' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: /Encaisser une partie/ }).click()
    await dialog.locator('#emission-montant-encaisse').fill('20 000')
    await dialog.locator('#emission-montant-encaisse').blur()
    await dialog.getByLabel('Mode de règlement').selectOption({ label: 'Mobile money MTN' })
    await dialog.getByLabel('Référence de transaction').fill(`MOMO-WALKIN-${suffix}`)
    await dialog.getByRole('button', { name: 'Émettre la facture' }).click()

    await expect(
      page.getByRole('heading', { level: 1, name: /^Facture TEST-FAC-\d{4}-\d{6}$/ }),
    ).toBeVisible()
    await expect(main).toContainText('Client ponctuel')
    await expect(main).toContainText(walkInName)
    await expect(main).toContainText(/Total encaissé\s*20\s*000\s*FCFA/)
    await expect(main).toContainText(/Reste à encaisser\s*20\s*000\s*FCFA/)

    // Aucun dossier patient n'a été créé pour ce client ponctuel.
    await page.goto('/patients')
    await page.getByRole('searchbox', { name: 'Rechercher un patient' }).fill(walkInName)
    await page.getByRole('button', { name: 'Rechercher' }).click()
    await expect(page.getByRole('main')).toContainText(/aucun patient/i)

    await ctx.close()
  })
})
