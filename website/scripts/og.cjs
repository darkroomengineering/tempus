// Renders static/og.png (1200x630) from a built page: the hero beside the
// timer, part-way through a replay.
// Needs Playwright with Chromium. Build first, serve dist/ on any static
// server, then: node scripts/og.cjs http://localhost:4173/
const path = require('node:path')
const { chromium } = require('playwright')

;(async () => {
  const url = process.argv[2] ?? 'http://localhost:4173/'
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  await page.goto(url)
  // Wait for a replay after the first, once it is a few splits in, so the
  // timer shows settled numbers, finished splits and the one in progress.
  await page.waitForFunction(
    () =>
      document.getElementById('best')?.textContent !== '–' &&
      document.querySelectorAll('#splits .is-done').length >= 3 &&
      document.querySelector('#splits .is-on') !== null
  )
  await page.screenshot({ path: path.join(__dirname, '../static/og.png') })
  await browser.close()
})()
