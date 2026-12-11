// Renders static/og.png (1200x630) from a built page, mid-frame.
// Needs Playwright with Chromium. Build first, serve dist/ on any static
// server, then: node scripts/og.cjs http://localhost:4173/
const path = require('node:path')
const { chromium } = require('playwright')

;(async () => {
  const url = process.argv[2] ?? 'http://localhost:4173/'
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  await page.goto(url)
  await page.evaluate(() => {
    const step = document.querySelector('.step[data-step="fps"]')
    const top = step.getBoundingClientRect().top + window.scrollY
    window.scrollTo(0, top - window.innerHeight * 0.3)
  })
  await page.waitForTimeout(600)
  await page.screenshot({ path: path.join(__dirname, '../static/og.png') })
  await browser.close()
})()
