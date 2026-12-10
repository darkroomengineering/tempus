import fs from 'node:fs'

const readmePath = './README.md'

const { version } = JSON.parse(fs.readFileSync('./package.json', 'utf8'))

// Keep the CDN <script> tag in the README pointing at the released version.
// Dev prereleases are skipped so the README always shows a stable version.
if (!version.includes('-dev')) {
  const readme = fs.readFileSync(readmePath, 'utf8')
  const updatedReadme = readme.replace(
    /\/tempus@([^\/]+)\//g,
    `/tempus@${version}/`
  )

  fs.writeFileSync(readmePath, updatedReadme, 'utf8')
}
