import './styles.css'

import { createEeoApp } from './bootstrap'
import { registerServiceWorker } from './pwa'
import { checkForUpdate, watchServiceWorkerUpdates } from './services/appUpdate'
import { installDeviceSync } from './services/deviceSync'
import { installVaultWatch } from './services/localIdentity'

const { app, router } = createEeoApp()

void router.isReady().then(() => {
  app.mount('#app')
  // Mise à jour sûre (O06) : automatique dès que le poste est libre et sans saisie en cours ; contrôle complet sinon.
  watchServiceWorkerUpdates(registerServiceWorker())
  // Chaque changement d'écran vérifie s'il existe une nouvelle version (borné par le plancher d'une minute).
  router.afterEach((_to, from, failure) => {
    if (failure === undefined && from.matched.length > 0) {
      void checkForUpdate('navigation')
    }
  })
  // Synchronisation automatique du poste préparé (O05) : sans effet tant qu'aucun poste enrôlé n'est ouvert.
  installDeviceSync()
  // Coffre du poste (D12, D13, D27) : activité, verrouillage après inactivité, résumé du cabinet retenu pour le
  // démarrage suivant sans serveur. Sans coffre, rien n'est ouvert.
  installVaultWatch()
})
