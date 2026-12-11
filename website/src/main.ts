// Entry for the Tempus landing page. Import order is frame order of setup:
// the idle controller and scroll source first, then the timer.
import './loop'
import './scroll'
import './timer'
import './particles'
import './idle'
import './reader'

// The demos sit below the first screen. Their code loads when the visitor
// first comes within a screen of one, or lands on one through a link.
const near = new IntersectionObserver(
  (entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    near.disconnect()
    import('./demos').then(({ demos }) => demos())
  },
  { rootMargin: '100% 0px' }
)
for (const el of document.querySelectorAll('.rates, .patch, .crowd, #live')) {
  near.observe(el)
}

for (const button of document.querySelectorAll<HTMLElement>('[data-copy]')) {
  const status = button.querySelector('.copy-state')
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy ?? '')
      if (status) status.textContent = 'Copied'
    } catch {
      if (status) status.textContent = 'Select to copy'
    }
    setTimeout(() => {
      if (status) status.textContent = 'Copy'
    }, 2000)
  })
}
