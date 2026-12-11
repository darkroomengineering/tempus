// Renders static/og.png (1200x630) from a built page: the hero, with its
// live figures filled in.
// Needs Playwright with Chromium. Build first, serve dist/ on any static
// server, then: node scripts/og.cjs http://localhost:4173/
const path = require('node:path')
const { chromium } = require('playwright')

;(async () => {
  const url = process.argv[2] ?? 'http://localhost:4173/'
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  await page.goto(url)
  // The figures sit below a 630px-tall first screen, so tuck the hero up
  // until they show, then wait for the first reading.
  await page.addStyleTag({
    content:
      '.top{display:none}.hero{padding-block:84px 78px}.hero-code{font-size:14px}.facts{display:none}',
  })
  await page.waitForFunction(
    () => document.getElementById('st-fps')?.textContent !== '–'
  )
  // The first reading covers the page starting up. Let it settle.
  await page.waitForTimeout(1500)
  await page.screenshot({ path: path.join(__dirname, '../static/og.png') })
  await browser.close()
})()
