(() => {
  const video = document.getElementById('training-video')
  if (!(video instanceof HTMLVideoElement)) return

  const buttons = Array.from(document.querySelectorAll('[data-seek]'))

  function setActive(activeBtn) {
    for (const btn of buttons) {
      const isCurrent = btn === activeBtn
      btn.classList.toggle('is-active', isCurrent)
      btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false')
    }
  }

  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const seconds = Number(btn.getAttribute('data-seek') || '0')
      if (!Number.isFinite(seconds) || seconds < 0) return
      setActive(btn)
      try {
        video.currentTime = seconds
        const playPromise = video.play()
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {})
        }
      } catch {
        // Positionnement ignoré si le média n'est pas encore prêt.
      }
    })
  }
})()
