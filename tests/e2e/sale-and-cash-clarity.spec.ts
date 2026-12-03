import { expect, test, type Browser, type Page } from '@playwright/test'

import { demoAccount } from './support/accounts'

/**
 * Parcours « Vente » directe dans le menu et « Entrées / Sorties » en caisse :
 *  - la caissière et la gérante voient « Vente » dans le menu principal et ouvrent directement la
 *    création d'une vente ; un compte sans droit de vente (accueil) ne la voit pas ;
 *  - l'accueil « Ventes et caisse » place « Nouvelle vente » en tête puis regroupe par intention ;
 *  - ouvrir « Vente », choisir un patient fictif, ajouter un article stocké et un hors stock,
 *    encaisser une partie à l'émission, voir le « Reste à encaisser », lire les « Entrées » et
 *    « Sorties » du jour dans « Caisse » et « Caisse du jour ».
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
  // Un compte sans droit de vente ne voit pas « Vente » dans le menu principal.
  const nav = page.getByRole('navigation', { name: 'Navigation principale' })
  await expect(nav.getByRole('link', { name: 'Vente', exact: true })).toHaveCount(0)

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

test.describe('menu « Vente » et entrées en caisse lisibles', () => {
  test('ouvrir Vente, choisir un patient, ajouter stocké + hors stock, encaisser une partie, voir le reste et lire les entrées en caisse', async ({
    browser,
  }) => {
    const suffix = String(Date.now()).slice(-4)
    const lastName = `VenteClarte${suffix}`
    const phone = `+237 600 91 ${suffix.slice(0, 2)} ${suffix.slice(2)}`

    // 1. L'accueil ne voit pas « Vente » et crée le patient fictif.
    await createPatient(browser, lastName, phone)

    // 2. La gérante voit « Vente » dans le menu et arrive sur la création d'une vente.
    const managerCtx = await browser.newContext()
    const managerPage = await managerCtx.newPage()
    await signIn(managerPage, 'MANAGER')
    const managerNav = managerPage.getByRole('navigation', { name: 'Navigation principale' })
    await expect(managerNav.getByRole('link', { name: 'Vente', exact: true })).toBeVisible()
    await managerNav.getByRole('link', { name: 'Ventes et caisse', exact: true }).click()
    await expect(managerPage).toHaveURL(/\/ventes$/)
    const managerMain = managerPage.getByRole('main')
    await expect(managerMain.locator('h2')).toHaveText([
      'Vendre',
      'Encaisser un reste',
      'Caisse',
      'Catalogue et stock',
    ])
    await expect(managerMain.locator('a').first()).toContainText('Nouvelle vente')
    await managerCtx.close()

    // 3. La caissière voit « Vente » dans le menu, ouvre la caisse puis réalise une vente partiellement encaissée.
    const cashierCtx = await browser.newContext()
    const page = await cashierCtx.newPage()
    await signIn(page, 'CASHIER')
    await ensureCashOpen(page)

    const nav = page.getByRole('navigation', { name: 'Navigation principale' })
    await nav.getByRole('link', { name: 'Vente', exact: true }).click()
    await expect(page).toHaveURL(/\/ventes\/factures\/nouvelle$/)

    const main = page.getByRole('main')
    await expect(main).toContainText('Qui achète')
    await expect(main).toContainText('Quoi')
    await expect(main).toContainText('Encaissement')
    await expect(main).toContainText('Reçu')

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
    await dialog.locator('#emission-montant-encaisse').fill('15 000')
    await dialog.locator('#emission-montant-encaisse').blur()
    await expect(dialog.locator('[data-montant="reste-apres-emission"]')).toContainText('40 000')
    await dialog.getByRole('button', { name: 'Émettre la facture' }).click()

    await expect(
      page.getByRole('heading', { level: 1, name: /^Facture TEST-FAC-\d{4}-\d{6}$/ }),
    ).toBeVisible()
    await expect(main).toContainText(/Total encaissé\s*15\s*000\s*FCFA/)
    await expect(main).toContainText(/Reste à encaisser\s*40\s*000\s*FCFA/)

    // 4. Lire les Entrées, Sorties et Espèces attendues dans « Caisse » et « Caisse du jour ».
    await page.goto('/ventes/caisse')
    await expect(
      main.getByRole('heading', { level: 3, name: 'Entrées', exact: true }),
    ).toBeVisible()
    await expect(
      main.getByRole('heading', { level: 3, name: 'Sorties', exact: true }),
    ).toBeVisible()
    await expect(main.locator('[data-montant="entrees-especes"]')).toBeVisible()
    await expect(main.locator('[data-montant="sorties-especes"]')).toBeVisible()
    await expect(main.locator('[data-montant="attendu"]')).toBeVisible()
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

    // 5. Sur téléphone (360 px) : raccourci « Vente » visible dans la barre du bas sans débordement horizontal.
    await page.setViewportSize({ width: 360, height: 740 })
    const bottomBar = page.getByRole('navigation', { name: 'Navigation rapide' })
    await expect(bottomBar.getByRole('link', { name: 'Vente', exact: true })).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )
    expect(overflow).toBe(false)

    await cashierCtx.close()
  })
})
